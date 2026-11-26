import React, { useState, useEffect } from 'react';
import type { ProPalette } from '../lib/proThemes';
import engineBgImg from '../assets/images/engine_optimization_bg_1795707497991.jpg';
import openingShowcaseImg from '../assets/images/opening_promo_showcase_1795707497846.jpg';

export const PRO_SESSION_DURATION_MS = 6 * 60 * 60 * 1000; // 6 hours

export interface SecurityAuthState {
  isAuthenticated: boolean;
  email: string;
  username: string;
  attemptsLeft: number;
  isBlocked: boolean;
  expiresAt?: number;
  unlockMethod?: 'payment_50_kes' | 'password';
  receiptCode?: string;
  expiredNotice?: boolean;
}

const PREFS_STORAGE_KEY = 'c8_user_prefs_v1';

interface ProConfigResponse {
  ok: boolean;
  priceKes: number;
  currency: string;
  payToNumber: string;
  durationHours: number;
  durationMs: number;
  mpesaLiveConfigured: boolean;
  strictCarrierOnly?: boolean;
  paybillOrTill: string | null;
}

interface SecurityLoginGateProps {
  onAuthenticated: (payload: {
    email: string;
    username: string;
    token: string;
    expiresAt: number;
    unlockMethod: 'payment_50_kes' | 'password';
    receiptCode?: string;
  }) => void;
  palette: ProPalette;
  kenyanTime?: string;
  expiredBanner?: string;
}

export function getStoredUserPrefs(): { email: string; username: string } {
  try {
    const raw = localStorage.getItem(PREFS_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      return {
        email: typeof parsed.email === 'string' ? parsed.email : '',
        username: typeof parsed.username === 'string' ? parsed.username : '',
      };
    }
  } catch {
    // ignore storage errors
  }
  return { email: '', username: '' };
}

export function saveStoredUserPrefs(email: string, username: string) {
  try {
    // Store only display email/username convenience — never auth flags, tokens, or passwords
    localStorage.setItem(PREFS_STORAGE_KEY, JSON.stringify({ email, username }));
  } catch {
    // ignore storage errors
  }
}

export async function lockTerminalOnServer(): Promise<void> {
  try {
    await fetch('/api/pro/lock', {
      method: 'POST',
      credentials: 'include',
    });
  } catch {
    // ignore network failure on lock
  }
}

