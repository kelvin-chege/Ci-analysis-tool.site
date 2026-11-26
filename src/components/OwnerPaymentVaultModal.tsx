import React, { useEffect, useState, useCallback } from 'react';
import type { ProPalette } from '../lib/proThemes';

interface VerifiedReceiptItem {
  canonicalCode: string;
  displayCode: string;
  carrier: 'SAFARICOM' | 'AIRTEL';
  amountKes: number;
  source: 'sms_webhook' | 'owner_vault' | 'daraja';
  receivedAt: number;
  redeemed: boolean;
  redeemedAt?: number;
  expiresAt?: number;
}

interface OwnerPaymentVaultModalProps {
  isOpen: boolean;
  onClose: () => void;
  proToken: string | null;
  palette: ProPalette;
}

export const OwnerPaymentVaultModal: React.FC<OwnerPaymentVaultModalProps> = ({
  isOpen,
  onClose,
  proToken,
  palette,
}) => {
  const [loading, setLoading] = useState<boolean>(false);
  const [submitting, setSubmitting] = useState<boolean>(false);
  const [strictCarrierOnly, setStrictCarrierOnly] = useState<boolean>(false);
  const [webhookConfigured, setWebhookConfigured] = useState<boolean>(false);
  const [payToNumber, setPayToNumber] = useState<string>('0782068077');
  const [priceKes, setPriceKes] = useState<number>(50);
  const [receipts, setReceipts] = useState<VerifiedReceiptItem[]>([]);
  const [redeemedCount, setRedeemedCount] = useState<number>(0);

  const [codeOrSms, setCodeOrSms] = useState<string>('');
  const [carrierHint, setCarrierHint] = useState<'AIRTEL' | 'SAFARICOM'>('AIRTEL');
  const [errorMsg, setErrorMsg] = useState<string>('');
  const [successMsg, setSuccessMsg] = useState<string>('');
  const [copiedWebhook, setCopiedWebhook] = useState<boolean>(false);

  const authHeaders = useCallback((): Record<string, string> => {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (proToken) {
      headers.Authorization = `Bearer ${proToken}`;
    }
    return headers;
  }, [proToken]);

  const fetchVault = useCallback(async () => {
    setLoading(true);
    setErrorMsg('');
    try {
      const res = await fetch('/api/pro/owner/vault', {
        credentials: 'include',
        headers: authHeaders(),
      });
      const data = await res.json();
      if (!res.ok || !data?.ok) {
        setErrorMsg(data?.error || 'Could not load Owner Vault.');
      } else {
        setPayToNumber(data.payToNumber || '0782068077');
        setPriceKes(data.priceKes || 50);
        setStrictCarrierOnly(Boolean(data.strictCarrierOnly));
        setWebhookConfigured(Boolean(data.webhookConfigured));
        setReceipts(Array.isArray(data.verifiedReceipts) ? data.verifiedReceipts : []);
        setRedeemedCount(Number(data.redeemedCount || 0));
      }
    } catch {
      setErrorMsg('Network error loading Owner Vault.');
    } finally {
      setLoading(false);
    }
  }, [authHeaders]);

  useEffect(() => {
    if (isOpen) {
      fetchVault();
    }
  }, [isOpen, fetchVault]);

  if (!isOpen) return null;

  const webhookUrl =
    typeof window !== 'undefined'
      ? `${window.location.origin}/api/pro/carrier-sms-webhook`
      : '/api/pro/carrier-sms-webhook';

  const handleToggleStrict = async () => {
    setSubmitting(true);
    setErrorMsg('');
    setSuccessMsg('');
    try {
      const nextVal = !strictCarrierOnly;
      const res = await fetch('/api/pro/owner/register-sms', {
        method: 'POST',
        credentials: 'include',
        headers: authHeaders(),
        body: JSON.stringify({ strictCarrierOnly: nextVal }),
      });
      const data = await res.json();
      if (!res.ok || !data?.ok) {
        setErrorMsg(data?.error || 'Failed to update Strict Carrier Mode.');
      } else {
        setStrictCarrierOnly(Boolean(data.strictCarrierOnly));
        setReceipts(Array.isArray(data.verifiedReceipts) ? data.verifiedReceipts : receipts);
        setRedeemedCount(Number(data.redeemedCount ?? redeemedCount));
        setSuccessMsg(
          nextVal
            ? `Strict Carrier-Match ON: Only receipts logged on ${payToNumber} can unlock.`
            : 'Strict Carrier-Match OFF: Full original Airtel/Safaricom SMS confirmations also verify.'
        );
      }
    } catch {
      setErrorMsg('Network error updating Strict Carrier Mode.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleRegisterSms = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg('');
    setSuccessMsg('');
    if (!codeOrSms.trim()) {
      setErrorMsg('Paste an incoming Airtel Money / Safaricom M-Pesa SMS or transaction ID.');
      return;
    }

    setSubmitting(true);
    try {
      const res = await fetch('/api/pro/owner/register-sms', {
        method: 'POST',
        credentials: 'include',
        headers: authHeaders(),
        body: JSON.stringify({
          codeOrSms: codeOrSms.trim(),
          carrier: carrierHint,
        }),
      });
      const data = await res.json();
      if (!res.ok || !data?.ok) {
        setErrorMsg(data?.error || 'Could not register payment confirmation.');
      } else {
        setReceipts(Array.isArray(data.verifiedReceipts) ? data.verifiedReceipts : []);
        setRedeemedCount(Number(data.redeemedCount ?? redeemedCount));
        setCodeOrSms('');
        setSuccessMsg('Original carrier receipt registered for 1-time 6-hour unlock!');
      }
    } catch {
      setErrorMsg('Network error saving carrier confirmation.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleCopyWebhook = async () => {
    try {
      await navigator.clipboard.writeText(webhookUrl);
      setCopiedWebhook(true);
      setTimeout(() => setCopiedWebhook(false), 2000);
    } catch {
      // ignore clipboard blocks
    }
  };

  return (
    <div
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 999990,
        background: 'rgba(2, 6, 23, 0.82)',
        backdropFilter: 'blur(6px)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: 16,
      }}
      onClick={onClose}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        style={{
          width: '100%',
          maxWidth: 640,
          maxHeight: '90vh',
          overflowY: 'auto',
          background: palette.surface,
          border: `1.5px solid ${palette.accent}`,
          borderRadius: 18,
          padding: 20,
          color: palette.text,
          boxShadow: `0 24px 60px rgba(0,0,0,0.7), 0 0 30px ${palette.glow}`,
        }}
      >
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            gap: 10,
            paddingBottom: 12,
            borderBottom: `1px solid ${palette.border}`,
            marginBottom: 14,
          }}
        >
          <div>
            <div style={{ fontSize: 16, fontWeight: 900, color: palette.accent }}>
              👑 Owner Payment Vault ({payToNumber})
            </div>
            <div style={{ fontSize: 11.5, color: palette.muted, marginTop: 2 }}>
              KES {priceKes} Airtel Money & Safaricom M-Pesa • Single-Use 6H Expiry • Total Redeemed: <b style={{ color: palette.text }}>{redeemedCount}</b>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            style={{
              background: palette.card,
              color: palette.text,
              border: `1px solid ${palette.border}`,
              borderRadius: 8,
              padding: '6px 12px',
              fontWeight: 800,
              cursor: 'pointer',
            }}
          >
            ✕ Close
          </button>
        </div>

        {errorMsg && (
          <div
            style={{
              background: 'rgba(239, 68, 68, 0.14)',
              border: '1px solid #ef4444',
              color: '#fca5a5',
              borderRadius: 10,
              padding: '9px 12px',
              fontSize: 12,
              fontWeight: 700,
              marginBottom: 12,
            }}
          >
            ⚠️ {errorMsg}
          </div>
        )}

        {successMsg && (
          <div
            style={{
              background: 'rgba(16, 185, 129, 0.14)',
              border: '1px solid #10b981',
              color: '#34d399',
              borderRadius: 10,
              padding: '9px 12px',
              fontSize: 12,
              fontWeight: 700,
              marginBottom: 12,
            }}
          >
            ✅ {successMsg}
          </div>
        )}

        {/* Strict Carrier-Match Toggle */}
        <div
          style={{
            background: palette.card,
            border: `1px solid ${strictCarrierOnly ? '#10b981' : palette.border}`,
            borderRadius: 12,
            padding: 12,
            marginBottom: 14,
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            gap: 12,
            flexWrap: 'wrap',
          }}
        >
          <div style={{ flex: 1, minWidth: 220 }}>
            <div style={{ fontSize: 12.5, fontWeight: 900, color: palette.text }}>
              🔒 Strict Carrier-Match Only ({strictCarrierOnly ? 'ON' : 'OFF'})
            </div>
            <div style={{ fontSize: 11, color: palette.muted, marginTop: 3, lineHeight: 1.4 }}>
              When ON, ONLY codes forwarded or registered directly from {payToNumber} can unlock the tool — blocking any fabricated SMS text.
            </div>
          </div>
          <button
            type="button"
            onClick={handleToggleStrict}
            disabled={submitting || loading}
            style={{
              background: strictCarrierOnly ? '#10b981' : palette.bg,
              color: strictCarrierOnly ? '#052e16' : palette.accent,
              border: `1px solid ${strictCarrierOnly ? '#10b981' : palette.accent}`,
              borderRadius: 9,
              padding: '8px 14px',
              fontWeight: 900,
              fontSize: 12,
              cursor: 'pointer',
              whiteSpace: 'nowrap',
            }}
          >
            {strictCarrierOnly ? '✅ Strict Mode ON' : 'Turn Strict Mode ON'}
          </button>
        </div>

        {/* Register Incoming Original SMS or Transaction Code */}
        <form
          onSubmit={handleRegisterSms}
          style={{
            background: palette.card,
            border: `1px solid ${palette.border}`,
            borderRadius: 12,
            padding: 12,
            marginBottom: 14,
          }}
        >
          <div style={{ fontSize: 12.5, fontWeight: 900, color: palette.accent, marginBottom: 8 }}>
            📥 Register Incoming Payment on {payToNumber}
          </div>

          <div style={{ display: 'flex', gap: 8, marginBottom: 8 }}>
            {(['AIRTEL', 'SAFARICOM'] as const).map((carrier) => (
              <button
                key={carrier}
                type="button"
                onClick={() => setCarrierHint(carrier)}
                style={{
                  background: carrierHint === carrier ? palette.accent : palette.bg,
                  color: carrierHint === carrier ? palette.btnText : palette.muted,
                  border: `1px solid ${carrierHint === carrier ? palette.accent : palette.border}`,
                  borderRadius: 8,
                  padding: '6px 12px',
                  fontSize: 11.5,
                  fontWeight: 800,
                  cursor: 'pointer',
                }}
              >
                {carrier === 'AIRTEL' ? '🔴 Airtel Money' : '🟢 Safaricom M-Pesa'}
              </button>
            ))}
          </div>

          <textarea
            rows={2}
            value={codeOrSms}
            onChange={(e) => setCodeOrSms(e.target.value)}
            placeholder="Paste original Airtel/Safaricom SMS received on 0782068077 OR enter its exact Transaction ID"
            style={{
              width: '100%',
              boxSizing: 'border-box',
              background: palette.bg,
              border: `1px solid ${palette.border}`,
              borderRadius: 9,
              padding: '9px 11px',
              color: palette.text,
              fontSize: 12.5,
              fontWeight: 700,
              marginBottom: 8,
              resize: 'vertical',
              outline: 'none',
            }}
          />

          <button
            type="submit"
            disabled={submitting}
            style={{
              width: '100%',
              background: palette.gradientBar,
              color: palette.btnText,
              border: 'none',
              borderRadius: 9,
              padding: '10px 14px',
              fontWeight: 900,
              fontSize: 12.5,
              cursor: submitting ? 'wait' : 'pointer',
            }}
          >
            {submitting ? 'Saving Receipt...' : '➕ Register Original Receipt'}
          </button>
        </form>

        {/* Android SMS Forwarder Webhook Info */}
        <div
          style={{
            background: palette.bg,
            border: `1px solid ${palette.border}`,
            borderRadius: 10,
            padding: 10,
            marginBottom: 14,
            fontSize: 11,
            color: palette.muted,
          }}
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <span>
              🤖 <b>SMS Forwarder Webhook</b> ({webhookConfigured ? 'Secret Ready' : 'Set CARRIER_SMS_WEBHOOK_SECRET in env'}):
            </span>
            <button
              type="button"
              onClick={handleCopyWebhook}
              style={{
                background: palette.card,
                color: palette.accent,
                border: `1px solid ${palette.accent}`,
                borderRadius: 6,
                padding: '4px 9px',
                fontSize: 11,
                fontWeight: 800,
                cursor: 'pointer',
              }}
            >
              {copiedWebhook ? '✅ Copied' : '📋 Copy Webhook URL'}
            </button>
          </div>
          <div style={{ marginTop: 4, fontFamily: 'monospace', color: palette.text, wordBreak: 'break-all' }}>
            POST {webhookUrl}
          </div>
        </div>

        {/* Registered Receipts List */}
        <div>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
            <span style={{ fontSize: 12, fontWeight: 900, color: palette.text }}>
              📜 Verified Carrier Receipts ({receipts.length})
            </span>
            <button
              type="button"
              onClick={fetchVault}
              disabled={loading}
              style={{
                background: 'transparent',
                color: palette.accent,
                border: `1px solid ${palette.border}`,
                borderRadius: 6,
                padding: '3px 9px',
                fontSize: 11,
                fontWeight: 800,
                cursor: 'pointer',
              }}
            >
              {loading ? 'Refreshing...' : '↻ Refresh'}
            </button>
          </div>

          {receipts.length === 0 ? (
            <div
              style={{
                background: palette.bg,
                border: `1px dashed ${palette.border}`,
                borderRadius: 10,
                padding: 14,
                textAlign: 'center',
                fontSize: 11.5,
                color: palette.muted,
              }}
            >
              No pre-registered receipts in vault yet. Paste incoming Airtel/Safaricom SMS above or forward them automatically from {payToNumber}.
            </div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              {receipts.map((item) => {
                const isExpired = item.expiresAt ? Date.now() >= item.expiresAt : false;
                return (
                  <div
                    key={item.canonicalCode}
                    style={{
                      background: palette.bg,
                      border: `1px solid ${palette.border}`,
                      borderRadius: 9,
                      padding: '8px 10px',
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      gap: 8,
                      flexWrap: 'wrap',
                      fontSize: 11.5,
                    }}
                  >
                    <div>
                      <b style={{ color: palette.accent, fontFamily: 'monospace' }}>{item.displayCode}</b>{' '}
                      <span style={{ color: palette.muted }}>
                        • {item.carrier} • KES {item.amountKes} • {item.source}
                      </span>
                    </div>
                    <span
                      style={{
                        padding: '2px 8px',
                        borderRadius: 999,
                        fontWeight: 800,
                        fontSize: 10.5,
                        background: item.redeemed
                          ? isExpired
                            ? 'rgba(239, 68, 68, 0.16)'
                            : 'rgba(245, 158, 11, 0.16)'
                          : 'rgba(16, 185, 129, 0.16)',
                        color: item.redeemed ? (isExpired ? '#f87171' : '#fbbf24') : '#34d399',
                      }}
                    >
                      {item.redeemed ? (isExpired ? 'Expired (6H)' : 'Active / Used') : 'Ready to Unlock'}
                    </span>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