export const SecurityLoginGate: React.FC<SecurityLoginGateProps> = ({
  onAuthenticated,
  palette,
  kenyanTime,
  expiredBanner,
}) => {
  const initialPrefs = getStoredUserPrefs();
  const [unlockTab, setUnlockTab] = useState<'payment' | 'password'>('payment');

  // Shared display identity inputs
  const [email, setEmail] = useState<string>(initialPrefs.email);
  const [username, setUsername] = useState<string>(initialPrefs.username);

  // Server Pro config
  const [proConfig, setProConfig] = useState<ProConfigResponse | null>(null);
  const payToNumber = proConfig?.payToNumber || '0782068077';
  const [copiedNum, setCopiedNum] = useState<boolean>(false);

  // Payment (KES 50 to 0782068077 + paste original Airtel/Safaricom SMS) state
  const [senderPhone, setSenderPhone] = useState<string>('');
  const [mpesaCodeInput, setMpesaCodeInput] = useState<string>('');
  const [checkoutInfo, setCheckoutInfo] = useState<{
    checkoutRequestId: string;
    checkoutToken: string;
    phoneMasked: string;
    message: string;
  } | null>(null);

  // Password state (verified strictly on server, never stored client-side)
  const [password, setPassword] = useState<string>('');
  const [showPassword, setShowPassword] = useState<boolean>(false);
  const [attemptsLeft, setAttemptsLeft] = useState<number>(3);

  // Feedback state
  const [errorMsg, setErrorMsg] = useState<string>('');
  const [infoMsg, setInfoMsg] = useState<string>('');
  const [isSubmitting, setIsSubmitting] = useState<boolean>(false);
  const [isSuccess, setIsSuccess] = useState<boolean>(false);
  const [shake, setShake] = useState<boolean>(false);
  const [showcaseImgFailed, setShowcaseImgFailed] = useState<boolean>(false);

  useEffect(() => {
    let active = true;
    fetch('/api/pro/config', { credentials: 'include' })
      .then((r) => r.json())
      .then((data: ProConfigResponse) => {
        if (active && data?.ok) {
          setProConfig(data);
        }
      })
      .catch(() => {
        // Fallback display defaults handled cleanly
      });
    return () => {
      active = false;
    };
  }, []);

  const triggerShake = () => {
    setShake(true);
    setTimeout(() => setShake(false), 500);
  };

  const handleEmailChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const newEmail = e.target.value;
    setEmail(newEmail);
    if (newEmail.includes('@')) {
      const derived = newEmail.split('@')[0].trim();
      if (!username) {
        setUsername(derived);
      }
    }
  };

  const copyPayNumber = async () => {
    try {
      await navigator.clipboard.writeText(payToNumber);
      setCopiedNum(true);
      setTimeout(() => setCopiedNum(false), 2000);
    } catch {
      // Clipboard blocked in some iframes
    }
  };

  const completeUnlock = (params: {
    email: string;
    username: string;
    token: string;
    expiresAt: number;
    unlockMethod: 'payment_50_kes' | 'password';
    receiptCode?: string;
  }) => {
    setIsSuccess(true);
    setErrorMsg('');
    saveStoredUserPrefs(params.email, params.username);

    setTimeout(() => {
      onAuthenticated(params);
    }, 550);
  };

  // Optional live Daraja STK Push when configured
  const handleInitiateLiveStk = async () => {
    setErrorMsg('');
    setInfoMsg('');
    if (!senderPhone.trim()) {
      setErrorMsg('Enter your Safaricom or Airtel phone number first (e.g. 0712345678).');
      triggerShake();
      return;
    }

    setIsSubmitting(true);
    try {
      const res = await fetch('/api/pro/mpesa-stk', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ phone: senderPhone.trim() }),
      });
      const data = await res.json();
      if (!res.ok || !data?.ok) {
        setErrorMsg(data?.error || 'Could not start KES 50 STK Push.');
        triggerShake();
      } else {
        setCheckoutInfo({
          checkoutRequestId: data.checkoutRequestId,
          checkoutToken: data.checkoutToken,
          phoneMasked: data.phoneMasked,
          message: data.message,
        });
        setInfoMsg(data.message);
      }
    } catch {
      setErrorMsg('Network error starting payment request.');
      triggerShake();
    } finally {
      setIsSubmitting(false);
    }
  };

  // Paste original Airtel Money / Safaricom M-Pesa SMS (sent to 0782068077) or confirm STK Push
  const handleVerifyPaymentSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg('');
    setInfoMsg('');

    if (!proConfig?.mpesaLiveConfigured && !mpesaCodeInput.trim()) {
      setErrorMsg(
        `Send KES 50 via Airtel Money or Safaricom M-Pesa to ${payToNumber}, then paste your FULL original confirmation SMS.`
      );
      triggerShake();
      return;
    }

    setIsSubmitting(true);
    const trimmedEmail = (email || 'pro-member@c8elite.pro').trim();
    const finalUsername = (username || trimmedEmail.split('@')[0] || 'Pro Member').trim();

    try {
      const res = await fetch('/api/pro/verify-payment', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          checkoutRequestId: checkoutInfo?.checkoutRequestId,
          checkoutToken: checkoutInfo?.checkoutToken,
          mpesaCode: mpesaCodeInput.trim(),
          phone: senderPhone.trim() || undefined,
          email: trimmedEmail,
          username: finalUsername,
        }),
      });
      const data = await res.json();
      if (!res.ok || !data?.ok || !data?.token) {
        setErrorMsg(data?.error || 'Payment confirmation could not be verified.');
        triggerShake();
      } else {
        setInfoMsg(
          `KES 50 ${data.carrier ? `${data.carrier} ` : ''}verified (${data.receipt}). Unlocked for 6 hours!`
        );
        completeUnlock({
          email: data.email || trimmedEmail,
          username: data.username || finalUsername,
          token: data.token,
          expiresAt: data.expiresAt || Date.now() + PRO_SESSION_DURATION_MS,
          unlockMethod: 'payment_50_kes',
          receiptCode: data.receipt,
        });
      }
    } catch {
      setErrorMsg('Unable to verify payment confirmation right now.');
      triggerShake();
    } finally {
      setIsSubmitting(false);
    }
  };

  // Strict server-verified password login
  const handlePasswordSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg('');
    setInfoMsg('');

    const trimmedEmail = (email || '').trim();
    const finalUsername = (username.trim() || trimmedEmail.split('@')[0] || 'Master Trader').trim();

    if (!password) {
      setErrorMsg('Enter the access password.');
      triggerShake();
      return;
    }

    setIsSubmitting(true);
    try {
      const res = await fetch('/api/pro/unlock-password', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: trimmedEmail || 'owner@c8elite.pro',
          username: finalUsername,
          password,
        }),
      });
      const data = await res.json();

      if (!res.ok || !data?.ok || !data?.token) {
        if (typeof data?.attemptsLeft === 'number') {
          setAttemptsLeft(data.attemptsLeft);
        }
        setPassword('');
        setErrorMsg(data?.error || 'Incorrect access password.');
        triggerShake();
      } else {
        completeUnlock({
          email: data.email || trimmedEmail || 'owner@c8elite.pro',
          username: data.username || finalUsername,
          token: data.token,
          expiresAt: data.expiresAt || Date.now() + PRO_SESSION_DURATION_MS,
          unlockMethod: 'password',
        });
      }
    } catch {
      setErrorMsg('Server verification unavailable. Check connection and try again.');
      triggerShake();
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 999999,
        background: '#060a14',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: '20px 16px',
        overflowY: 'auto',
        fontFamily: "'Segoe UI', Roboto, Helvetica, Arial, sans-serif",
      }}
    >
      {/* Ambient Engine Optimization Background Layer */}
      <img
        src={engineBgImg}
        alt=""
        aria-hidden="true"
        referrerPolicy="no-referrer"
        style={{
          position: 'fixed',
          inset: 0,
          width: '100%',
          height: '100%',
          objectFit: 'cover',
          opacity: 0.34,
          filter: 'contrast(1.06) saturate(1.1)',
          pointerEvents: 'none',
        }}
      />
      <div
        aria-hidden="true"
        style={{
          position: 'fixed',
          inset: 0,
          background: `radial-gradient(circle at 24% 28%, rgba(${palette.accentRgb}, 0.16), transparent 52%), linear-gradient(180deg, rgba(6, 10, 20, 0.78) 0%, rgba(7, 11, 20, 0.92) 100%)`,
          pointerEvents: 'none',
        }}
      />

      {/* Responsive Split Opening Advertisement + Unlock Gate */}
      <div
        style={{
          position: 'relative',
          zIndex: 2,
          maxWidth: 1080,
          width: '100%',
          margin: 'auto',
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 360px), 1fr))',
          gap: 20,
          alignItems: 'stretch',
        }}
      >
        {/* LEFT COLUMN: INSTITUTIONAL OPENING ADVERTISEMENT & CAPABILITY SHOWCASE */}
        <div
          style={{
            background: 'rgba(13, 19, 34, 0.88)',
            border: `1px solid rgba(${palette.accentRgb}, 0.32)`,
            borderRadius: 20,
            padding: '24px 22px',
            boxShadow: '0 22px 60px rgba(0, 0, 0, 0.62)',
            backdropFilter: 'blur(12px)',
            display: 'flex',
            flexDirection: 'column',
            justifyContent: 'space-between',
            gap: 16,
            color: '#f8fafc',
          }}
        >
          <div>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap', marginBottom: 12 }}>
              <span
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 6,
                  background: `rgba(${palette.accentRgb}, 0.16)`,
                  border: `1px solid ${palette.accent}`,
                  color: palette.accent,
                  fontSize: 10.5,
                  fontWeight: 900,
                  letterSpacing: 1.4,
                  padding: '4px 11px',
                  borderRadius: 999,
                  textTransform: 'uppercase',
                }}
              >
                <span>⚡</span>
                <span>C8 ELITE PRO WORKSTATION</span>
              </span>
              <span style={{ fontSize: 11, fontWeight: 800, color: '#34d399' }}>
                ● LIVE DERIV &amp; MT5 SPOT FEEDS
              </span>
            </div>

            <h1 style={{ fontSize: 'clamp(22px, 3vw, 29px)', fontWeight: 900, lineHeight: 1.15, margin: '0 0 10px', color: '#ffffff', letterSpacing: '-0.3px' }}>
              Trade Every Move With <span style={{ color: palette.accent }}>Real-Time Quantitative Confluence</span>
            </h1>
            <p style={{ fontSize: 13, color: '#cbd5e1', lineHeight: 1.55, margin: '0 0 14px' }}>
              Institutional multi-market analytics built for Deriv Synthetics, Gold (XAUUSD), Forex &amp; Crypto—combining live last-candle MT5 Long/Short targets with 1,000-tick digit sniper confirmation.
            </p>

            {/* Clean Framed Hero Product Showcase Photograph (no overlapping text badges on photo) */}
            <div
              style={{
                borderRadius: 14,
                overflow: 'hidden',
                border: `1px solid rgba(${palette.accentRgb}, 0.34)`,
                background: 'linear-gradient(135deg, #0b1324 0%, #162238 100%)',
                aspectRatio: '16 / 9',
                boxShadow: '0 14px 32px rgba(0, 0, 0, 0.45)',
              }}
            >
              {!showcaseImgFailed ? (
                <img
                  src={openingShowcaseImg}
                  alt="C8 Elite Quantitative Trading Command Workstation"
                  referrerPolicy="no-referrer"
                  onError={() => setShowcaseImgFailed(true)}
                  style={{
                    width: '100%',
                    height: '100%',
                    objectFit: 'cover',
                    display: 'block',
                  }}
                />
              ) : (
                <div
                  style={{
                    width: '100%',
                    height: '100%',
                    display: 'flex',
                    flexDirection: 'column',
                    alignItems: 'center',
                    justifyContent: 'center',
                    padding: 16,
                    textAlign: 'center',
                    color: palette.accent,
                  }}
                >
                  <div style={{ fontSize: 28, marginBottom: 6 }}>📈</div>
                  <div style={{ fontWeight: 900, fontSize: 14 }}>C8 ELITE PRO ENGINE</div>
                  <div style={{ fontSize: 11.5, color: '#94a3b8' }}>Live Multi-Market Scanner &amp; MT5 Desk</div>
                </div>
              )}
            </div>

            {/* 4 Core Trading Engine Highlights */}
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
                gap: 10,
                marginTop: 14,
              }}
            >
              <div style={{ background: 'rgba(15, 23, 42, 0.78)', border: '1px solid rgba(148, 163, 184, 0.2)', borderRadius: 11, padding: '10px 12px' }}>
                <div style={{ fontSize: 12, fontWeight: 900, color: palette.accent }}>🕯️ MT5 Last-Candle AI</div>
                <div style={{ fontSize: 11, color: '#cbd5e1', marginTop: 3, lineHeight: 1.4 }}>
                  Plots Long/Short entries, SL &amp; TP directly on the emerging candle.
                </div>
              </div>
              <div style={{ background: 'rgba(15, 23, 42, 0.78)', border: '1px solid rgba(148, 163, 184, 0.2)', borderRadius: 11, padding: '10px 12px' }}>
                <div style={{ fontSize: 12, fontWeight: 900, color: '#fbbf24' }}>📡 28-Market Multi Scanner</div>
                <div style={{ fontSize: 11, color: '#cbd5e1', marginTop: 3, lineHeight: 1.4 }}>
                  Ranks strongest Over/Under, Even/Odd &amp; Rise/Fall volatilities.
                </div>
              </div>
              <div style={{ background: 'rgba(15, 23, 42, 0.78)', border: '1px solid rgba(148, 163, 184, 0.2)', borderRadius: 11, padding: '10px 12px' }}>
                <div style={{ fontSize: 12, fontWeight: 900, color: '#34d399' }}>🎯 Safe Bar &amp; 1K-Tick Sniper</div>
                <div style={{ fontSize: 11, color: '#cbd5e1', marginTop: 3, lineHeight: 1.4 }}>
                  50/100/500/1000 digit frequency with 5-tick loss-cluster shield.
                </div>
              </div>
              <div style={{ background: 'rgba(15, 23, 42, 0.78)', border: '1px solid rgba(148, 163, 184, 0.2)', borderRadius: 11, padding: '10px 12px' }}>
                <div style={{ fontSize: 12, fontWeight: 900, color: '#f472b6' }}>🎙️ Tracy Voice AI Mentor</div>
                <div style={{ fontSize: 11, color: '#cbd5e1', marginTop: 3, lineHeight: 1.4 }}>
                  Human-voice trade advisor, lot sizing &amp; Kenyan session radar.
                </div>
              </div>
            </div>
          </div>

          <div
            style={{
              paddingTop: 12,
              borderTop: '1px solid rgba(148, 163, 184, 0.18)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              flexWrap: 'wrap',
              gap: 8,
              fontSize: 11,
              color: '#94a3b8',
            }}
          >
            <span>💳 Instant KES 50 (50 Bob) Pro Pass</span>
            <span>🔒 Original Airtel / Safaricom Verified • 6H Session</span>
          </div>
        </div>

        {/* RIGHT COLUMN: UNLOCK FORM CARD (PRESERVES KES 50 & OWNER PASSWORD LOGIC) */}
        <div
          className={shake ? 'shake-animation' : ''}
          style={{
            width: '100%',
            background: palette.surface,
            border: `1.5px solid ${isSuccess ? '#10b981' : palette.accent}`,
            borderRadius: 20,
            padding: '26px 22px',
            boxShadow: `0 22px 60px rgba(0, 0, 0, 0.65), 0 0 36px ${palette.glow}`,
            color: palette.text,
            position: 'relative',
            overflow: 'hidden',
            transition: 'all 0.35s ease',
            display: 'flex',
            flexDirection: 'column',
            justifyContent: 'center',
          }}
        >
          <div
            style={{
              position: 'absolute',
              top: 0,
              left: 0,
              right: 0,
              height: 4,
              background: palette.gradientBar,
            }}
          />

          {/* Branding Header */}
          <div style={{ textAlign: 'center', marginBottom: 16 }}>
            <div
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 6,
                background: `rgba(${palette.accentRgb}, 0.14)`,
                border: `1px solid ${palette.accent}`,
                color: palette.accent,
                fontSize: 10,
                fontWeight: 900,
                letterSpacing: 1.5,
                padding: '4px 12px',
                borderRadius: 999,
                textTransform: 'uppercase',
                marginBottom: 10,
              }}
            >
              <span>👑</span>
              <span>INSTANT ACCESS • 6-HOUR PRO SESSION</span>
            </div>

            <h2 style={{ fontSize: 21, fontWeight: 900, color: palette.text, margin: '0 0 6px' }}>
              Unlock Pro Analysis Tool
            </h2>
            <p style={{ fontSize: 12.2, color: palette.muted, margin: 0, lineHeight: 1.5 }}>
              Send <b style={{ color: palette.accent }}>KES 50 (50 Bob)</b> via{' '}
              <b style={{ color: palette.text }}>Airtel Money or Safaricom M-Pesa</b> to{' '}
              <b style={{ color: palette.text }}>{payToNumber}</b>, then paste your original confirmation message, OR use the owner password. Expires &amp; locks after <b style={{ color: palette.text }}>6 hours</b> (pay again to reopen).
            </p>
          </div>

        {/* 6-Hour Auto-Lock Expiry Notice */}
        {expiredBanner && (
          <div
            style={{
              background: 'rgba(245, 158, 11, 0.14)',
              border: '1px solid #f59e0b',
              borderRadius: 10,
              padding: '10px 12px',
              marginBottom: 14,
              color: '#fbbf24',
              fontSize: 12,
              fontWeight: 700,
              lineHeight: 1.4,
            }}
          >
            {expiredBanner}
          </div>
        )}

        {/* Mode Switcher */}
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: '1fr 1fr',
            gap: 8,
            background: palette.bg,
            padding: 5,
            borderRadius: 12,
            border: `1px solid ${palette.border}`,
            marginBottom: 16,
          }}
        >
          <button
            type="button"
            onClick={() => {
              setUnlockTab('payment');
              setErrorMsg('');
            }}
            style={{
              background: unlockTab === 'payment' ? palette.accent : 'transparent',
              color: unlockTab === 'payment' ? palette.btnText : palette.muted,
              border: 'none',
              borderRadius: 9,
              padding: '10px 12px',
              fontSize: 12.5,
              fontWeight: 800,
              cursor: 'pointer',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              gap: 6,
            }}
          >
            <span>💳</span>
            <span>Pay 50 Bob (KES 50)</span>
          </button>
          <button
            type="button"
            onClick={() => {
              setUnlockTab('password');
              setErrorMsg('');
            }}
            style={{
              background: unlockTab === 'password' ? palette.accent : 'transparent',
              color: unlockTab === 'password' ? palette.btnText : palette.muted,
              border: 'none',
              borderRadius: 9,
              padding: '10px 12px',
              fontSize: 12.5,
              fontWeight: 800,
              cursor: 'pointer',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              gap: 6,
            }}
          >
            <span>🔑</span>
            <span>Owner Password</span>
          </button>
        </div>

        {/* Feedback Banners */}
        {errorMsg && (
          <div
            style={{
              background: 'rgba(239, 68, 68, 0.14)',
              border: '1px solid #ef4444',
              borderRadius: 10,
              padding: '10px 12px',
              marginBottom: 14,
              color: '#fca5a5',
              fontSize: 12,
              fontWeight: 700,
              lineHeight: 1.4,
            }}
          >
            ⚠️ {errorMsg}
          </div>
        )}

        {infoMsg && !errorMsg && (
          <div
            style={{
              background: `rgba(${palette.accentRgb}, 0.14)`,
              border: `1px solid ${palette.accent}`,
              borderRadius: 10,
              padding: '10px 12px',
              marginBottom: 14,
              color: palette.accent,
              fontSize: 12,
              fontWeight: 700,
              lineHeight: 1.4,
            }}
          >
            ✅ {infoMsg}
          </div>
        )}

        {isSuccess && (
          <div
            style={{
              background: 'rgba(16, 185, 129, 0.18)',
              border: '1px solid #10b981',
              borderRadius: 10,
              padding: '12px 14px',
              marginBottom: 14,
              color: '#34d399',
              fontSize: 13,
              fontWeight: 800,
              textAlign: 'center',
            }}
          >
            🔓 Access Verified! Pro Tool Unlocked for 6 Hours...
          </div>
        )}

        {/* TAB 1: PAY KES 50 TO 0782068077 & PASTE ORIGINAL AIRTEL / SAFARICOM SMS */}
        {unlockTab === 'payment' && (
          <form onSubmit={handleVerifyPaymentSubmit}>
            {/* Step 1: Send Money Instructions Card */}
            <div
              style={{
                background: palette.card,
                border: `1.5px solid ${palette.accent}`,
                borderRadius: 12,
                padding: '14px',
                marginBottom: 14,
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                <div>
                  <div style={{ fontSize: 11, color: palette.accent, fontWeight: 900, textTransform: 'uppercase', letterSpacing: 0.8 }}>
                    Step 1: Send KES 50 (Airtel Money or Safaricom M-Pesa)
                  </div>
                  <div style={{ fontSize: 22, fontWeight: 900, color: palette.text, marginTop: 4, fontVariantNumeric: 'tabular-nums', letterSpacing: 1 }}>
                    📲 {payToNumber}
                  </div>
                  <div style={{ fontSize: 11, color: palette.muted, marginTop: 2 }}>
                    Airtel Money / M-Pesa Send Money • <b style={{ color: palette.accent }}>KES 50</b> • Valid <b style={{ color: palette.text }}>6 Hours</b>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={copyPayNumber}
                  style={{
                    background: `rgba(${palette.accentRgb}, 0.16)`,
                    color: palette.accent,
                    border: `1px solid ${palette.accent}`,
                    borderRadius: 8,
                    padding: '8px 12px',
                    fontSize: 11.5,
                    fontWeight: 800,
                    cursor: 'pointer',
                    whiteSpace: 'nowrap',
                  }}
                >
                  {copiedNum ? '✅ Copied' : `📋 Copy ${payToNumber}`}
                </button>
              </div>
              <div
                style={{
                  marginTop: 8,
                  paddingTop: 8,
                  borderTop: `1px solid ${palette.border}`,
                  fontSize: 10.8,
                  color: palette.muted,
                  lineHeight: 1.4,
                }}
              >
                {proConfig?.strictCarrierOnly
                  ? `🔒 Strict Carrier Match Active: Only original Airtel/Safaricom transactions received on ${payToNumber} can unlock. Realigned or fake codes are rejected.`
                  : `🛡️ Only original Airtel Money or Safaricom M-Pesa confirmations to ${payToNumber} are accepted. No fake or realigned codes • Single-use • Expires in 6 hours.`}
              </div>
            </div>

            {proConfig?.mpesaLiveConfigured && !checkoutInfo && (
              <div style={{ marginBottom: 12 }}>
                <button
                  type="button"
                  onClick={handleInitiateLiveStk}
                  disabled={isSubmitting || isSuccess}
                  style={{
                    width: '100%',
                    background: palette.card,
                    color: palette.accent,
                    border: `1px solid ${palette.accent}`,
                    borderRadius: 10,
                    padding: '10px 14px',
                    fontWeight: 800,
                    fontSize: 12.5,
                    cursor: 'pointer',
                  }}
                >
                  📲 Or Request Automatic M-Pesa STK Prompt
                </button>
              </div>
            )}

            {/* Step 2: Paste Original Airtel / Safaricom Confirmation SMS */}
            <div style={{ marginBottom: 12 }}>
              <label style={{ display: 'block', fontSize: 12, fontWeight: 800, color: palette.text, marginBottom: 5 }}>
                Step 2: {proConfig?.strictCarrierOnly
                  ? 'Paste Original Airtel/Safaricom Transaction Code or Full SMS:'
                  : 'Paste FULL Original Airtel Money or Safaricom M-Pesa SMS:'}
              </label>
              <textarea
                rows={3}
                value={mpesaCodeInput}
                onChange={(e) => setMpesaCodeInput(e.target.value)}
                placeholder={
                  proConfig?.strictCarrierOnly
                    ? 'Paste your original Airtel/Safaricom transaction code or full confirmation SMS sent to 0782068077'
                    : 'Paste the full original Safaricom M-Pesa or Airtel Money SMS confirming Ksh50.00 sent to 0782068077'
                }
                disabled={isSubmitting || isSuccess}
                style={{
                  width: '100%',
                  boxSizing: 'border-box',
                  background: palette.bg,
                  border: `1px solid ${palette.border}`,
                  borderRadius: 10,
                  padding: '10px 12px',
                  color: palette.accent,
                  fontSize: 13,
                  fontWeight: 700,
                  letterSpacing: 0.3,
                  outline: 'none',
                  resize: 'vertical',
                }}
              />
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8, marginBottom: 14 }}>
              <div>
                <label style={{ display: 'block', fontSize: 11, fontWeight: 700, color: palette.muted, marginBottom: 4 }}>
                  Your Airtel / Safaricom Phone (Optional):
                </label>
                <input
                  type="tel"
                  value={senderPhone}
                  onChange={(e) => setSenderPhone(e.target.value)}
                  placeholder="07XXXXXXXX"
                  disabled={isSubmitting || isSuccess}
                  style={{
                    width: '100%',
                    boxSizing: 'border-box',
                    background: palette.bg,
                    border: `1px solid ${palette.border}`,
                    borderRadius: 8,
                    padding: '9px 10px',
                    color: palette.text,
                    fontSize: 12.5,
                    outline: 'none',
                  }}
                />
              </div>
              <div>
                <label style={{ display: 'block', fontSize: 11, fontWeight: 700, color: palette.muted, marginBottom: 4 }}>
                  Your Name / Email (Optional):
                </label>
                <input
                  type="text"
                  value={email}
                  onChange={handleEmailChange}
                  placeholder="Trader Name"
                  disabled={isSubmitting || isSuccess}
                  style={{
                    width: '100%',
                    boxSizing: 'border-box',
                    background: palette.bg,
                    border: `1px solid ${palette.border}`,
                    borderRadius: 8,
                    padding: '9px 10px',
                    color: palette.text,
                    fontSize: 12.5,
                    outline: 'none',
                  }}
                />
              </div>
            </div>

            <button
              type="submit"
              disabled={isSubmitting || isSuccess}
              style={{
                width: '100%',
                background: palette.gradientBar,
                color: palette.btnText,
                border: 'none',
                borderRadius: 12,
                padding: '13px 18px',
                fontWeight: 900,
                fontSize: 14,
                cursor: isSubmitting ? 'wait' : 'pointer',
                boxShadow: `0 8px 24px ${palette.glow}`,
              }}
            >
              {isSubmitting ? 'Verifying Original Carrier SMS...' : '✅ Verify Original Payment & Open Pro (6 Hours)'}
            </button>
          </form>
        )}

        {/* TAB 2: STRICT SERVER-VERIFIED PASSWORD UNLOCK */}
        {unlockTab === 'password' && (
          <form onSubmit={handlePasswordSubmit}>
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                background: attemptsLeft <= 1 ? 'rgba(239, 68, 68, 0.14)' : palette.card,
                border: `1px solid ${attemptsLeft <= 1 ? '#ef4444' : palette.border}`,
                borderRadius: 10,
                padding: '8px 12px',
                marginBottom: 12,
                fontSize: 11.5,
              }}
            >
              <span style={{ color: palette.muted, fontWeight: 700 }}>🛡️ Security Guard:</span>
              <span style={{ color: attemptsLeft <= 1 ? '#f87171' : palette.accent, fontWeight: 800 }}>
                {attemptsLeft} of 3 Attempts
              </span>
            </div>

            <div style={{ marginBottom: 12 }}>
              <label style={{ display: 'block', fontSize: 12, fontWeight: 700, color: palette.text, marginBottom: 5 }}>
                Trader Email (Optional):
              </label>
              <input
                type="email"
                value={email}
                onChange={handleEmailChange}
                placeholder="yourname@domain.com"
                disabled={isSuccess}
                style={{
                  width: '100%',
                  boxSizing: 'border-box',
                  background: palette.bg,
                  border: `1px solid ${palette.border}`,
                  borderRadius: 10,
                  padding: '10px 14px',
                  color: palette.text,
                  fontSize: 13,
                  outline: 'none',
                }}
              />
            </div>

            <div style={{ marginBottom: 16 }}>
              <label style={{ display: 'block', fontSize: 12, fontWeight: 700, color: palette.text, marginBottom: 5 }}>
                Access Password:
              </label>
              <div style={{ position: 'relative' }}>
                <input
                  type={showPassword ? 'text' : 'password'}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="Enter private access password"
                  required
                  disabled={isSuccess}
                  autoComplete="current-password"
                  style={{
                    width: '100%',
                    boxSizing: 'border-box',
                    background: palette.bg,
                    border: `1px solid ${palette.border}`,
                    borderRadius: 10,
                    padding: '11px 44px 11px 14px',
                    color: palette.text,
                    fontSize: 14,
                    letterSpacing: showPassword ? 'normal' : 3,
                    outline: 'none',
                  }}
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((p) => !p)}
                  style={{
                    position: 'absolute',
                    right: 10,
                    top: '50%',
                    transform: 'translateY(-50%)',
                    background: 'transparent',
                    border: 'none',
                    color: palette.muted,
                    cursor: 'pointer',
                    fontSize: 16,
                    padding: 4,
                  }}
                  title={showPassword ? 'Hide password' : 'Show password'}
                >
                  {showPassword ? '👁️' : '🔒'}
                </button>
              </div>
            </div>

            <button
              type="submit"
              disabled={isSubmitting || isSuccess}
              style={{
                width: '100%',
                background: palette.gradientBar,
                color: palette.btnText,
                border: 'none',
                borderRadius: 12,
                padding: '13px 18px',
                fontWeight: 900,
                fontSize: 14,
                cursor: isSubmitting ? 'wait' : 'pointer',
                boxShadow: `0 8px 24px ${palette.glow}`,
              }}
            >
              {isSubmitting ? 'Verifying on Server...' : '🔓 Unlock Pro With Password (6 Hours)'}
            </button>
          </form>
        )}

        {/* Footer */}
        <div
          style={{
            marginTop: 18,
            paddingTop: 12,
            borderTop: `1px solid ${palette.border}`,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            flexWrap: 'wrap',
            gap: 8,
            fontSize: 11,
            color: palette.muted,
          }}
        >
          <span>📍 EAT: {kenyanTime || 'Synchronized'}</span>
          <span>🛡️ Server-Verified • 6H Auto-Lock</span>
        </div>
        </div>
      </div>
    </div>
  );
};
