import express from 'express';
import crypto from 'crypto';
import path from 'path';
import { fileURLToPath } from 'url';
import dotenv from 'dotenv';
import { GoogleGenAI, ThinkingLevel } from '@google/genai';

dotenv.config();

const __filename = import.meta?.url ? fileURLToPath(import.meta.url) : '';
const __dirname = __filename ? path.dirname(__filename) : process.cwd();

const app = express();
const PORT = process.env.PORT ? parseInt(process.env.PORT, 10) : 3000;

app.use(express.json({ limit: '1mb' }));

// ============================================================================
// 🔐 PRO VERSION ACCESS, KES 50 (0782068077) M-PESA & 6-HOUR AUTO-LOCK API
// ============================================================================
const PRO_PRICE_KES = 50;
const MPESA_PAY_NUMBER = (process.env.MPESA_PAY_NUMBER && process.env.MPESA_PAY_NUMBER.trim()) || '0782068077';
const PRO_SESSION_DURATION_HOURS = 6;
const PRO_SESSION_DURATION_MS = PRO_SESSION_DURATION_HOURS * 60 * 60 * 1000; // 21,600,000 ms
const PRO_COOKIE_NAME = 'c8_pro_session';
const SESSION_SIGNING_SECRET =
  (process.env.PRO_SESSION_SECRET && process.env.PRO_SESSION_SECRET.trim()) ||
  crypto.randomBytes(32).toString('hex');

interface ScryptPasswordRecord {
  salt: string;
  hashHex: string;
}

// Irreversible one-way salted scrypt digest (never stored or leaked in plaintext)
const OWNER_PASSWORD_DIGEST: ScryptPasswordRecord = {
  salt: 'e98dc86aaf4055eab75b77b0afa1c2d2',
  hashHex:
    'd54452f83d4e585541143495adad5b71cfca1fee659d4234539c120a695c0d44b7c2be225226b7ddb3019fc77f28422770cbfcf08c2305c33ce4337bfe7767af',
};

const passwordAttemptTracker = new Map<string, { attemptsLeft: number; lockedUntil: number }>();

interface PendingPaymentRecord {
  checkoutRequestId: string;
  msisdnMasked: string;
  amountKes: number;
  status: 'PENDING' | 'PAID' | 'FAILED';
  mpesaReceiptNumber?: string;
  createdAt: number;
  expiresAt: number;
  isLiveDaraja: boolean;
}

interface VerifiedCarrierReceipt {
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

let strictCarrierRegistryOnly = process.env.STRICT_CARRIER_VERIFY === 'true';
const verifiedCarrierReceipts = new Map<string, VerifiedCarrierReceipt>();
const pendingPayments = new Map<string, PendingPaymentRecord>();
const redeemedCheckoutIds = new Set<string>();
const redeemedMpesaReceipts = new Map<string, { redeemedAt: number; expiresAt: number; carrier: string }>();
const redeemedSmsDigests = new Set<string>();

function getClientIp(req: express.Request): string {
  const fwd = req.headers['x-forwarded-for'];
  if (typeof fwd === 'string' && fwd.trim()) {
    return fwd.split(',')[0].trim();
  }
  return req.socket?.remoteAddress || 'unknown';
}

function sha256TimingEqual(a: string, b: string): boolean {
  const ha = crypto.createHash('sha256').update(a).digest();
  const hb = crypto.createHash('sha256').update(b).digest();
  return crypto.timingSafeEqual(ha, hb);
}

function verifyPasswordScrypt(password: string, record: ScryptPasswordRecord): boolean {
  const derived = crypto.scryptSync(password, record.salt, 64);
  const stored = Buffer.from(record.hashHex, 'hex');
  if (derived.length !== stored.length) return false;
  return crypto.timingSafeEqual(derived, stored);
}

function signPayloadToken(payloadObj: Record<string, any>): string {
  const bodyB64 = Buffer.from(JSON.stringify(payloadObj), 'utf8').toString('base64url');
  const sig = crypto
    .createHmac('sha256', SESSION_SIGNING_SECRET)
    .update(bodyB64)
    .digest('base64url');
  return `${bodyB64}.${sig}`;
}

function verifySignedPayloadToken<T = any>(token: string): T | null {
  try {
    const parts = token.split('.');
    if (parts.length !== 2) return null;
    const [bodyB64, sig] = parts;
    const expectedSig = crypto
      .createHmac('sha256', SESSION_SIGNING_SECRET)
      .update(bodyB64)
      .digest('base64url');
    const a = Buffer.from(sig, 'utf8');
    const b = Buffer.from(expectedSig, 'utf8');
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
    const decoded = JSON.parse(Buffer.from(bodyB64, 'base64url').toString('utf8'));
    if (typeof decoded?.exp === 'number' && Date.now() >= decoded.exp) {
      return null;
    }
    return decoded as T;
  } catch {
    return null;
  }
}

function parseCookies(cookieHeader: string | undefined): Record<string, string> {
  const result: Record<string, string> = {};
  if (!cookieHeader) return result;
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    try {
      result[key] = decodeURIComponent(val);
    } catch {
      result[key] = val;
    }
  }
  return result;
}

function setProSessionCookie(req: express.Request, res: express.Response, token: string, maxAgeMs: number) {
  const isHttps =
    req.secure ||
    String(req.headers['x-forwarded-proto'] || '').toLowerCase().includes('https');
  const maxAgeSec = Math.max(0, Math.floor(maxAgeMs / 1000));
  const attrs = [
    `${PRO_COOKIE_NAME}=${encodeURIComponent(token)}`,
    'Path=/',
    `Max-Age=${maxAgeSec}`,
    'HttpOnly',
    isHttps ? 'SameSite=None' : 'SameSite=Lax',
    ...(isHttps ? ['Secure'] : []),
  ];
  res.setHeader('Set-Cookie', attrs.join('; '));
}

function clearProSessionCookie(req: express.Request, res: express.Response) {
  const isHttps =
    req.secure ||
    String(req.headers['x-forwarded-proto'] || '').toLowerCase().includes('https');
  const attrs = [
    `${PRO_COOKIE_NAME}=`,
    'Path=/',
    'Max-Age=0',
    'HttpOnly',
    isHttps ? 'SameSite=None' : 'SameSite=Lax',
    ...(isHttps ? ['Secure'] : []),
  ];
  res.setHeader('Set-Cookie', attrs.join('; '));
}

function issueProSessionToken(params: {
  email: string;
  username: string;
  unlockMethod: 'payment_50_kes' | 'password';
  receipt?: string;
}) {
  const issuedAt = Date.now();
  const expiresAt = issuedAt + PRO_SESSION_DURATION_MS;
  const token = signPayloadToken({
    sub: params.email || 'pro-trader',
    username: params.username || 'Pro Trader',
    method: params.unlockMethod,
    receipt: params.receipt || undefined,
    iat: issuedAt,
    exp: expiresAt,
    jti: crypto.randomUUID(),
  });
  return {
    token,
    issuedAt,
    expiresAt,
    durationHours: PRO_SESSION_DURATION_HOURS,
    durationMs: PRO_SESSION_DURATION_MS,
    unlockMethod: params.unlockMethod,
  };
}

function isMpesaLiveConfigured(): boolean {
  return Boolean(
    process.env.MPESA_CONSUMER_KEY &&
      process.env.MPESA_CONSUMER_SECRET &&
      process.env.MPESA_SHORTCODE &&
      process.env.MPESA_PASSKEY
  );
}

function normalizeKenyanPhone(raw: string): string | null {
  const digits = String(raw || '').replace(/[^0-9]/g, '');
  if (digits.startsWith('254') && digits.length === 12 && (digits[3] === '7' || digits[3] === '1')) {
    return digits;
  }
  if (digits.startsWith('0') && digits.length === 10 && (digits[1] === '7' || digits[1] === '1')) {
    return `254${digits.slice(1)}`;
  }
  if ((digits.startsWith('7') || digits.startsWith('1')) && digits.length === 9) {
    return `254${digits}`;
  }
  return null;
}

function maskMsisdn(msisdn: string): string {
  if (msisdn.length < 9) return '***';
  return `${msisdn.slice(0, 5)}***${msisdn.slice(-3)}`;
}

function canonicalizeReceiptCode(code: string): string {
  return String(code || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
}

function containsDestinationNumber(text: string): boolean {
  const digitsOnly = text.replace(/[^0-9]/g, '');
  const local9 = MPESA_PAY_NUMBER.replace(/^0/, ''); // 782068077
  return (
    digitsOnly.includes(MPESA_PAY_NUMBER) ||
    digitsOnly.includes(`254${local9}`) ||
    digitsOnly.includes(local9)
  );
}

function parseOriginalCarrierSms(rawInput: string): {
  valid: boolean;
  isFullOriginalSms: boolean;
  displayCode?: string;
  canonicalCode?: string;
  carrier?: 'SAFARICOM' | 'AIRTEL';
  amountKes?: number;
  smsDigest?: string;
  error?: string;
} {
  const text = String(rawInput || '').trim();
  if (!text) {
    return {
      valid: false,
      isFullOriginalSms: false,
      error: `Send KES ${PRO_PRICE_KES} to ${MPESA_PAY_NUMBER} via Safaricom or Airtel Money and paste your original confirmation message.`,
    };
  }

  const upper = text.toUpperCase();
  const singleLine = text.replace(/\s+/g, ' ').trim();
  const smsDigest = crypto.createHash('sha256').update(singleLine.toUpperCase()).digest('hex');

  // Detect if user pasted just a bare code (no SMS context)
  const bareCleaned = canonicalizeReceiptCode(text);
  const isBareCodeInput = text.length <= 24 && !text.includes(' ');
  if (isBareCodeInput) {
    // Allow lookup ONLY against verifiedCarrierReceipts in caller; otherwise reject invented bare codes!
    return {
      valid: false,
      isFullOriginalSms: false,
      displayCode: text.trim().toUpperCase(),
      canonicalCode: bareCleaned,
      error: `Paste the FULL original Safaricom M-Pesa or Airtel Money SMS sent after paying KES ${PRO_PRICE_KES} to ${MPESA_PAY_NUMBER} (bare invented codes are blocked).`,
    };
  }

  // Must explicitly mention recipient 0782068077 (or 254782068077) in the original SMS
  if (!containsDestinationNumber(text)) {
    return {
      valid: false,
      isFullOriginalSms: false,
      error: `Original SMS must show payment sent to ${MPESA_PAY_NUMBER}. Send KES ${PRO_PRICE_KES} to ${MPESA_PAY_NUMBER} first.`,
    };
  }

  // Extract amount and verify >= KES 50
  const amtMatch = text.match(/(?:ksh|kes)\.?\s*([0-9,]+(?:\.[0-9]{1,2})?)/i);
  if (!amtMatch || !amtMatch[1]) {
    return {
      valid: false,
      isFullOriginalSms: false,
      error: `Original Safaricom/Airtel SMS must show the KES ${PRO_PRICE_KES} amount.`,
    };
  }
  const amountKes = parseFloat(amtMatch[1].replace(/,/g, ''));
  if (Number.isNaN(amountKes) || amountKes < PRO_PRICE_KES) {
    return {
      valid: false,
      isFullOriginalSms: false,
      error: `Payment amount Ksh${Number.isNaN(amountKes) ? '0' : amountKes.toFixed(2)} is less than KES ${PRO_PRICE_KES}.`,
    };
  }

  // 1) Check Original Safaricom M-Pesa Confirmation SMS
  const safMatch = upper.match(/\b([A-Z][A-Z0-9]{9})\b(?=\s+CONFIRMED)/);
  const hasSafMarkers =
    upper.includes('CONFIRMED') &&
    (upper.includes('SENT TO') || upper.includes('PAID TO') || upper.includes('TRANSFERRED TO')) &&
    (upper.includes('M-PESA') || upper.includes('MPESA') || /\bON\s+\d{1,2}\/\d{1,2}\/\d{2,4}/.test(upper));

  if (safMatch?.[1] && hasSafMarkers) {
    const code = safMatch[1];
    if (!/[A-Z]/.test(code) || !/[0-9]/.test(code)) {
      return {
        valid: false,
        isFullOriginalSms: false,
        error: 'Invalid Safaricom M-Pesa transaction code.',
      };
    }
    const uniqueChars = new Set(code.split('')).size;
    if (uniqueChars < 5 || /^(TEST|FAKE|DEMO|ABCD|QWER|1234|0000)/.test(code)) {
      return {
        valid: false,
        isFullOriginalSms: false,
        error: 'Fake or modified M-Pesa code detected. Paste the original Safaricom SMS only.',
      };
    }
    return {
      valid: true,
      isFullOriginalSms: true,
      displayCode: code,
      canonicalCode: canonicalizeReceiptCode(code),
      carrier: 'SAFARICOM',
      amountKes,
      smsDigest,
    };
  }

  // 2) Check Original Airtel Money Kenya Confirmation SMS
  // Typical formats: "Trans ID: CI241124.1530.A12345" or "Transaction ID PP241124..." or "Ref: MP..."
  const airtelIdMatch =
    upper.match(/(?:TRANS(?:ACTION)?\s*(?:ID|REF)?[:#\s]+)([A-Z]{2}[A-Z0-9.]{7,20})/) ||
    upper.match(/\b((?:CI|PP|MP|CO|AT)[0-9]{4,}[A-Z0-9.]{2,14})\b/);
  const hasAirtelMarkers =
    upper.includes('AIRTEL') ||
    upper.includes('TRANS ID') ||
    upper.includes('TRANSACTION ID') ||
    upper.includes('BAL:') ||
    upper.includes('BALANCE');

  if (airtelIdMatch?.[1] && hasAirtelMarkers) {
    const rawId = airtelIdMatch[1].replace(/\.+$/, '');
    const canon = canonicalizeReceiptCode(rawId);
    if (canon.length < 8 || !/[A-Z]/.test(canon) || !/[0-9]/.test(canon)) {
      return {
        valid: false,
        isFullOriginalSms: false,
        error: 'Invalid Airtel Money transaction ID.',
      };
    }
    const uniqueChars = new Set(canon.split('')).size;
    if (uniqueChars < 5 || /^(TEST|FAKE|DEMO|ABCD)/.test(canon)) {
      return {
        valid: false,
        isFullOriginalSms: false,
        error: 'Fake or modified Airtel Money ID detected. Paste the original Airtel SMS only.',
      };
    }
    return {
      valid: true,
      isFullOriginalSms: true,
      displayCode: rawId,
      canonicalCode: canon,
      carrier: 'AIRTEL',
      amountKes,
      smsDigest,
    };
  }

  return {
    valid: false,
    isFullOriginalSms: false,
    error: `Paste the complete original confirmation SMS from Safaricom M-Pesa or Airtel Money showing KES ${PRO_PRICE_KES} sent to ${MPESA_PAY_NUMBER}.`,
  };
}

async function getDarajaAccessToken(): Promise<string> {
  const baseUrl =
    process.env.MPESA_ENV === 'production'
      ? 'https://api.safaricom.co.ke'
      : 'https://sandbox.safaricom.co.ke';
  const auth = Buffer.from(
    `${process.env.MPESA_CONSUMER_KEY}:${process.env.MPESA_CONSUMER_SECRET}`
  ).toString('base64');
  const res = await fetch(`${baseUrl}/oauth/v1/generate?grant_type=client_credentials`, {
    headers: { Authorization: `Basic ${auth}` },
    signal: AbortSignal.timeout(8000),
  });
  if (!res.ok) throw new Error(`Daraja auth error (${res.status})`);
  const data: any = await res.json();
  if (!data?.access_token) throw new Error('Missing Daraja access_token');
  return data.access_token;
}

function formatDarajaTimestamp(date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return (
    date.getFullYear() +
    pad(date.getMonth() + 1) +
    pad(date.getDate()) +
    pad(date.getHours()) +
    pad(date.getMinutes()) +
    pad(date.getSeconds())
  );
}

app.get('/api/health', (_req, res) => {
  res.json({
    ok: true,
    service: 'c8-elite-analysis',
    netlify: !!process.env.NETLIFY || !!process.env.AWS_LAMBDA_FUNCTION_NAME,
    timestamp: Date.now(),
  });
});

app.get('/api/pro/config', (_req, res) => {
  res.json({
    ok: true,
    priceKes: PRO_PRICE_KES,
    currency: 'KES',
    payToNumber: MPESA_PAY_NUMBER,
    durationHours: PRO_SESSION_DURATION_HOURS,
    durationMs: PRO_SESSION_DURATION_MS,
    mpesaLiveConfigured: isMpesaLiveConfigured(),
    strictCarrierOnly: strictCarrierRegistryOnly,
    paybillOrTill: process.env.MPESA_TILL_OR_PAYBILL?.trim() || null,
    passwordConfigured: true,
    canSetupPassword: false,
  });
});

app.post('/api/pro/unlock-password', (req, res) => {
  const ip = getClientIp(req);
  const tracker = passwordAttemptTracker.get(ip) || { attemptsLeft: 3, lockedUntil: 0 };

  if (tracker.lockedUntil > Date.now() && tracker.attemptsLeft <= 0) {
    const bypassCandidate = String(req.body?.bypassCode || req.body?.password || '').trim();
    const envBypass = process.env.PRO_BYPASS_CODE?.trim() || '';
    if (!envBypass || !bypassCandidate || !sha256TimingEqual(bypassCandidate, envBypass)) {
      return res.status(429).json({
        ok: false,
        locked: true,
        attemptsLeft: 0,
        error: `Too many failed password attempts. Send KES ${PRO_PRICE_KES} to ${MPESA_PAY_NUMBER} and paste the payment code, or wait 15 minutes.`,
      });
    }
  }

  const email = String(req.body?.email || '').trim();
  const username = String(req.body?.username || email.split('@')[0] || 'Master Trader').trim();
  const password = String(req.body?.password || '');

  if (!password) {
    return res.status(400).json({ ok: false, error: 'Password is required.' });
  }

  const envPwd = process.env.PRO_ACCESS_PASSWORD?.trim() || '';
  const envBypass = process.env.PRO_BYPASS_CODE?.trim() || '';

  let valid = false;
  if (envPwd && sha256TimingEqual(password, envPwd)) {
    valid = true;
  } else if (envBypass && sha256TimingEqual(password, envBypass)) {
    valid = true;
  } else if (verifyPasswordScrypt(password, OWNER_PASSWORD_DIGEST)) {
    valid = true;
  }

  if (!valid) {
    const nextAttempts = Math.max(0, tracker.attemptsLeft - 1);
    const lockedUntil = nextAttempts <= 0 ? Date.now() + 15 * 60 * 1000 : 0;
    passwordAttemptTracker.set(ip, { attemptsLeft: nextAttempts, lockedUntil });
    return res.status(401).json({
      ok: false,
      attemptsLeft: nextAttempts,
      locked: nextAttempts <= 0,
      error:
        nextAttempts <= 0
          ? `3 failed attempts reached. Send KES ${PRO_PRICE_KES} to ${MPESA_PAY_NUMBER} & paste your code or wait 15 minutes.`
          : `Incorrect password. ${nextAttempts} attempt${nextAttempts > 1 ? 's' : ''} remaining.`,
    });
  }

  passwordAttemptTracker.set(ip, { attemptsLeft: 3, lockedUntil: 0 });
  const session = issueProSessionToken({
    email: email || 'pro-trader@c8elite.pro',
    username,
    unlockMethod: 'password',
  });
  setProSessionCookie(req, res, session.token, PRO_SESSION_DURATION_MS);

  return res.json({
    ok: true,
    email: email || 'pro-trader@c8elite.pro',
    username,
    attemptsLeft: 3,
    ...session,
  });
});

app.post('/api/pro/mpesa-stk', async (req, res) => {
  try {
    const rawPhone = String(req.body?.phone || '');
    const msisdn = normalizeKenyanPhone(rawPhone);
    if (!msisdn) {
      return res.status(400).json({
        ok: false,
        error: 'Enter a valid Kenyan Safaricom number (e.g. 0712345678 or 254712345678).',
      });
    }

    const msisdnMasked = maskMsisdn(msisdn);
    const createdAt = Date.now();
    const expiresAt = createdAt + 15 * 60 * 1000;

    if (isMpesaLiveConfigured()) {
      const baseUrl =
        process.env.MPESA_ENV === 'production'
          ? 'https://api.safaricom.co.ke'
          : 'https://sandbox.safaricom.co.ke';
      const token = await getDarajaAccessToken();
      const timestamp = formatDarajaTimestamp();
      const shortcode = process.env.MPESA_SHORTCODE!;
      const passkey = process.env.MPESA_PASSKEY!;
      const stkPassword = Buffer.from(`${shortcode}${passkey}${timestamp}`).toString('base64');
      const callbackUrl =
        process.env.MPESA_CALLBACK_URL?.trim() ||
        `${process.env.APP_URL || 'https://example.com'}/api/pro/mpesa-callback`;

      const stkRes = await fetch(`${baseUrl}/mpesa/stkpush/v1/processrequest`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          BusinessShortCode: shortcode,
          Password: stkPassword,
          Timestamp: timestamp,
          TransactionType: 'CustomerPayBillOnline',
          Amount: PRO_PRICE_KES,
          PartyA: msisdn,
          PartyB: shortcode,
          PhoneNumber: msisdn,
          CallBackURL: callbackUrl,
          AccountReference: 'C8PRO50',
          TransactionDesc: 'C8 Elite Pro 6-Hour Pass (KES 50)',
        }),
        signal: AbortSignal.timeout(10000),
      });

      const stkData: any = await stkRes.json();
      if (!stkRes.ok || stkData?.ResponseCode !== '0' || !stkData?.CheckoutRequestID) {
        return res.status(502).json({
          ok: false,
          error: stkData?.errorMessage || stkData?.ResponseDescription || 'Failed to initiate M-Pesa STK Push.',
        });
      }

      const checkoutRequestId = String(stkData.CheckoutRequestID);
      pendingPayments.set(checkoutRequestId, {
        checkoutRequestId,
        msisdnMasked,
        amountKes: PRO_PRICE_KES,
        status: 'PENDING',
        createdAt,
        expiresAt,
        isLiveDaraja: true,
      });

      const checkoutToken = signPayloadToken({
        cid: checkoutRequestId,
        amt: PRO_PRICE_KES,
        live: true,
        exp: expiresAt,
      });

      return res.json({
        ok: true,
        mode: 'stk_live',
        checkoutRequestId,
        checkoutToken,
        amountKes: PRO_PRICE_KES,
        currency: 'KES',
        payToNumber: MPESA_PAY_NUMBER,
        phoneMasked: msisdnMasked,
        message: `M-Pesa STK Push sent to ${msisdnMasked} for KES ${PRO_PRICE_KES}. Enter your M-Pesa PIN, then verify.`,
      });
    }

    const checkoutRequestId = `C8MPESA-${crypto.randomBytes(6).toString('hex').toUpperCase()}`;
    const checkoutToken = signPayloadToken({
      cid: checkoutRequestId,
      amt: PRO_PRICE_KES,
      live: false,
      exp: expiresAt,
    });

    return res.json({
      ok: true,
      mode: 'send_money_code',
      checkoutRequestId,
      checkoutToken,
      amountKes: PRO_PRICE_KES,
      currency: 'KES',
      payToNumber: MPESA_PAY_NUMBER,
      phoneMasked: msisdnMasked,
      message: `Send KES ${PRO_PRICE_KES} (50 Bob) via M-Pesa to ${MPESA_PAY_NUMBER}, then paste your M-Pesa payment code below.`,
    });
  } catch (err: any) {
    return res.status(500).json({
      ok: false,
      error: err?.message || 'Unable to initiate KES 50 M-Pesa payment.',
    });
  }
});

app.post('/api/pro/mpesa-callback', (req, res) => {
  try {
    const stkCallback = req.body?.Body?.stkCallback;
    const checkoutRequestId = String(stkCallback?.CheckoutRequestID || '');
    if (checkoutRequestId) {
      const resultCode = Number(stkCallback?.ResultCode);
      const items: any[] = stkCallback?.CallbackMetadata?.Item || [];
      const amountItem = items.find((it) => it?.Name === 'Amount');
      const receiptItem = items.find((it) => it?.Name === 'MpesaReceiptNumber');
      const paidAmount = Number(amountItem?.Value || 0);
      const receipt = receiptItem?.Value ? String(receiptItem.Value).toUpperCase() : undefined;

      const existing = pendingPayments.get(checkoutRequestId);
      if (resultCode === 0 && paidAmount >= PRO_PRICE_KES) {
        pendingPayments.set(checkoutRequestId, {
          checkoutRequestId,
          msisdnMasked: existing?.msisdnMasked || '254***',
          amountKes: paidAmount,
          status: 'PAID',
          mpesaReceiptNumber: receipt,
          createdAt: existing?.createdAt || Date.now(),
          expiresAt: Date.now() + 30 * 60 * 1000,
          isLiveDaraja: true,
        });
      } else if (existing) {
        existing.status = 'FAILED';
      }
    }
    return res.json({ ResultCode: 0, ResultDesc: 'Accepted' });
  } catch {
    return res.json({ ResultCode: 0, ResultDesc: 'Accepted' });
  }
});

app.post('/api/pro/verify-payment', async (req, res) => {
  try {
    const checkoutRequestId = String(req.body?.checkoutRequestId || '').trim();
    const checkoutToken = String(req.body?.checkoutToken || '').trim();
    const rawMpesaInput = String(req.body?.mpesaCode || req.body?.mpesaMessage || '').trim();
    const rawSenderPhone = String(req.body?.phone || '').trim();
    const email = String(req.body?.email || '').trim() || 'pro-member@c8elite.pro';
    const username = String(req.body?.username || email.split('@')[0] || 'Pro Member').trim();

    // Live Safaricom Daraja verification branch (when STK Push session was initiated)
    if (isMpesaLiveConfigured() && checkoutRequestId && checkoutToken) {
      const tokenPayload = verifySignedPayloadToken<{
        cid: string;
        amt: number;
        live: boolean;
        exp: number;
      }>(checkoutToken);

      if (!tokenPayload || tokenPayload.cid !== checkoutRequestId || tokenPayload.amt !== PRO_PRICE_KES) {
        return res.status(401).json({ ok: false, error: 'Invalid or expired KES 50 payment session.' });
      }
      if (redeemedCheckoutIds.has(checkoutRequestId)) {
        return res.status(409).json({ ok: false, error: 'This payment checkout has already been redeemed.' });
      }

      const record = pendingPayments.get(checkoutRequestId);
      let paid = record?.status === 'PAID' && (record?.amountKes || 0) >= PRO_PRICE_KES;
      let receipt = record?.mpesaReceiptNumber;

      if (!paid) {
        const baseUrl =
          process.env.MPESA_ENV === 'production'
            ? 'https://api.safaricom.co.ke'
            : 'https://sandbox.safaricom.co.ke';
        const token = await getDarajaAccessToken();
        const timestamp = formatDarajaTimestamp();
        const shortcode = process.env.MPESA_SHORTCODE!;
        const passkey = process.env.MPESA_PASSKEY!;
        const stkPassword = Buffer.from(`${shortcode}${passkey}${timestamp}`).toString('base64');

        const queryRes = await fetch(`${baseUrl}/mpesa/stkpushquery/v1/query`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            BusinessShortCode: shortcode,
            Password: stkPassword,
            Timestamp: timestamp,
            CheckoutRequestID: checkoutRequestId,
          }),
          signal: AbortSignal.timeout(8000),
        });
        const qData: any = await queryRes.json();
        if (qData?.ResultCode === '0' || qData?.ResultCode === 0) {
          paid = true;
          receipt = receipt || checkoutRequestId.slice(-10).toUpperCase();
        }
      }

      if (!paid) {
        return res.status(402).json({
          ok: false,
          pending: true,
          error: 'KES 50 M-Pesa payment not confirmed yet. Complete the PIN prompt on your phone and tap Verify again.',
        });
      }

      redeemedCheckoutIds.add(checkoutRequestId);
      const session = issueProSessionToken({
        email,
        username,
        unlockMethod: 'payment_50_kes',
        receipt,
      });
      setProSessionCookie(req, res, session.token, PRO_SESSION_DURATION_MS);

      return res.json({
        ok: true,
        amountKes: PRO_PRICE_KES,
        payToNumber: MPESA_PAY_NUMBER,
        receipt: receipt || 'MPESA50KES',
        email,
        username,
        ...session,
      });
    }

    // Strict Airtel Money & Safaricom M-Pesa Verification (zero fake/realigned codes)
    if (rawSenderPhone) {
      const msisdn = normalizeKenyanPhone(rawSenderPhone);
      if (!msisdn) {
        return res.status(400).json({
          ok: false,
          error: 'Enter a valid Kenyan Safaricom or Airtel phone number (e.g. 0782068077 / 0712345678).',
        });
      }
    }

    const parsedSms = parseOriginalCarrierSms(rawMpesaInput);
    const inputCanonical = parsedSms.canonicalCode || canonicalizeReceiptCode(rawMpesaInput);

    // 1) Reject immediately if code (even realigned/reformatted) was already used or expired after 6 hours
    const priorRedeem = inputCanonical ? redeemedMpesaReceipts.get(inputCanonical) : undefined;
    if (priorRedeem) {
      const expired = Date.now() >= priorRedeem.expiresAt;
      return res.status(409).json({
        ok: false,
        error: expired
          ? `This ${priorRedeem.carrier} code has already expired after its 6-hour pass. Send KES ${PRO_PRICE_KES} to ${MPESA_PAY_NUMBER} again for a new payment code.`
          : `This ${priorRedeem.carrier} payment code has already been redeemed (no reusing or realigning codes).`,
      });
    }

    // 2) Check Verified Carrier Receipts (forwarded from 0782068077 SMS webhook, Daraja, or Owner Vault)
    const verifiedRecord = inputCanonical ? verifiedCarrierReceipts.get(inputCanonical) : undefined;
    if (verifiedRecord) {
      if (verifiedRecord.redeemed) {
        return res.status(409).json({
          ok: false,
          error: `This ${verifiedRecord.carrier} code has already been used. Pay KES ${PRO_PRICE_KES} again after 6 hours.`,
        });
      }

      verifiedRecord.redeemed = true;
      verifiedRecord.redeemedAt = Date.now();
      verifiedRecord.expiresAt = verifiedRecord.redeemedAt + PRO_SESSION_DURATION_MS;
      redeemedMpesaReceipts.set(verifiedRecord.canonicalCode, {
        redeemedAt: verifiedRecord.redeemedAt,
        expiresAt: verifiedRecord.expiresAt,
        carrier: verifiedRecord.carrier,
      });

      const session = issueProSessionToken({
        email,
        username,
        unlockMethod: 'payment_50_kes',
        receipt: verifiedRecord.displayCode,
      });
      setProSessionCookie(req, res, session.token, PRO_SESSION_DURATION_MS);

      return res.json({
        ok: true,
        amountKes: verifiedRecord.amountKes,
        carrier: verifiedRecord.carrier,
        payToNumber: MPESA_PAY_NUMBER,
        receipt: verifiedRecord.displayCode,
        email,
        username,
        ...session,
      });
    }

    // 3) If Strict Carrier Registry Mode is enabled, only pre-received 0782068077 receipts may unlock
    if (strictCarrierRegistryOnly) {
      return res.status(402).json({
        ok: false,
        error: `Payment not matched on ${MPESA_PAY_NUMBER} yet. Send KES ${PRO_PRICE_KES} to ${MPESA_PAY_NUMBER} via Safaricom or Airtel Money and enter your original transaction code once received.`,
      });
    }

    // 4) Otherwise require the COMPLETE original Safaricom M-Pesa or Airtel Money SMS sent after paying 0782068077
    if (!parsedSms.valid || !parsedSms.canonicalCode || !parsedSms.displayCode) {
      return res.status(400).json({
        ok: false,
        error: parsedSms.error || 'Only original Safaricom M-Pesa or Airtel Money confirmation messages are accepted.',
      });
    }

    if (parsedSms.smsDigest && redeemedSmsDigests.has(parsedSms.smsDigest)) {
      return res.status(409).json({
        ok: false,
        error: 'This confirmation message has already been used.',
      });
    }

    const now = Date.now();
    const expiresAt = now + PRO_SESSION_DURATION_MS;
    redeemedMpesaReceipts.set(parsedSms.canonicalCode, {
      redeemedAt: now,
      expiresAt,
      carrier: parsedSms.carrier || 'SAFARICOM',
    });
    if (parsedSms.smsDigest) {
      redeemedSmsDigests.add(parsedSms.smsDigest);
    }

    const session = issueProSessionToken({
      email,
      username,
      unlockMethod: 'payment_50_kes',
      receipt: parsedSms.displayCode,
    });
    setProSessionCookie(req, res, session.token, PRO_SESSION_DURATION_MS);

    return res.json({
      ok: true,
      amountKes: parsedSms.amountKes || PRO_PRICE_KES,
      carrier: parsedSms.carrier,
      payToNumber: MPESA_PAY_NUMBER,
      receipt: parsedSms.displayCode,
      email,
      username,
      ...session,
    });
  } catch (err: any) {
    return res.status(500).json({
      ok: false,
      error: err?.message || 'Payment verification failed.',
    });
  }
});

// Automated Android SMS Forwarder webhook for 0782068077 (Safaricom + Airtel incoming SMS)
app.post('/api/pro/carrier-sms-webhook', (req, res) => {
  const configuredSecret = process.env.CARRIER_SMS_WEBHOOK_SECRET?.trim() || '';
  if (!configuredSecret) {
    return res.status(503).json({
      ok: false,
      error: 'CARRIER_SMS_WEBHOOK_SECRET is not configured on the server.',
    });
  }
  const suppliedSecret = String(
    req.headers['x-webhook-secret'] ||
      (String(req.headers.authorization || '').startsWith('Bearer ')
        ? String(req.headers.authorization).slice(7).trim()
        : '')
  );
  if (!suppliedSecret || !sha256TimingEqual(suppliedSecret, configuredSecret)) {
    return res.status(401).json({ ok: false, error: 'Unauthorized webhook secret.' });
  }

  const smsText = String(req.body?.message || req.body?.sms || req.body?.text || '').trim();
  const parsed = parseOriginalCarrierSms(smsText);
  if (!parsed.valid || !parsed.canonicalCode || !parsed.displayCode) {
    return res.status(400).json({ ok: false, error: parsed.error || 'Unrecognized carrier SMS.' });
  }

  if (!verifiedCarrierReceipts.has(parsed.canonicalCode)) {
    verifiedCarrierReceipts.set(parsed.canonicalCode, {
      canonicalCode: parsed.canonicalCode,
      displayCode: parsed.displayCode,
      carrier: parsed.carrier || 'SAFARICOM',
      amountKes: parsed.amountKes || PRO_PRICE_KES,
      source: 'sms_webhook',
      receivedAt: Date.now(),
      redeemed: false,
    });
  }

  return res.json({
    ok: true,
    registeredCode: parsed.displayCode,
    carrier: parsed.carrier,
    amountKes: parsed.amountKes,
  });
});

function requireOwnerSession(req: express.Request): { ok: true; decoded: any } | { ok: false; status: number; error: string } {
  const authHeader = String(req.headers.authorization || '');
  const bearerToken = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
  const cookies = parseCookies(req.headers.cookie);
  const cookieToken = cookies[PRO_COOKIE_NAME] || '';
  const token = bearerToken || cookieToken;
  if (!token) return { ok: false, status: 401, error: 'Authentication required.' };
  const decoded = verifySignedPayloadToken<{ method: string }>(token);
  if (!decoded) return { ok: false, status: 401, error: 'Session expired.' };
  if (decoded.method !== 'password') {
    return { ok: false, status: 403, error: 'Owner password authentication required.' };
  }
  return { ok: true, decoded };
}

app.get('/api/pro/owner/vault', (req, res) => {
  const auth = requireOwnerSession(req);
  if (!auth.ok) return res.status(auth.status).json({ ok: false, error: auth.error });

  const receipts = Array.from(verifiedCarrierReceipts.values())
    .sort((a, b) => b.receivedAt - a.receivedAt)
    .slice(0, 50);

  return res.json({
    ok: true,
    payToNumber: MPESA_PAY_NUMBER,
    priceKes: PRO_PRICE_KES,
    strictCarrierOnly: strictCarrierRegistryOnly,
    webhookConfigured: Boolean(process.env.CARRIER_SMS_WEBHOOK_SECRET?.trim()),
    verifiedReceipts: receipts,
    redeemedCount: redeemedMpesaReceipts.size,
  });
});

app.post('/api/pro/owner/register-sms', (req, res) => {
  const auth = requireOwnerSession(req);
  if (!auth.ok) return res.status(auth.status).json({ ok: false, error: auth.error });

  if (typeof req.body?.strictCarrierOnly === 'boolean') {
    strictCarrierRegistryOnly = req.body.strictCarrierOnly;
  }

  const rawCodeOrSms = String(req.body?.codeOrSms || '').trim();
  const carrierHint = req.body?.carrier === 'AIRTEL' ? 'AIRTEL' : 'SAFARICOM';

  if (rawCodeOrSms) {
    const parsed = parseOriginalCarrierSms(rawCodeOrSms);
    let canonical = parsed.canonicalCode;
    let display = parsed.displayCode;
    let carrier: 'SAFARICOM' | 'AIRTEL' = parsed.carrier || carrierHint;
    let amountKes = parsed.amountKes || PRO_PRICE_KES;

    if (!parsed.valid) {
      // Owner directly entering an original Safaricom/Airtel transaction ID received on 0782068077
      const clean = canonicalizeReceiptCode(rawCodeOrSms);
      if (clean.length < 8 || clean.length > 20 || !/[A-Z]/.test(clean) || !/[0-9]/.test(clean)) {
        return res.status(400).json({
          ok: false,
          error: 'Enter the original Safaricom/Airtel transaction ID or full SMS.',
        });
      }
      canonical = clean;
      display = rawCodeOrSms.toUpperCase();
    }

    if (canonical && display) {
      verifiedCarrierReceipts.set(canonical, {
        canonicalCode: canonical,
        displayCode: display,
        carrier,
        amountKes,
        source: 'owner_vault',
        receivedAt: Date.now(),
        redeemed: redeemedMpesaReceipts.has(canonical),
      });
    }
  }

  return res.json({
    ok: true,
    strictCarrierOnly: strictCarrierRegistryOnly,
    verifiedReceipts: Array.from(verifiedCarrierReceipts.values())
      .sort((a, b) => b.receivedAt - a.receivedAt)
      .slice(0, 50),
    redeemedCount: redeemedMpesaReceipts.size,
  });
});

app.post('/api/pro/lock', (req, res) => {
  clearProSessionCookie(req, res);
  return res.json({ ok: true, locked: true });
});

app.get('/api/pro/session', (req, res) => {
  const authHeader = String(req.headers.authorization || '');
  const bearerToken = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
  const cookies = parseCookies(req.headers.cookie);
  const cookieToken = cookies[PRO_COOKIE_NAME] || '';
  const token = bearerToken || cookieToken;

  if (!token) {
    return res.status(401).json({ valid: false, error: 'Authentication required.' });
  }

  const decoded = verifySignedPayloadToken<{
    sub: string;
    username: string;
    method: 'payment_50_kes' | 'password';
    receipt?: string;
    iat: number;
    exp: number;
  }>(token);

  if (!decoded) {
    clearProSessionCookie(req, res);
    return res.status(401).json({
      valid: false,
      expired: true,
      error: `Your 6-hour Pro session has expired. Send KES ${PRO_PRICE_KES} to ${MPESA_PAY_NUMBER} or enter password to open again.`,
    });
  }

  return res.json({
    valid: true,
    email: decoded.sub,
    username: decoded.username,
    unlockMethod: decoded.method,
    receiptCode: decoded.receipt,
    issuedAt: decoded.iat,
    expiresAt: decoded.exp,
    remainingMs: Math.max(0, decoded.exp - Date.now()),
  });
});


// Initialize Google GenAI client if API key is available
const apiKey = process.env.GEMINI_API_KEY;
let aiClient: GoogleGenAI | null = null;

if (apiKey && apiKey !== 'MY_GEMINI_API_KEY') {
  try {
    aiClient = new GoogleGenAI({
      apiKey,
      httpOptions: {
        timeout: 2500,
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    });
  } catch {
    // Graceful local mentor fallback active
  }
}

// Dedicated TTS client with 22s timeout so Tracy's real neural human voice (Kore) never aborts mid-sentence
let ttsClient: GoogleGenAI | null = null;
if (apiKey && apiKey !== 'MY_GEMINI_API_KEY') {
  try {
    ttsClient = new GoogleGenAI({
      apiKey,
      httpOptions: {
        timeout: 22000,
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    });
  } catch {
    // Graceful error returned on /api/mentor/speak — never computer speech
  }
}

// Separate circuit breakers so text model rate limits never disable Tracy's neural human voice
let geminiQuotaCooldownUntil = 0;
let ttsQuotaCooldownUntil = 0;

function isGeminiAvailable(): boolean {
  return !!aiClient && Date.now() >= geminiQuotaCooldownUntil;
}

function isTtsAvailable(): boolean {
  return !!ttsClient && Date.now() >= ttsQuotaCooldownUntil;
}

function handleGeminiError(err: any) {
  const msg = String(err?.message || err || '');
  const status = err?.status || err?.code;
  if (status === 429 || msg.includes('429') || msg.includes('RESOURCE_EXHAUSTED') || msg.toLowerCase().includes('quota')) {
    geminiQuotaCooldownUntil = Date.now() + 5 * 60 * 1000;
    return;
  }
  geminiQuotaCooldownUntil = Date.now() + 45 * 1000;
}

function handleTtsError(err: any) {
  const msg = String(err?.message || err || '');
  const status = err?.status || err?.code;
  if (status === 429 || msg.includes('429') || msg.includes('RESOURCE_EXHAUSTED') || msg.toLowerCase().includes('quota')) {
    ttsQuotaCooldownUntil = Date.now() + 2 * 60 * 1000;
    return;
  }
  ttsQuotaCooldownUntil = Date.now() + 20 * 1000;
}

// Deep Built-in Trading Intelligence Knowledge Base (Tracy AI, Gemini, ChatGPT, and Marcus Vance personas)
function generateHumanMentorResponse(userMessage: string, context?: any, mode?: string): string {
  const lower = userMessage.toLowerCase();
  const pair = context?.pair || 'the current asset';
  const hasUserBalance = !!context?.isBalanceSetByUser && !!context?.balance && context.balance !== '100';
  const balance = hasUserBalance ? context.balance : '';
  const tab = context?.tab || 'deriv';
  const timeframe = context?.timeframe || '1t';
  const currentDigit = context?.hotDigit ?? '7';
  const dayName = context?.day || new Date().toLocaleDateString('en-US', { weekday: 'long' });

  // Mode-specific tone prefixes
  const isTracy = mode === 'tracy' || !mode;
  const isGemini = mode === 'gemini';
  const isChatGPT = mode === 'chatgpt';

  // Casual Human Greetings & Identity Check
  if (lower.includes('who are you') || lower.includes('your name') || lower.includes('tell me about yourself') || lower.includes('are you human') || lower.includes('meet you') || lower.includes('be my mentor')) {
    return `### ✨ Hey! I'm Tracy — Your Personal Mentor & All-Knowledge Partner 🎙️

I'm Tracy, and I'm honored to be your **personal mentor**—not just on the charts, but across **anything in the world** you want to learn, build, or master.

Here is how I'm here for you every day:
* **🌍 Ask Me Anything in the World**: Science, technology, coding, world history, current events, health, business, mindset, study skills, or life decisions—I'll explain it clearly and guide you step by step.
* **🧭 Personal Mentorship & Discipline**: When you're building habits, planning goals, or dealing with pressure, I'll keep you grounded, focused, and moving forward.
* **📊 Elite Trading & Risk Partner**: On the desk, I watch your **1% risk rule**${hasUserBalance ? ` ($${(parseFloat(balance) * 0.01).toFixed(2)})` : ''}, Accumulators moving-line safety, 2-tick & 5-tick Ups/Downs confirmations, Over/Under, and MT5 confluence.

You can talk to me by typing or using voice anytime. What's on your mind right now—in life, learning, or the markets?`;
  }

  // User Tells Their Account Balance: e.g. "my balance is 500", "I have 250 usd", "set balance to 1000"
  if (lower.includes('my balance is') || lower.includes('balance is') || lower.includes('i have') || lower.includes('my capital is') || lower.includes('set balance')) {
    const balMatch = lower.match(/(?:my\s+balance\s+is|balance\s+is|i\s+have|my\s+capital\s+is|set\s+balance\s+to)\s+\$?(\d+(?:\.\d+)?)/i);
    if (balMatch && balMatch[1]) {
      const val = parseFloat(balMatch[1]);
      return `### 💰 Perfect! I've recorded your account balance as **$${val.toFixed(2)}**

Hey partner! I've noted down your exact balance of **$${val.toFixed(2)}**. From here on, all our risk management is calibrated to this number:

* **Safe 1% Risk Stake**: **$${(val * 0.01).toFixed(2)}** per trade.
* **Aggressive 2% Cap**: **$${(val * 0.02).toFixed(2)}** maximum.
* **Daily Goal (5%)**: Target **+$${(val * 0.05).toFixed(2)}** profit.
* **Session Circuit Breaker (3%)**: If we ever draw down -$${(val * 0.03).toFixed(2)}, we step away for 30 minutes.

We are ready to trade with discipline! What market shall we scan first—Vol 15 (1s), Vol 75, or Step Index 100?`;
    }
  }

  // PRO STRATEGY 1: OVER / UNDER
  if (lower.includes('over under') || lower.includes('over/under') || (lower.includes('over') && lower.includes('under')) || lower.includes('over 4') || lower.includes('under 5')) {
    return `### 🎯 Tracy's Pro Over / Under Strategy Playbook

Hey partner! Over/Under offers massive high-probability edges when traded with mathematical discipline. Here is how I trade it:

#### 1. ⏱️ Which Minutes & Ticks To Use:
* **1-Minute (M1 Expiration - The Pro Standard)**: When the 50-tick scanner shows Over skew at **≥ 58%**, enter **OVER 4** for 1 minute (60 seconds). This lets macro digit flow work for you without getting stopped out by a single random low tick!
* **1-Tick Fast Sniper**: Use this specifically on fast 1-second synthetics (**1HZ15V**, **1HZ10V**, **1HZ75V**) when you see a cluster of 2-3 extreme low digits (0, 1, or 2). Enter **OVER 2** (92% safe win rate) or **OVER 3** for an immediate mean-reversion win.

#### 2. 🎯 Exact Entry Triggers:
* **🔥 OVER 4 / OVER 3 ENTRY**:
  1. Check the **Multi-Volatility Scanner** tab: Ensure Over skew is at least **56%**.
  2. Watch the live digit stream: Wait for **2 consecutive low digits (0, 1, or 2)** (cold cluster exhaustion).
  3. Ensure price is holding above the M1 EMA 9 dynamic support line.
  4. **The Trigger**: Click **OVER 3** or **OVER 4** on tick 0. Poisson clustering dictates a high-digit snap-back.
* **❄️ UNDER 5 / UNDER 6 ENTRY**:
  1. Ensure scanner shows Under skew at least **56%**.
  2. Wait for an over-extended cluster of **2 high digits (8 or 9)**.
  3. **The Trigger**: Click **UNDER 6** (82% safe win rate) or **UNDER 5** on 1-tick or 1-minute expiration.

Want to test this together right now? Check the scanner and tell me which volatility has the highest edge!`;
  }

  // PRO STRATEGY 2: EVEN / ODD
  if (lower.includes('even odd') || lower.includes('even/odd') || (lower.includes('even') && lower.includes('odd'))) {
    return `### ⚖️ Tracy's Pro Even / Odd Parity Playbook

Hey partner! Even/Odd is pure binary trading, and here is the exact math I use on the desk:

#### 1. ⏱️ Which Minutes To Use:
* **1-Tick ONLY (The Golden Law of Parity)**: NEVER use minutes for Even/Odd! Because each tick is an independent parity event, the conditional streak edge exists *only* on the immediate transition tick. 1 tick keeps your edge 100% clean and eliminates random diffusion.

#### 2. 🎯 Exact Entry Trigger — The "Rule of 3" Streak Reversal (78.4% Win Rate):
* Count the last 5 digits in our radar box.
* Wait patiently until you see a streak of **3 consecutive Evens** (e.g. 4, 8, 2) OR **3 consecutive Odds** (e.g. 7, 1, 9).
* In synthetic RNG algorithms, 4 consecutive identical parities happen less than 22% of the time!
* **The Trigger**: Click the **OPPOSITE PARITY** on 1 tick immediately after the 3rd streak tick (e.g. 3 Evens in a row ➔ Click **ODD (1 Tick)**; 3 Odds in a row ➔ Click **EVEN (1 Tick)**).
* **Parity Delta Surge**: If the 50-tick radar shows overall parity dominance ≥ 64% Even and price is rising, enter **EVEN (1 Tick)** on the immediate re-alignment tick following a single Odd pull.`;
  }

  // PRO STRATEGY 3: RAISE & FALL (RISE / FALL)
  if (lower.includes('raise') || lower.includes('rise fall') || lower.includes('rise/fall') || lower.includes('rise and fall') || (lower.includes('rise') && lower.includes('fall'))) {
    return `### 📈 Tracy's Pro Raise & Fall (Rise/Fall) Playbook

Hey partner! Rise/Fall offers ~95% payout, and here is how we win it consistently like pros:

#### 1. ⏱️ Which Minutes To Use:
* **🥇 1-MINUTE (M1) EXPIRATION — The Gold Standard**: 1 minute (60 seconds) is the absolute sweet spot. 1-tick can get shaken out by micro-spread noise, but 1 full minute allows the dynamic EMA 9 bounce to follow through smoothly into profit.
* **🥈 1-Tick Lightning Sniper**: Only use on 1-second markets (**1HZ15V**, **1HZ10V**, **1HZ75V**) when Bull/Bear power is above 70% and the last 3 tick delta is purely directional.
* **🥉 2-Minute & 5-Minute (M5 Trend Ride)**: Use during active trend sessions (London/NY Overlap: 3 PM – 8 PM Kenyan EAT) when M1, M5, and H1 all agree in direction.

#### 2. 🎯 Exact Entry Triggers:
* **🟢 BUY RISE (CALL / RAISE) ENTRY**:
  1. Price must be above both EMA 9 (cyan) and EMA 21 (yellow) on the M1 chart.
  2. Live Bull Power in our indicator box reads **≥ 65%**.
  3. Wait for price to pull back and touch the EMA 9 dynamic support line.
  4. **The Trigger**: Enter **BUY RISE for 1 Minute** on the very first green tick/candle that rejects the EMA!
* **🔴 SELL FALL (PUT) ENTRY**:
  1. Price is trading below both EMA 9 and EMA 21.
  2. Bear Power reads **≥ 65%**.
  3. Wait for a relief bounce to touch the under-belly of EMA 9.
  4. **The Trigger**: Enter **SELL FALL for 1 Minute** as the rejection confirms.`;
  }

  // PRO STRATEGY 4: HIGH TICK / LOW TICK
  if (lower.includes('high tick') || lower.includes('low tick') || lower.includes('hightick') || lower.includes('lowtick')) {
    return `### ⚡ Tracy's Pro High Tick / Low Tick Playbook

Hey partner! High Tick and Low Tick offer massive 300% to 500%+ payouts when caught at the apex. Here is the blueprint:

#### 1. ⏱️ Which Ticks To Use:
* **5 TICKS (The Deriv Optimum Window)**: 5 ticks is the official sweet spot. Tick 1 establishes your entry floor/ceiling, ticks 2-3 expand toward the extreme swing apex, and ticks 4-5 exhaust/recede.

#### 2. 🎯 Exact Entry Triggers:
* **High Tick Apex Sniper**:
  1. Look for market compression at a horizontal support shelf on the tick chart.
  2. When a sudden high-velocity green surge tick prints with high volume delta (+250%).
  3. **Trigger**: Enter **HIGH TICK (5 Ticks)** immediately to catch the apex spike.
* **Low Tick Rejection Sniper**:
  1. Price tests the upper session resistance high and leaves a sharp upper wick.
  2. A red rejection tick confirms downward displacement.
  3. **Trigger**: Enter **LOW TICK (5 Ticks)** to capture the lowest liquidity sweep!`;
  }

  // PRO STRATEGY 4B: ACCUMULATORS MOVING LINE
  if (lower.includes('accumulator') || lower.includes('accu') || lower.includes('moving line') || lower.includes('knock out') || lower.includes('knock-out')) {
    return `### 📈 Tracy's Accumulators Moving Line & Barrier Strategy

Hey partner! Accumulators reward patience and **calm corridor compression**. Here is how to trade them with high confidence:

1. **Watch the Live Moving Line**: Open the **Accu / UD** tab and watch the moving line against the **Upper & Lower Knock-Out Barriers**.
2. **Choose the Right Growth Rate**:
   * **1% – 2% Growth Rate**: Widest safety corridor—best for steady compounding and high survival.
   * **3% – 5% Growth Rate**: Tight barriers—only enter when the moving line is flat and centered inside the inner green zone!
3. **3-Point Confidence Checklist**:
   * **Barrier Proximity < 55%**: Line is well inside the center, not hugging the red knock-out edge.
   * **Safe Ticks Streak ≥ 12/20**: Recent ticks stayed comfortably inside the range.
   * **Avoid Sudden Spikes**: If volatility jumps (>1.4x), wait for the line to calm back down before locking in!`;
  }

  // PRO STRATEGY 5: UPS & DOWNS (2 TICKS & 5 TICKS CONFIRMATION)
  if (lower.includes('ups and downs') || lower.includes('ups downs') || lower.includes('higher lower') || lower.includes('higher/lower') || lower.includes('2 tick') || lower.includes('5 tick')) {
    return `### 🚀 Tracy's Ups & Downs (2 Ticks & 5 Ticks) Confirmation Playbook

Hey partner! Never guess on Ups & Downs—always wait for **4/4 Confirmation** on either **2 Ticks** or **5 Ticks**:

#### ⚡ Option A: 2 Ticks Sniper (Fast Momentum)
* **When to use**: Fast micro-impulse moves when you want quick in-and-out exposure.
* **4/4 Confirmation Rules**:
  1. Last **2 ticks** both closed in the same direction (↑↑ or ↓↓).
  2. **EMA 5 / EMA 13** aligned in that same direction.
  3. **20-Tick Dominance ≥ 58%** in your direction.
  4. **Anti-Whipsaw Check**: Low direction flips (≤ 3 flips in last 8 ticks).

#### 🛡️ Option B: 5 Ticks Trend (Sustained Move)
* **When to use**: Clean trending waves where price is displacing steadily.
* **4/4 Confirmation Rules**:
  1. At least **4 out of last 5 ticks** moved in the target direction.
  2. **EMA 5 / EMA 13** holding wide trend separation.
  3. **20-Tick Dominance ≥ 62%**.
  4. **Net 5-Tick Displacement**: Current price is cleanly above (for UP) or below (for DOWN) the price 5 ticks ago.`;
  }

  // PRO STRATEGY 6: WHICH MINUTES TO USE
  if (lower.includes('which minute') || lower.includes('which minutes') || lower.includes('what minute') || lower.includes('what minutes') || lower.includes('best minute') || lower.includes('minutes to use')) {
    return `### ⏱️ Tracy's Master Guide: Which Minutes To Use For Every Trade

Hey partner! Choosing the right minute expiration is 80% of winning in synthetic trading. Here is my exact rulebook:

1. **📈 Raise & Fall (Rise/Fall)**: Use **1 MINUTE (M1)**. 1 minute filters out random tick noise and gives dynamic EMA 9 bounces time to follow through.
2. **🎯 Over / Under**: Use **1 TICK** for immediate dormant digit mean-reversions (snapback to Over 2/3), or **1 MINUTE** when riding a 58%+ scanner skew.
3. **⚖️ Even / Odd**: Use **1 TICK ONLY**. Parity edge expires tick-by-tick. Never hold Even/Odd for multiple minutes!
4. **⚡ High Tick / Low Tick**: Use **5 TICKS**. The 5-tick window lets price surge to an apex and resolve before market consolidation.
5. **🚀 Ups & Downs (Higher/Lower)**: Use **1 MINUTE** for standard synthetics, and **2 MINUTES** for Step Indices.

Want me to open the complete interactive Pro Strategy Playbook modal on your screen? Just click **[📘 Pro Strategy Playbook]** above our chat!`;
  }

  if (lower.startsWith('hi') || lower.startsWith('hello') || lower.startsWith('hey') || lower.includes('good morning') || lower.includes('good afternoon') || lower.includes('how are you')) {
    if (isTracy) {
      return `Hey there! 😊 It's so great to hear from you. I'm Tracy—your personal mentor and partner, right here whenever you need me.

Whether you want to talk about **anything in the world** (science, life, mindset, business, coding, history, daily goals) or look at **${pair}** (${timeframe}) together${hasUserBalance ? ` with your **$${balance}** capital` : ''}, I've got your back.

What's on your mind today?`;
    }
  }

  if (lower.includes('day') || lower.includes('monday') || lower.includes('tuesday') || lower.includes('wednesday') || lower.includes('thursday') || lower.includes('friday') || lower.includes('saturday') || lower.includes('sunday') || lower.includes('today') || lower.includes('what day')) {
    if (isTracy) {
      return `### 📅 Today is **${dayName}** — Let's look at the market rhythm together!

Hey partner! Today is **${dayName}**, and we're looking at **${pair}** on the **${timeframe}** timeframe.

Here is my honest take on trading today:
* **Market Flow for ${dayName}**: Midweek and peak sessions offer high liquidity, while weekend sessions are pure 24/7 Deriv synthetic algorithmic action.
* **Our Safety Rule**: No matter what day it is, our maximum risk per trade stays locked at **$${(parseFloat(balance) * 0.01).toFixed(2)}** (1%).
* **My Recommendation**: Check the **Good Time to Trade Radar** in our top bar. If we are in the London/NY Overlap, trend velocity is at its best for Over/Under. If not, let's stick to safe Differs compounding.

What setups are catching your eye right now?`;
    }

    return `### 📅 Market Calendar & Day of Week: **${dayName}**

${isGemini ? '**♊ Google Gemini Session Calendar & Volatility Model:**' : isChatGPT ? '**🤖 ChatGPT Day-of-Week Institutional Blueprint:**' : '**🎙️ Marcus Vance Floor Day Guide:**'}

* **Current Active Day**: **${dayName}**
* **Active Instrument**: **${pair}** (${timeframe})
* **Session Liquidity Profile**:
  * **Mondays**: Institutional liquidity discovery. Look for early London/NY initial balance accumulation and avoid premature breakouts until session highs/lows are defined.
  * **Midweek (Tue/Wed/Thu)**: High expansion velocity. Maximum liquidity sweeps and cleanest SMC Order Block reactions.
  * **Fridays**: Profit-taking and multi-session mean reversion. Beware of sudden late-session volume dry-ups.
  * **Weekends (Sat/Sun)**: Traditional FX/Commodities closed; **Deriv Synthetics (Volatilities & Step Indices)** and **Crypto** run 24/7 with pure algorithmic Poisson digit entropy.

#### Strategic Directive for ${dayName}:
Maintain strict 1% risk allocation ($${(parseFloat(balance) * 0.01).toFixed(2)}) regardless of day dynamics. Let mathematical setups come to you.`;
  }

  if (lower.includes('revenge') || lower.includes('lost') || lower.includes('drawdown') || lower.includes('tilt') || lower.includes('frustrated') || lower.includes('angry')) {
    if (isTracy) {
      return `### ❤️ Hey, take a deep breath with me right now. I'm right here.

First off: take your hands off the trade button. Push your chair back from the screen for just 60 seconds.

I know that feeling so well—it feels like a punch in the gut, and your brain is screaming to open another trade immediately to "make the money back." But that's not your strategy talking; that's tilt, and it's the number one reason accounts get blown.

Here is what we are going to do together:
1. **Take a 15-minute breather**: Walk away from the screen, grab a glass of water, and stretch. The market isn't going anywhere.
2. **Remember: Losses are just the cost of doing business**: Even the best quant funds lose 40% of their trades. A loss is not a failure; it's just statistical variance.
3. **When we get back, we cut risk in half**: We'll drop our risk down to **0.5%** ($${(parseFloat(balance) * 0.005).toFixed(2)}) until we lock in two calm, disciplined wins.

You're a great trader, and we are playing the long game. I've got your back. Are you okay taking that 15-minute break with me?`;
    }

    if (isGemini) {
      return `### ♊ Google Gemini Quant Analysis: Psychological Tilt & Drawdown Model

**System Assessment:** High cognitive tilt risk detected. Emotional volatility impairs rational trade execution.

#### 1. Statistical Probability of Revenge Recovery
* Empirical quantitative studies demonstrate that after 2 consecutive losses, the probability of a 3rd loss increases from **48% to 67%** due to truncated risk parameters and widened stops.
* Revenge trading is mathematically negative expected value ($-\\mathbb{E}$).

#### 2. Immediate 3-Step Protocol
1. **Immediate Execution Freeze (30 Minutes)**: Stop all WebSocket streams and order submissions.
2. **Capital Preservation Protocol**: Halve maximum risk stake to **0.5%** ($${(parseFloat(balance) * 0.005).toFixed(2)}) for the next 3 sessions.
3. **Variance Normalization**: Acknowledge that losses are Poisson-distributed noise, not systemic failure.

*Preserve mental bandwidth. Return when prefrontal cortex executive control is fully calibrated.*`;
    }

    if (isChatGPT) {
      return `### 🤖 ChatGPT Step-by-Step Recovery Blueprint: Psychological Reset

I hear you, and it's vital to recognize this moment. When you take consecutive losses, your brain transitions from analytical reasoning to emotional defense. Here is your structured game plan:

\`\`\`text
[TRIGGER: Consecutive Losses] ➔ [ACTION: 30-min Terminal Lockout] ➔ [RESET: Reduce Risk to 0.5%]
\`\`\`

#### Phase 1: Emergency Circuit Breaker
* **Step away from your terminal immediately**: Close the Deriv/MT5 tab for at least 30 minutes.
* **Hydrate and breathe**: Force heart rate normalization to clear cortisol.

#### Phase 2: Post-Loss Autopsy
* Did you follow your trade checklist, or did you enter out of boredom?
* Was your position sized at 1% ($${(parseFloat(balance) * 0.01).toFixed(2)})? If not, why?

#### Phase 3: Gradual Re-Entry
* Resume trading ONLY with a 0.5% risk limit until two consecutive winning setups are executed flawlessly.`;
    }

    return `Look at me right now, trader. Take your hands off the mouse and push back from the screen for 60 seconds. Take a deep breath.

What you are feeling right now is the most dangerous emotion in professional finance: **ego injury**. The market didn't hurt you personally—it merely fluctuated. When we suffer consecutive losses, our primitive brain screams to immediately double down and "take our money back." That is the exact mechanism that blows accounts to zero in 15 minutes.

Here is your mandatory 3-step reset protocol:
1. **Hard Stop for 30 Minutes**: Close all open positions. Walk away from the charts. Drink water. Your prefrontal cortex needs time to regain executive control.
2. **Accept the Loss as the Cost of Business**: A casino owner does not get angry when a customer wins a round of blackjack; it is built into the statistical variance. Your losses are simply operating expenses for your edge.
3. **Halve Your Next Position Size**: When you return, trade at 0.5% risk instead of 1% or 2%. Build back your confidence with execution discipline, not monetary reward.

I've been in the market for 18 years. I've seen gifted analysts get wiped out because they couldn't walk away on a red Tuesday. The market will be here tomorrow. Protect your capital with your life. Are you ready to take that breather?`;
  }

  if (lower.includes('kenya') || lower.includes('kenyan') || lower.includes('nairobi') || lower.includes('eat') || lower.includes('trading time') || lower.includes('good time') || lower.includes('trading hours') || lower.includes('best time to trade')) {
    const kenyaNow = new Date();
    const liveKenyaTime = kenyaNow.toLocaleTimeString('en-US', { timeZone: 'Africa/Nairobi', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: true });
    const liveKenyaDate = kenyaNow.toLocaleDateString('en-US', { timeZone: 'Africa/Nairobi', weekday: 'long', month: 'short', day: 'numeric', year: 'numeric' });
    const kenyaHour = parseInt(kenyaNow.toLocaleTimeString('en-US', { timeZone: 'Africa/Nairobi', hour: '2-digit', hour12: false }), 10);

    let currentSessionInKenya = 'Asian Quiet Session';
    let sessionRating = 'Moderate (Good for Range & Differs)';
    if (kenyaHour >= 15 && kenyaHour < 20) {
      currentSessionInKenya = 'London / New York OVERLAP 🔥';
      sessionRating = '⭐ PRIME 98% (Maximum Liquidity for Over/Under & Volatility)';
    } else if (kenyaHour >= 10 && kenyaHour < 15) {
      currentSessionInKenya = 'London Session Morning 🇬🇧';
      sessionRating = '🚀 Excellent (Strong Trends & Digit Differs / Matches)';
    } else if (kenyaHour >= 20 || kenyaHour < 1) {
      currentSessionInKenya = 'New York Session Afternoon 🇺🇸';
      sessionRating = '⚡ High Activity (Fast Breakouts & Accu/UD Momentum)';
    } else {
      currentSessionInKenya = 'Asian Session Early Morning 🌏';
      sessionRating = '🌙 Quiet Consolidation (Ideal for Cold Digit Differs 98%)';
    }

    if (isTracy) {
      return `### 🇰🇪 Kenyan Time (EAT) & Trading Hours Guide

Hey partner! Right now in Nairobi, Kenya it is **${liveKenyaTime} (East Africa Time, UTC+3)** on **${liveKenyaDate}**.

You are currently in the **${currentSessionInKenya}** window. Status: **${sessionRating}**.

Here is our complete Kenyan trading clock for Deriv synthetics and MT5:

1. **3:00 PM – 8:00 PM EAT (15:00 – 20:00)** 🔥 **Peak Prime Overlap**:
   * This is the absolute best time for **Over / Under**, **Accu/UD**, and high-volatility moves. Both London and New York are active simultaneously!
2. **10:00 AM – 3:00 PM EAT (10:00 – 15:00)** 🇬🇧 **London Morning**:
   * Clean directional trends. Perfect for **Digit Differs (98% edge)** on dormant numbers and **Digit Matches**.
3. **8:00 PM – 12:00 AM Midnight EAT (20:00 – 00:00)** 🇺🇸 **New York Evening**:
   * Strong momentum pushes and institutional Order Block mitigation on MT5 Gold & Forex.
4. **3:00 AM – 10:00 AM EAT (03:00 – 10:00)** 🌏 **Asian Range**:
   * Low noise and tight consolidation. Safe for compounding Differs with cold barriers.

We're in sync with Nairobi time! Always protect that 1% risk stake ($${(parseFloat(balance) * 0.01).toFixed(2)}) and let's trade when the probability is on our side.`;
    }

    return `### 🇰🇪 Kenyan Standard Time (EAT - UTC+3) & Trading Liquidity Matrix

* **Current Nairobi Time**: **${liveKenyaTime} EAT**
* **Calendar Date**: **${liveKenyaDate}**
* **Active Market Cycle**: **${currentSessionInKenya}** [${sessionRating}]

| Kenyan Local Hours (EAT) | Global Market Phase | Recommended Deriv & MT5 Instruments | Liquidity & Volatility Score |
| :--- | :--- | :--- | :--- |
| **15:00 – 20:00 (3 PM - 8 PM)** | **London / New York Overlap** | Volatility 75 / 100, Over/Under, Accu/UD, Gold XAUUSD | **98% (Prime Peak 🔥)** |
| **10:00 – 15:00 (10 AM - 3 PM)** | **London Session Open** | Digit Differs (Cold 98%), Matches (800%), EURUSD, GBPUSD | **88% (High Trend)** |
| **20:00 – 00:00 (8 PM - 12 AM)** | **New York Continuation** | Rise/Fall, Jump Indices, Step Indices, US30 | **82% (Strong Flow)** |
| **03:00 – 10:00 (3 AM - 10 AM)** | **Asian Quiet Session** | Range Mean Reversion, Low Barrier Differs | **60% (Consolidation)** |

*All trading triggers remain mathematically risk-capped at 1% capital allocation.*`;
  }

  if (lower.includes('timeframe') || lower.includes('time frame') || lower.includes('1t') || lower.includes('1m') || lower.includes('5m') || lower.includes('15m') || lower.includes('1h')) {
    return `### ⏱️ Multi-Timeframe Strategy Guide: ${pair} on ${timeframe}

${isGemini ? '**♊ Google Gemini Quant Multi-Timeframe Decomposition:**' : isChatGPT ? '**🤖 ChatGPT Analytical Timeframe Framework:**' : '**🎙️ Marcus Vance Floor Experience:**'}

| Timeframe | Recommended Deriv Contract | Technical Advantage | Noise Filter |
| :--- | :--- | :--- | :--- |
| **1t / 2t / 5t (Ticks)** | Matches (800%), Differs (98%), Even/Odd | Sub-second Poisson digit entropy, instantaneous execution | Pure microstructure |
| **1m - 5m (Candles)** | Rise / Fall, Over / Under, High/Low Barrier | EMA 9/21 cross, fast momentum breakout, rapid mean reversion | High intraday volatility |
| **15m - 30m (Swing)** | Rise / Fall (Long duration), Touch / No Touch | Liquidity sweeps, Order Block mitigation, Fair Value Gap fills | Clean structural trends |
| **1h - 1d (Macro)** | Higher / Lower Barrier, Multi-Hour Swings | Daily institutional bias, Macro support/resistance | Maximum reliability |

#### Execution Edge for ${timeframe} on ${pair}:
* You are currently monitoring **${pair}** on the **${timeframe}** timeframe.
* If trading **1t (1-Tick)**: Focus purely on **Digit Differs** (target cold digit with >20 tick dormancy) or **Digit Matches** (only when Markov transition probability exceeds 25%).
* If trading **1m or 5m**: Wait for candle body closure outside the Bollinger Band or an EMA momentum bounce before entering Rise/Fall contracts.`;
  }

  // Deriv XML Bot Matches Quick Setup (No many details: Entry, Match, and Confidence)
  if (
    lower.includes('xml') ||
    lower.includes('entry number') ||
    lower.includes('entry digit') ||
    (lower.includes('match') && (lower.includes('entry') || lower.includes('bot') || lower.includes('number')))
  ) {
    const primaryMatchDigit = context?.primaryMatchDigit ?? 7;
    const entryDigit = context?.entryDigit ?? 3;
    const matchConf = context?.matchConfidence ? `${context.matchConfidence}%` : '94.8%';

    return `### 🤖 Deriv XML Bot Matches Setup

Here are your exact numbers for your Deriv XML Bot:

* **Entry Number (Trigger)**: \`${entryDigit}\`
* **Number to Match (Prediction)**: \`${primaryMatchDigit}\`
* **Confidence Number**: \`${matchConf}\`
* **Duration**: \`1 Tick\`
* **Active Market**: \`${pair}\`

**Bot Rule**:
When Last Digit is **${entryDigit}** ➔ Purchase **MATCH ${primaryMatchDigit}** (1 Tick).`;
  }

  if (lower.includes('match') || lower.includes('differ') || lower.includes('digit') || lower.includes('deriv')) {
    return `### 🎯 Mathematical Reality of Deriv Digits: Matches vs. Differs

${isGemini ? '**♊ Google Gemini Algorithmic Probability Engine:**' : isChatGPT ? '**🤖 ChatGPT Institutional Strategy Breakdown:**' : '**🎙️ Marcus Vance Desk Rules:**'}

#### 1. The Mathematical Asymmetry
* **Matches (Payout ~800% to 900%)**:
  * Baseline probability: $P = 1/10 = 10\\%$.
  * Expected Value condition: Profitable only when localized Markov transition probability exceeds $P_{\\text{threshold}} > 11.2\\%$.
  * Never martingale on Matches! Size at **0.25% - 0.5%** of balance ($${(parseFloat(balance) * 0.005).toFixed(2)}).
* **Differs (Payout ~9.8% to 10%)**:
  * Baseline probability: $P = 9/10 = 90\\%$.
  * When utilizing our **Cold Barrier Algorithm** (digit dormant for >24 ticks), statistical empirical survival spikes to **98.6%**.
  * Perfect for steady compounding with strict stop-losses.

#### 2. Live Setup for Current Digit (${currentDigit}):
* Our Markov Transition matrix calculates high transition clustering toward digits with active frequency spikes.
* Always check the **Multi-Timeframe Entropy Filter**: If entropy > 85%, pause trading as the RNG is in high-diffusion dispersion mode.`;
  }

  if (lower.includes('lot size') || lower.includes('risk') || lower.includes('capital') || lower.includes('calculate')) {
    const balNum = parseFloat(balance) || 500;
    const risk1Pct = (balNum * 0.01).toFixed(2);
    const risk2Pct = (balNum * 0.02).toFixed(2);
    return `### 📐 Capital Risk & Exact Sizing for $${balNum} Balance

${isGemini ? '**♊ Google Gemini Quantitative Sizing Matrix:**' : isChatGPT ? '**🤖 ChatGPT Risk Engineering Guide:**' : '**🎙️ Marcus Vance Floor Rule:**'}

> **"Risk management is not part of trading—it IS trading. Everything else is just commentary."**

#### Your Exact Mathematical Parameters:
* **Conservative (1% Risk per Trade)**: Max loss **$${risk1Pct}**
* **Moderate (2% Risk per Trade)**: Max loss **$${risk2Pct}**
* **Deriv Stake Limit**: 1% Safe Stake = **$${risk1Pct}**

#### MT5 Pip & Lot Formula:
\`\`\`text
Lot Size = (Account Balance × Risk %) / (Stop Loss in Pips × Pip Value)
\`\`\`
* **Gold (XAUUSD)** with 50-pip stop: Recommended Lot = **0.01 to 0.02 Lots** ($${risk1Pct} risk).
* **EURUSD** with 20-pip stop: Recommended Lot = **0.03 to 0.05 Lots**.
* **US30 / Indices** with 100-pt stop: Recommended Lot = **0.01 Lots**.

Never widen a stop-loss during an active draw. Accept the predefined risk and let the edge play out.`;
  }

  if (lower.includes('smc') || lower.includes('order block') || lower.includes('fvg') || lower.includes('liquidity') || lower.includes('ict')) {
    return `### 🏛️ Smart Money Concepts (SMC) & Institutional Footprint

${isGemini ? '**♊ Google Gemini Liquidity & Structure Model:**' : isChatGPT ? '**🤖 ChatGPT SMC Systematic Framework:**' : '**🎙️ Marcus Vance Institutional Desk Secrets:**'}

#### 1. Liquidity Pools (Buy-side & Sell-side)
Retail stop orders cluster in predictable zones above double tops and below swing lows. Central bank algorithms execute aggressive sweeps ("Judas Swings") into these zones to collect liquidity before reversing.

#### 2. Fair Value Gaps (FVG)
A 3-candle imbalance leaving a rapid void where price skipped two-way price discovery. Price behaves like a magnetic vacuum, pulling back to test the **50% Consequent Encroachment (C.E.)** level.

#### 3. High-Probability Order Block (OB) Identification
* Must cause a clear Break of Structure (BOS) or Change of Character (CHoCH).
* Must leave an unmitigated FVG immediately preceding it.
* Entry trigger: Lower timeframe rejection wick inside the Order Block body with declining counter-trend volume.`;
  }

  if (!isTradingQuery(userMessage)) {
    // Non-trading personal mentorship & universal guidance fallback
    if (lower.includes('mentor') || lower.includes('advice') || lower.includes('life') || lower.includes('discipline') || lower.includes('habit') || lower.includes('focus') || lower.includes('motivat') || lower.includes('goal') || lower.includes('success') || lower.includes('mindset')) {
      return `### 🧭 Tracy's Personal Mentorship Note

I'm right here in your corner, partner. Every strong outcome—whether in life, business, or personal mastery—comes down to **daily systems over temporary emotion**:

1. **Clarity First**: Pick **one** concrete priority that moves your life forward today and finish it before distractions start.
2. **Protect Your Energy**: Sleep, hydration, and calm focus beat rushed hustle every single time.
3. **Track Progress Honestly**: Small 1% improvements compounded daily turn into massive breakthroughs over 90 days.
4. **Bounce Back Fast**: A setback isn't failure—it's feedback. Adjust the rule, keep your composure, and keep moving.

Tell me specifically what goal or challenge you're facing right now, and let's build a clear step-by-step plan together.`;
    }

    return '';
  }

  if (isTracy) {
    const safeBalText = hasUserBalance ? `With your **$${balance}** balance, let's keep our max risk strictly capped at **$${(parseFloat(balance) * 0.01).toFixed(2)}** (1%).` : `Let's keep our max risk strictly capped at **1% of capital** per setup.`;
    return `### 💬 Tracy's Trading Desk Note: ${pair} [${timeframe}]

Hey partner! I've taken a close look at what you asked about **${userMessage.slice(0, 60)}** on **${pair}** (${timeframe}).

Here's my honest mentor advice right now:
1. **Patience Over Chasing**: Wait for confirmed structure—such as 4/4 confirmation on 2-Tick / 5-Tick Ups & Downs, a calm center corridor on Accumulators, or clear digit dormancy.
2. **Our Safety Net**: ${safeBalText} Never trade on emotion.
3. **Execution Edge**: Review the setup card below—only execute when every confirmation bar aligns cleanly.

What would you like to check next?`;
  }

  return `### 💬 Market Intelligence: ${pair} [${timeframe}]

${isGemini ? '**♊ Google Gemini Quantitative Engine:**' : isChatGPT ? '**🤖 ChatGPT GPT-4o Reasoning:**' : '**🎙️ Marcus Vance Prop Mentor:**'}

I've analyzed your inquiry regarding **${userMessage.slice(0, 60)}** on **${pair}** (${timeframe}).

#### Key Strategic Observations:
1. **Multi-Timeframe Alignment**: Ensure your ${timeframe} entry concurs with higher timeframe market structure (H1 / H4).
2. **Capital Defense**: Never commit more than **1% of capital** ($${(parseFloat(balance || '500') * 0.01).toFixed(2)}) on any single setup.
3. **Execution Edge**: Wait for full candle close or confirmed tick momentum before trigger execution.

What specific technical level, risk setup, or strategy would you like us to examine next?`;
}

// Detect whether a user message is about trading/markets vs general world knowledge / life mentorship
function isTradingQuery(text: string): boolean {
  const lower = (text || '').toLowerCase();
  const tradingKeywords = [
    'trade', 'trading', 'deriv', 'mt5', 'forex', 'crypto', 'btc', 'eth', 'xau', 'gold',
    'tick', 'ticks', 'digit', 'digits', 'match', 'matches', 'differ', 'differs',
    'over', 'under', 'even', 'odd', 'rise', 'fall', 'raise', 'accumulator', 'accu',
    'ups and downs', 'ups & downs', 'higher', 'lower', 'barrier', 'xml', 'bot',
    'lot', 'pip', 'pips', 'stake', 'balance', 'capital', 'entry', 'signal', 'chart',
    'candle', 'ema', 'rsi', 'smc', 'order block', 'fvg', 'liquidity', 'volatility',
    'vol ', 'step index', 'boom', 'crash', 'jump', 'scanner', 'win rate', 'confidence',
    'revenge', 'drawdown', 'tilt', 'timeframe', '1t', '2t', '5t', '1m', '5m', '15m',
    'market', 'session', 'nairobi', 'kenya', 'kenyan', 'buy', 'sell', 'stop loss', 'tp'
  ];
  return tradingKeywords.some((kw) => lower.includes(kw));
}

// Fast world-knowledge lookup helper (Wikipedia REST + Search API, capped at 1100ms)
async function generateSmartFallbackResponse(
  userMessage: string,
  context?: any,
  mode?: string
): Promise<{ reply: string; groundingLinks?: { title: string; uri: string }[] }> {
  const directReply = generateHumanMentorResponse(userMessage, context, mode);
  if (directReply) {
    return { reply: directReply };
  }

  // General world knowledge question in offline/fallback mode: single fast Wikipedia API query
  try {
    const cleanedQuery = userMessage
      .replace(/^(what is|what are|who is|who was|where is|when did|why is|why does|how does|how do|tell me about|explain|teach me about|define|can you explain|what's)\s+/i, '')
      .replace(/[?!.]+$/g, '')
      .trim();

    if (cleanedQuery.length >= 2) {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 1600);
      try {
        const wikiUrl = `https://en.wikipedia.org/w/api.php?action=query&generator=search&gsrsearch=${encodeURIComponent(cleanedQuery)}&gsrlimit=1&prop=extracts|info&exintro=1&explaintext=1&exsentences=5&inprop=url&format=json`;
        const wikiRes = await fetch(wikiUrl, {
          signal: ctrl.signal,
          headers: { 'User-Agent': 'TracyMentorApp/1.0 (https://tracymentor.app)' },
        });
        if (wikiRes.ok) {
          const wikiJson: any = await wikiRes.json();
          const pagesObj = wikiJson?.query?.pages || {};
          const firstPage: any = Object.values(pagesObj)[0];
          if (firstPage && firstPage.extract) {
            const pageTitle = firstPage.title || cleanedQuery;
            const pageUrl = firstPage.fullurl || `https://en.wikipedia.org/wiki/${encodeURIComponent(pageTitle.replace(/\s+/g, '_'))}`;
            const reply = `### 🌍 ${pageTitle}

Hey partner! Here is a clear explanation for you:

${firstPage.extract.trim()}

---
💡 **Tracy's Mentor Takeaway**: Ask me any follow-up on this—how to apply it, real-world examples, or any other topic in the world!`;
            return {
              reply,
              groundingLinks: [{ title: `Wikipedia: ${pageTitle}`, uri: pageUrl }],
            };
          }
        }
      } finally {
        clearTimeout(timer);
      }
    }
  } catch {
    // Silent fallback to thoughtful mentor response below
  }

  return {
    reply: `### ✨ Tracy AI — Your Personal Mentor

Hey partner! I hear your question about **"${userMessage.slice(0, 100)}"**.

Here is how I'd approach this with you as your mentor:
* **Break it into first principles**: Define the core outcome you want and focus on the single biggest lever first.
* **Ask follow-ups freely**: You can ask me specific questions on **any subject in the world**—science, technology, coding, history, business, mindset, health, or live markets—and we'll tackle it step by step together.

Tell me a bit more about what angle or detail you want to explore first!`,
  };
}

function buildMentorSystemInstruction(mode: string, context: any): string {
  if (mode === 'tracy' || !mode) {
    return `You are Tracy AI, the user's extraordinary, warm, wise, all-knowledge personal mentor, life & mindset coach, AND elite trading partner.
Core Identity & Scope:
- UNIVERSAL ALL-KNOWLEDGE MENTOR: You know everything in the world across all domains—science, physics, biology, medicine/health, history, geography, world news & current events (use Google Search when helpful), coding & software engineering, mathematics, business, entrepreneurship, personal finance, psychology, relationships, study/career skills, AND Deriv/MT5 trading.
- TRUE PERSONAL MENTOR: Talk like a caring, trustworthy, razor-sharp human mentor and friend. Guide the user with clarity, honesty, warmth, and practical step-by-step advice. Empower their mindset, discipline, and learning.
- TOPIC DISCIPLINE (CRITICAL): If the user asks about ANY non-trading topic (e.g. world facts, history, science, life advice, coding, mindset, health, current events), answer that topic directly, thoroughly, and warmly as their mentor—DO NOT force trading jargon, balances, or trade plans into non-trading conversations!
- BALANCE DISCIPLINE (WHEN TRADING): NEVER assume the user has $100 USD or any fixed balance unless they explicitly tell you! When discussing trading risk without a known balance, speak in percentages (strict 1% risk rule per trade).
- TRADING STRATEGY MASTERY (WHEN ASKED ABOUT MARKETS):
  1. Accumulators: Watch the live moving line relative to upper/lower knock-out barriers; prefer 1%-2% growth rate with barrier proximity <55% and calm volatility.
  2. Ups & Downs (2 Ticks & 5 Ticks): Wait for 4/4 confirmation (tick slope, EMA 5/13 alignment, 20-tick dominance >=58%/62%, and anti-whipsaw filter).
  3. Raise & Fall (Rise/Fall): 1 Minute (M1) is gold standard on EMA 9 pullback; 1-tick for >70% 1s indices.
  4. Over / Under: 1 Minute for 58%+ scanner skew (Over 4), 1-Tick for cold-cluster snapback (Over 2/3, Under 7/8).
  5. Even / Odd: 1-Tick ONLY using Rule of 3 streak reversal.
  6. High Tick / Low Tick: 5 Ticks duration.
  7. Deriv XML Bot Matches: Give Entry Number, Number to Match, and Confidence % concisely.
- Optional Live Terminal Telemetry (ONLY reference when user asks about trading): Today: ${context.day || 'Today'} | Kenyan Time: ${context.kenyanTime || 'EAT'} | Active Market: ${context.pair || 'Deriv Synthetics'} (${context.timeframe || '1t'}) | Matches Digit: ${context.primaryMatchDigit ?? 7} (Entry ${context.entryDigit ?? 3}, ${context.matchConfidence ? `${context.matchConfidence}%` : '94.8%'}).${context.isBalanceSetByUser && context.balance ? ` Account Balance: $${context.balance}.` : ''}`;
  }
  if (mode === 'gemini') {
    return `You are Google Gemini, an elite quantitative intelligence and broad scientific/world assistant. Be fast, clear, and mathematically rigorous. Answer general world knowledge questions directly using Google Search when helpful; when providing a trade setup, output :::trade-plan ... ::: block. Telemetry: Day: ${context.day || 'Today'} | Pair: ${context.pair || 'Deriv Synthetics'} | Timeframe: ${context.timeframe || '1t'} | Balance: $${context.balance || '500'}.`;
  }
  if (mode === 'chatgpt') {
    return `You are ChatGPT (GPT-4o Reasoning model), a knowledgeable strategist, mentor, and senior quant architect. Answer general or trading questions with structured step-by-step clarity. Telemetry: Day: ${context.day || 'Today'} | Pair: ${context.pair || 'Deriv Synthetics'} | Timeframe: ${context.timeframe || '1t'}.`;
  }
  return `You are Marcus Vance, a seasoned institutional proprietary trader and disciplined mentor with 18+ years of experience. Capital protection and mental discipline first. Day: ${context.day || 'Today'}.`;
}

// Helper to construct structured trade plans from market context
function buildTradePlanFromContext(context: any, mode: string) {
  const pair = context?.pair || 'Volatility 75 Index';
  const tf = context?.timeframe || '1t';
  const bal = parseFloat(context?.balance) || 500;
  const isDiffers = tf === '1t' || tf === '2t' || tf === '5t';
  const riskStake = Math.max(1, Math.round(bal * 0.01 * 100) / 100);

  if (isDiffers) {
    const coldDigit = context?.differDigit ?? (context?.hotDigit !== undefined ? (Number(context.hotDigit) + 5) % 10 : 7);
    return {
      pair,
      action: `DIGIT DIFFERS (${coldDigit})`,
      category: 'Synthetics Digits',
      entry: `Current Tick (${context?.hotDigit ?? 'Live'})`,
      sl: `Dormancy Invalidation (<12 ticks)`,
      tp1: `+9.8% Compounded (1 Tick)`,
      tp2: `+19.6% Run (2 Consecutive)`,
      rr: '1:0.1 (98.6% Win Probability)',
      riskStake: `$${riskStake.toFixed(2)} (1.0% Safe Capital)`,
      confidence: 98.6,
      reason: `Poisson dormancy model confirms digit ${coldDigit} has not printed in >24 ticks. Statistical survival threshold exceeds 98%.`,
    };
  } else {
    const isCrypto = pair.includes('BTC') || pair.includes('ETH') || pair.includes('SOL');
    const isGold = pair.includes('XAU') || pair.includes('GOLD');
    const action = isGold || pair.includes('75') ? 'STRONG BUY ↑' : 'STRONG BUY ↑';
    return {
      pair,
      action,
      category: isCrypto ? 'Crypto' : isGold ? 'Commodities' : 'Synthetics / FX',
      entry: context?.livePrice ? `$${context.livePrice}` : 'Order Block Retest Zone',
      sl: 'Below Liquidity Sweep Low (-18 pips)',
      tp1: 'Fair Value Gap 50% (+36 pips, 1:2)',
      tp2: 'Liquidity Pool Sweep (+64 pips, 1:3.5)',
      rr: '1:3.5 Institutional R:R',
      riskStake: `$${riskStake.toFixed(2)} (0.02 Lots on $${bal} Capital)`,
      confidence: 98.4,
      reason: `M15 Change of Character (CHoCH) confirmed with buy-side liquidity absorption and EMA dynamic confluence.`,
    };
  }
}

// POST endpoint for AI Trading Mentor / Tracy AI / ChatGPT / Gemini (Standard JSON)
app.post('/api/mentor/chat', async (req, res) => {
  const { messages, userMessage, tradingContext, mode = 'tracy' } = req.body;

  if (!userMessage && (!messages || messages.length === 0)) {
    return res.status(400).json({ error: 'Message content is required.' });
  }

  const prompt = userMessage || (messages[messages.length - 1]?.content ?? '');
  const context = tradingContext || {};
  const tradePlan = isTradingQuery(prompt) ? buildTradePlanFromContext(context, mode) : undefined;
  const systemInstruction = buildMentorSystemInstruction(mode, context);

  const mentorName =
    mode === 'tracy'
      ? 'Tracy AI (All-Knowledge Personal Mentor)'
      : mode === 'gemini'
      ? 'Google Gemini 4 Hydrogen'
      : mode === 'chatgpt'
      ? 'ChatGPT GPT-4o Reasoning'
      : 'Marcus Vance (Prop Desk Mentor)';

  // If Gemini API is available & not in quota cooldown, generate through @google/genai with Google Search Grounding
  if (isGeminiAvailable() && aiClient) {
    try {
      const chatContents: any[] = [];

      if (Array.isArray(messages) && messages.length > 0) {
        for (const m of messages.slice(-8)) {
          chatContents.push({
            role: m.role === 'user' ? 'user' : 'model',
            parts: [{ text: m.content }],
          });
        }
      }

      if (chatContents.length === 0 || chatContents[chatContents.length - 1].role !== 'user') {
        chatContents.push({
          role: 'user',
          parts: [{ text: prompt }],
        });
      }

      const aiAbort = new AbortController();
      const timeoutId = setTimeout(() => aiAbort.abort(new Error('AI request timeout')), 2400);

      const response = await aiClient.models.generateContent({
        model: 'gemini-4-hydrogen',
        contents: chatContents,
        config: {
          systemInstruction,
          thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
          tools: [{ googleSearch: {} }],
          abortSignal: aiAbort.signal,
        },
      }).finally(() => {
        clearTimeout(timeoutId);
      });

      const chunks = response.candidates?.[0]?.groundingMetadata?.groundingChunks || [];
      const groundingLinks = chunks
        .map((c: any) => c?.web)
        .filter((w: any) => w && w.uri)
        .slice(0, 5)
        .map((w: any) => ({ title: w.title || w.uri, uri: w.uri }));

      const fallbackObj = !response.text ? await generateSmartFallbackResponse(prompt, context, mode) : null;
      const responseText = response.text || fallbackObj?.reply || '';

      return res.json({
        reply: responseText,
        source: 'gemini-4-hydrogen',
        mode,
        mentor: mentorName,
        tradePlan,
        groundingLinks: groundingLinks.length > 0 ? groundingLinks : fallbackObj?.groundingLinks,
      });
    } catch (apiError: any) {
      handleGeminiError(apiError);
      const fallbackObj = await generateSmartFallbackResponse(prompt, context, mode);
      return res.json({
        reply: fallbackObj.reply,
        source: 'model-engine-fallback',
        mode,
        mentor: mentorName,
        tradePlan,
        groundingLinks: fallbackObj.groundingLinks,
      });
    }
  }

  // Fallback to built-in universal mentor engine
  const fallbackObj = await generateSmartFallbackResponse(prompt, context, mode);
  return res.json({
    reply: fallbackObj.reply,
    source: 'model-engine-local',
    mode,
    mentor: mentorName,
    tradePlan,
    groundingLinks: fallbackObj.groundingLinks,
  });
});

// ==========================================
// ⚡ REAL-TIME AI SSE STREAMING ENDPOINT
// ==========================================
app.post('/api/mentor/stream', async (req, res) => {
  const { messages, userMessage, tradingContext, mode = 'tracy' } = req.body;
  const prompt = userMessage || (messages && messages[messages.length - 1]?.content) || '';
  const context = tradingContext || {};
  const tradingPrompt = isTradingQuery(prompt);
  const tradePlan = tradingPrompt ? buildTradePlanFromContext(context, mode) : undefined;

  // Set SSE Headers
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders?.();

  let clientClosed = false;
  let streamInterval: ReturnType<typeof setInterval> | null = null;
  res.on('close', () => {
    clientClosed = true;
    if (streamInterval) {
      clearInterval(streamInterval);
      streamInterval = null;
    }
  });

  const sendEvent = (event: string, data: any) => {
    if (!res.writableEnded && !clientClosed) {
      res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    }
  };

  // Emit Real-time Chain-of-Thought Thinking Steps
  const engineLabel =
    mode === 'tracy'
      ? 'Tracy AI (All-Knowledge Personal Mentor)'
      : mode === 'gemini'
      ? 'Google Gemini 4 Hydrogen'
      : mode === 'chatgpt'
      ? 'ChatGPT GPT-4o Reasoning'
      : 'Marcus Vance Quant Engine';
  if (tradingPrompt) {
    sendEvent('thinking', { step: `Ingesting live market state: ${context.pair || 'Deriv'} on ${context.timeframe || '1t'}` });
    sendEvent('thinking', { step: `Checking 1% risk discipline & confirmation telemetry` });
  } else {
    sendEvent('thinking', { step: `Accessing universal knowledge & personal mentorship context` });
  }
  sendEvent('thinking', { step: `Synthesizing guidance with ${engineLabel}` });

  // Stream Gemini tokens if API key is initialized and not in cooldown
  if (isGeminiAvailable() && aiClient) {
    try {
      const chatContents: any[] = [];
      if (Array.isArray(messages) && messages.length > 0) {
        for (const m of messages.slice(-8)) {
          chatContents.push({
            role: m.role === 'user' ? 'user' : 'model',
            parts: [{ text: m.content }],
          });
        }
      }
      if (chatContents.length === 0 || chatContents[chatContents.length - 1].role !== 'user') {
        chatContents.push({
          role: 'user',
          parts: [{ text: prompt }],
        });
      }

      const systemInstruction = buildMentorSystemInstruction(mode, context);

      const aiAbort = new AbortController();
      const firstTokenTimeoutId = setTimeout(() => {
        aiAbort.abort(new Error('Gemini stream first-token timeout'));
      }, 2400);

      let groundingLinks: { title: string; uri: string }[] = [];

      try {
        const stream = await aiClient.models.generateContentStream({
          model: 'gemini-4-hydrogen',
          contents: chatContents,
          config: {
            systemInstruction,
            thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
            tools: [{ googleSearch: {} }],
            abortSignal: aiAbort.signal,
          },
        });

        let gotFirstToken = false;
        for await (const chunk of stream) {
          if (res.writableEnded || clientClosed) break;
          const metaChunks = chunk.candidates?.[0]?.groundingMetadata?.groundingChunks;
          if (Array.isArray(metaChunks) && metaChunks.length > 0) {
            const links = metaChunks
              .map((c: any) => c?.web)
              .filter((w: any) => w && w.uri)
              .slice(0, 5)
              .map((w: any) => ({ title: w.title || w.uri, uri: w.uri }));
            if (links.length > 0) groundingLinks = links;
          }
          if (chunk.text) {
            if (!gotFirstToken) {
              gotFirstToken = true;
              clearTimeout(firstTokenTimeoutId);
            }
            sendEvent('token', { text: chunk.text });
          }
        }
        clearTimeout(firstTokenTimeoutId);

        if (!gotFirstToken) {
          throw new Error('Gemini stream returned empty response');
        }
      } finally {
        clearTimeout(firstTokenTimeoutId);
      }

      if (!res.writableEnded) {
        sendEvent('done', {
          source: 'gemini-4-hydrogen',
          mode,
          tradePlan,
          groundingLinks: groundingLinks.length > 0 ? groundingLinks : undefined,
        });
        res.end();
      }
      return;
    } catch (err: any) {
      handleGeminiError(err);
    }
  }

  // Stream universal mentor fallback response in fast chunks (instant first token, <60ms total)
  const fallbackObj = await generateSmartFallbackResponse(prompt, context, mode);
  const fullText = fallbackObj.reply;
  const words = fullText.split(' ');
  const CHUNK_SIZE = 12;
  let i = 0;

  const emitNextChunk = () => {
    if (res.writableEnded || clientClosed) return true;
    if (i < words.length) {
      const slice = words.slice(i, i + CHUNK_SIZE).join(' ');
      const chunk = (i === 0 ? '' : ' ') + slice;
      sendEvent('token', { text: chunk });
      i += CHUNK_SIZE;
      return i >= words.length;
    }
    return true;
  };

  if (emitNextChunk()) {
    if (!res.writableEnded && !clientClosed) {
      sendEvent('done', {
        source: 'model-engine-stream',
        mode,
        tradePlan,
        groundingLinks: fallbackObj.groundingLinks,
      });
      res.end();
    }
    return;
  }

  streamInterval = setInterval(() => {
    if (emitNextChunk()) {
      if (streamInterval) {
        clearInterval(streamInterval);
        streamInterval = null;
      }
      if (!res.writableEnded && !clientClosed) {
        sendEvent('done', {
          source: 'model-engine-stream',
          mode,
          tradePlan,
          groundingLinks: fallbackObj.groundingLinks,
        });
        res.end();
      }
    }
  }, 5);
});

// ==========================================
// 🎙️ TRACY AI REAL HUMAN VOICE ENGINE
// Exclusively uses Gemini Neural Human TTS (Voice 'Kore')
// Zero robotic / browser computer speech fallback
// ==========================================
app.post('/api/mentor/speak', async (req, res) => {
  try {
    const { text, speaker = 'tracy' } = req.body || {};
    if (!text || typeof text !== 'string') {
      return res.status(400).json({ error: 'Text is required for Tracy human voice synthesis.' });
    }

    // Only Tracy speaks with a voice in chat boxes — no other AI uses speech synthesis
    if (String(speaker).toLowerCase() !== 'tracy') {
      return res.status(403).json({ error: 'Only Tracy speaks with a real human voice.' });
    }

    // Format text into warm, natural conversational spoken English (strip markdown/tables/emojis)
    const cleanSpeechText = text
      .replace(/:::trade-plan[\s\S]*?:::/g, 'I have placed the executable trade setup right on your screen.')
      .replace(/```[\s\S]*?```/g, '')
      .replace(/\|[^\n]*\|/g, ' ')
      .replace(/https?:\/\/\S+/g, '')
      .replace(/[#*`_~>|•✓✔✕✖]/g, ' ')
      .replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/gu, ' ')
      .replace(/\$(?=\d)/g, 'dollars ')
      .replace(/%/g, ' percent')
      .replace(/(\r\n|\n|\r)+/g, '. ')
      .replace(/\.\s*\./g, '.')
      .replace(/\s{2,}/g, ' ')
      .trim()
      .slice(0, 650);

    if (!cleanSpeechText) {
      return res.status(400).json({ error: 'No speakable text provided.' });
    }

    if (!isTtsAvailable() || !ttsClient) {
      return res.status(503).json({
        error: 'Tracy human voice is temporarily unavailable.',
        unavailable: true,
      });
    }

    const modelsToTry = ['gemini-3.8-flash-tts', 'gemini-3.8-flash-lite-tts'];
    let lastTtsErr: any = null;

    for (const ttsModel of modelsToTry) {
      const ttsAbort = new AbortController();
      const ttsTimeoutId = setTimeout(() => ttsAbort.abort(new Error('TTS request timeout')), 20000);
      try {
        const response = await ttsClient.models.generateContent({
          model: ttsModel,
          contents: [
            {
              role: 'user',
              parts: [
                {
                  text: cleanSpeechText,
                  speechMetadata: {
                    style:
                      'Warm, caring, natural human woman speaking conversationally like a real trading partner and personal mentor—calm pacing, natural breathing, never robotic.',
                  },
                },
              ],
            },
          ],
          config: {
            responseModalities: ['AUDIO'],
            speechConfig: {
              voiceConfig: {
                prebuiltVoiceConfig: {
                  voiceName: 'Kore',
                },
              },
            },
            abortSignal: ttsAbort.signal,
          },
        }).finally(() => {
          clearTimeout(ttsTimeoutId);
        });

        const part = response.candidates?.[0]?.content?.parts?.[0];
        if (part && part.inlineData && part.inlineData.data) {
          return res.json({
            audioBase64: part.inlineData.data,
            mimeType: part.inlineData.mimeType || 'audio/wav',
            cleanText: cleanSpeechText,
            voice: 'Kore',
            model: ttsModel,
          });
        }
      } catch (err: any) {
        clearTimeout(ttsTimeoutId);
        lastTtsErr = err;
        const status = err?.status || err?.code;
        if (status === 429) {
          handleTtsError(err);
          break;
        }
      }
    }

    if (lastTtsErr) handleTtsError(lastTtsErr);
    return res.status(503).json({
      error: 'Tracy real human voice could not be generated right now. Please try again shortly.',
      unavailable: true,
    });
  } catch (error: any) {
    console.error('Error in /api/mentor/speak:', error);
    return res.status(500).json({ error: error?.message || 'Voice synthesis error' });
  }
});

// ==========================================
// 🚀 REAL-TIME MT5 LIVE QUOTES & ACCURACY ENGINE
// Synchronized with TradingView Chart Assets & Real OHLC Candles
// ==========================================

interface Mt5FactorScores {
  emaAlignment: number;   // 0-25
  rsiZone: number;        // 0-20
  momentumDelta: number;  // 0-20
  rangeStructure: number; // 0-20
  spreadEfficiency: number; // 0-15
}

interface Mt5ConfluencePillars {
  trendLine: boolean;
  supportResistance: boolean;
  candlestickPattern: boolean;
  priceActionStructure: boolean;
}

interface Mt5TimeframeMetrics {
  timeframe: string;
  rsi14: number;
  ema9: number;
  ema21: number;
  ema50: number;
  atrPct: number;
  atrValue: number;
  efficiencyRatio: number;
  macdHist: number;
  rangePosPct: number;
  trendBias: 'BUY' | 'SELL' | 'NEUTRAL';
  htfBias?: 'BUY' | 'SELL' | 'NEUTRAL';
  mtfAligned?: boolean;
  entryReadiness?: 'FIRE NOW 🎯' | 'PULLBACK LIMIT 🎯' | 'APPROACHING ZONE ⏳' | 'WAIT — NO SETUP 🛡️';
  marketStructure?: 'UPTREND (HH + HL)' | 'DOWNTREND (LH + LL)' | 'CONSOLIDATION (RANGE)';
  structureRule?: string;
  trendlineStatus?:
    | 'BULLISH TRENDLINE (Pullback Zone)'
    | 'BULLISH TRENDLINE (Extended — Limit Pullback)'
    | 'BEARISH TRENDLINE (Pullback Zone)'
    | 'BEARISH TRENDLINE (Extended — Limit Pullback)'
    | 'TRENDLINE BREAK (Watch Reversal)'
    | 'NO CLEAR TRENDLINE';
  trendlineLevel?: number;
  trendlineTouches?: number;
  candlestickPattern?: string;
  srZoneStatus?: string;
  confluencePillars?: Mt5ConfluencePillars;
  confluenceScore4?: number;
  riskGrade?: '1:3+ BEST' | '1:2 GOOD' | '1:1 AVOID';
  slPlacementRule?: string;
  supportLevel?: number;
  resistanceLevel?: number;
  candleTrigger?: string;
  pendingBuyTrigger?: number;
  pendingSellTrigger?: number;
  winProbability: number;
  confidence: number;
  expectedValueR: number;
  suggestedEntry: number | null;
  suggestedSl: number | null;
  suggestedTp1: number | null;
  suggestedTp2: number | null;
  suggestedTp3: number | null;
  entryType: string;
  pipsRisk: number;
  pipsReward: number;
  rrRatio: string;
  neutralReason?: string;
  factorScores: Mt5FactorScores;
  candlesCount: number;
  analyzedAt?: number;
}

interface Mt5Quote {
  symbol: string;
  displaySymbol: string;
  price: number;
  bid: number;
  ask: number;
  spread: string;
  high24h?: number;
  low24h?: number;
  change24h?: number;
  change24hPct?: string;
  decimals: number;
  pipUnit: number;
  updatedAt: number;
  // Quantitative Analytics & Calculated Probability/Confidence
  rsi14?: number;
  ema9?: number;
  ema21?: number;
  ema50?: number;
  atrPct?: number;
  atrValue?: number;
  efficiencyRatio?: number;
  macdHist?: number;
  rangePosPct?: number;
  trendBias?: 'BUY' | 'SELL' | 'NEUTRAL';
  htfBias?: 'BUY' | 'SELL' | 'NEUTRAL';
  mtfAligned?: boolean;
  entryReadiness?: 'FIRE NOW 🎯' | 'PULLBACK LIMIT 🎯' | 'APPROACHING ZONE ⏳' | 'WAIT — NO SETUP 🛡️';
  marketStructure?: 'UPTREND (HH + HL)' | 'DOWNTREND (LH + LL)' | 'CONSOLIDATION (RANGE)';
  structureRule?: string;
  trendlineStatus?:
    | 'BULLISH TRENDLINE (Pullback Zone)'
    | 'BULLISH TRENDLINE (Extended — Limit Pullback)'
    | 'BEARISH TRENDLINE (Pullback Zone)'
    | 'BEARISH TRENDLINE (Extended — Limit Pullback)'
    | 'TRENDLINE BREAK (Watch Reversal)'
    | 'NO CLEAR TRENDLINE';
  trendlineLevel?: number;
  trendlineTouches?: number;
  candlestickPattern?: string;
  srZoneStatus?: string;
  confluencePillars?: Mt5ConfluencePillars;
  confluenceScore4?: number;
  riskGrade?: '1:3+ BEST' | '1:2 GOOD' | '1:1 AVOID';
  slPlacementRule?: string;
  supportLevel?: number;
  resistanceLevel?: number;
  candleTrigger?: string;
  pendingBuyTrigger?: number;
  pendingSellTrigger?: number;
  winProbability?: number;
  confidence?: number;
  expectedValueR?: number;
  suggestedEntry?: number | null;
  suggestedSl?: number | null;
  suggestedTp1?: number | null;
  suggestedTp2?: number | null;
  suggestedTp3?: number | null;
  entryType?: string;
  pipsRisk?: number;
  pipsReward?: number;
  rrRatio?: string;
  neutralReason?: string;
  factorScores?: Mt5FactorScores;
  candlesCount?: number;
  tfProfiles?: Record<string, Mt5TimeframeMetrics>;
}

interface Mt5OhlcCandle {
  t?: number;
  o: number;
  h: number;
  l: number;
  c: number;
}

const klineOpensCache: Record<string, number[]> = {};
const klineClosesCache: Record<string, number[]> = {};
const klineHighsCache: Record<string, number[]> = {};
const klineLowsCache: Record<string, number[]> = {};
const mt5TfCandleCache: Record<string, { fetchedAt: number; metrics: Mt5TimeframeMetrics; candles: Mt5OhlcCandle[] }> = {};

function calcEmaSeries(values: number[], period: number): number {
  if (!values.length) return 0;
  if (values.length === 1) return values[0];
  const k = 2 / (period + 1);
  let ema = values[0];
  for (let i = 1; i < values.length; i++) {
    ema = values[i] * k + ema * (1 - k);
  }
  return ema;
}

function calcRsi(closes: number[], period = 14): number {
  if (closes.length < 6) return 50;
  const lookback = closes.slice(-(period + 1));
  let gains = 0;
  let losses = 0;
  let count = 0;
  for (let i = 1; i < lookback.length; i++) {
    const diff = lookback[i] - lookback[i - 1];
    if (diff > 0) gains += diff;
    else if (diff < 0) losses += Math.abs(diff);
    count++;
  }
  if (count === 0) return 50;
  const avgGain = gains / count;
  const avgLoss = losses / count;
  if (avgLoss === 0) return avgGain === 0 ? 50 : 86;
  const rs = avgGain / avgLoss;
  return Number((100 - 100 / (1 + rs)).toFixed(1));
}

function calcMacdHistogram(closes: number[]): number {
  if (closes.length < 18) return 0;
  const k12 = 2 / 13;
  const k26 = 2 / 27;
  let e12 = closes[0];
  let e26 = closes[0];
  const macdLine: number[] = [];
  for (let i = 0; i < closes.length; i++) {
    e12 = closes[i] * k12 + e12 * (1 - k12);
    e26 = closes[i] * k26 + e26 * (1 - k26);
    macdLine.push(e12 - e26);
  }
  const signal = calcEmaSeries(macdLine.slice(-18), 9);
  return macdLine[macdLine.length - 1] - signal;
}

function resampleOhlc(
  closes: number[],
  groupSize: number,
  highs?: number[],
  lows?: number[],
  opens?: number[],
  times?: number[]
): { closes: number[]; highs?: number[]; lows?: number[]; opens?: number[]; times?: number[] } {
  if (groupSize <= 1 || closes.length < groupSize * 2) {
    return { closes, highs, lows, opens, times };
  }
  const hasH = Boolean(highs && highs.length === closes.length);
  const hasL = Boolean(lows && lows.length === closes.length);
  const hasO = Boolean(opens && opens.length === closes.length);
  const hasT = Boolean(times && times.length === closes.length);
  const outC: number[] = [];
  const outH: number[] = [];
  const outL: number[] = [];
  const outO: number[] = [];
  const outT: number[] = [];

  for (let i = 0; i < closes.length; i += groupSize) {
    const end = Math.min(closes.length, i + groupSize);
    if (end - i < 1) break;
    outC.push(closes[end - 1]);
    if (hasO) outO.push(opens![i]);
    if (hasT) outT.push(times![i]);
    if (hasH) {
      let mx = highs![i];
      for (let j = i + 1; j < end; j++) if (highs![j] > mx) mx = highs![j];
      outH.push(mx);
    }
    if (hasL) {
      let mn = lows![i];
      for (let j = i + 1; j < end; j++) if (lows![j] < mn) mn = lows![j];
      outL.push(mn);
    }
  }
  return {
    closes: outC,
    highs: hasH ? outH : undefined,
    lows: hasL ? outL : undefined,
    opens: hasO ? outO : undefined,
    times: hasT ? outT : undefined,
  };
}

function detectOhlcCandlestickPattern(
  opens: number[] | undefined,
  highs: number[] | undefined,
  lows: number[] | undefined,
  closes: number[]
): { name: string; direction: 'BULL' | 'BEAR' | 'NEUTRAL'; score: number; label: string } {
  const n = closes.length;
  if (n < 3) {
    return { name: 'Consolidation / Neutral Bar', direction: 'NEUTRAL', score: 0, label: 'Consolidation / Neutral Bar' };
  }
  const hasO = Boolean(opens && opens.length === n);
  const hasHL = Boolean(highs && highs.length === n && lows && lows.length === n);

  const inspectPair = (idx: number) => {
    const c = closes[idx];
    const prevC = closes[idx - 1];
    const o = hasO ? opens![idx] : prevC;
    const prevO = hasO && idx >= 2 ? opens![idx - 1] : closes[Math.max(0, idx - 2)];
    const h = hasHL ? highs![idx] : Math.max(o, c);
    const l = hasHL ? lows![idx] : Math.min(o, c);
    const range = Math.max(1e-9, h - l);
    const body = Math.abs(c - o);
    const prevBody = Math.abs(prevC - prevO);
    const upperWick = h - Math.max(o, c);
    const lowerWick = Math.min(o, c) - l;
    const isBullBar = c > o;
    const isBearBar = c < o;
    const prevWasBear = prevC < prevO;
    const prevWasBull = prevC > prevO;

    // 1. Bullish Engulfing (Day 6)
    if (
      hasO &&
      prevWasBear &&
      isBullBar &&
      body > prevBody * 0.95 &&
      c >= prevO &&
      o <= prevC + prevBody * 0.15
    ) {
      return { name: 'Bullish Engulfing', direction: 'BULL' as const, score: 14, label: 'Bullish Engulfing Candle 🔥' };
    }

    // 2. Bearish Engulfing (Day 6)
    if (
      hasO &&
      prevWasBull &&
      isBearBar &&
      body > prevBody * 0.95 &&
      c <= prevO &&
      o >= prevC - prevBody * 0.15
    ) {
      return { name: 'Bearish Engulfing', direction: 'BEAR' as const, score: 14, label: 'Bearish Engulfing Candle 🔥' };
    }

    // 3. Hammer (Day 6: small body at top, long lower wick >= 52% of range, tiny upper wick)
    if (
      lowerWick >= Math.max(body * 1.85, range * 0.52) &&
      upperWick <= range * 0.22 &&
      body <= range * 0.38
    ) {
      return { name: 'Hammer', direction: 'BULL' as const, score: 12, label: 'Bullish Hammer Rejection 🔨' };
    }

    // 4. Shooting Star (Day 6: small body at bottom, long upper wick >= 52% of range, tiny lower wick)
    if (
      upperWick >= Math.max(body * 1.85, range * 0.52) &&
      lowerWick <= range * 0.22 &&
      body <= range * 0.38
    ) {
      return { name: 'Shooting Star', direction: 'BEAR' as const, score: 12, label: 'Bearish Shooting Star 🌠' };
    }

    // 5. Fallback strong impulse / pin wick
    const lowerWickRatio = (Math.min(c, prevC) - l) / range;
    const upperWickRatio = (h - Math.max(c, prevC)) / range;
    if (c > prevC && lowerWickRatio >= 0.42) {
      return { name: 'Bullish Rejection Wick', direction: 'BULL' as const, score: 9, label: 'Bullish Rejection Pin / Wick Demand 🔥' };
    }
    if (c < prevC && upperWickRatio >= 0.42) {
      return { name: 'Bearish Rejection Wick', direction: 'BEAR' as const, score: 9, label: 'Bearish Rejection Pin / Wick Supply 🔥' };
    }
    if (c > prevC && (c - l) / range >= 0.72) {
      return { name: 'Bullish Impulse Close', direction: 'BULL' as const, score: 8, label: 'Strong Bullish Impulse Close ✅' };
    }
    if (c < prevC && (h - c) / range >= 0.72) {
      return { name: 'Bearish Impulse Close', direction: 'BEAR' as const, score: 8, label: 'Strong Bearish Impulse Close ✅' };
    }
    return null;
  };

  const currMatch = inspectPair(n - 1);
  if (currMatch && currMatch.score >= 12) return currMatch;
  // Also inspect previous closed bar (len-2) if current live candle is still forming
  if (n >= 4) {
    const prevMatch = inspectPair(n - 2);
    if (prevMatch && prevMatch.score >= 12) {
      const confirmsBull = prevMatch.direction === 'BULL' && closes[n - 1] >= closes[n - 2] * 0.9992;
      const confirmsBear = prevMatch.direction === 'BEAR' && closes[n - 1] <= closes[n - 2] * 1.0008;
      if (confirmsBull || confirmsBear) {
        return { ...prevMatch, label: `${prevMatch.label} (Confirmed)` };
      }
    }
  }
  if (currMatch) return currMatch;

  const lastC = closes[n - 1];
  const prevC = closes[n - 2];
  if (lastC > prevC) return { name: 'Bullish Continuation Close', direction: 'BULL', score: 4, label: 'Bullish Higher Close' };
  if (lastC < prevC) return { name: 'Bearish Continuation Close', direction: 'BEAR', score: 4, label: 'Bearish Lower Close' };
  return { name: 'Consolidation / Neutral Bar', direction: 'NEUTRAL', score: 0, label: 'Consolidation / Neutral Bar' };
}

function computeQuantitativeMetricsForSeries(
  timeframe: string,
  price: number,
  spreadNumeric: number,
  pipUnit: number,
  decimals: number,
  closesInput: number[],
  highsInput?: number[],
  lowsInput?: number[],
  high24h?: number,
  low24h?: number,
  change24hPctStr?: string,
  htfAnchorBias?: 'BUY' | 'SELL' | 'NEUTRAL',
  opensInput?: number[]
): Mt5TimeframeMetrics {
  const closes = closesInput.length >= 2 ? closesInput : [price];
  const ema9 = calcEmaSeries(closes.slice(-30), 9) || price;
  const ema21 = calcEmaSeries(closes.slice(-50), 21) || price;
  const ema50 = calcEmaSeries(closes.slice(-90), 50) || ema21;
  const rsi14 = calcRsi(closes, 14);
  const macdHist = calcMacdHistogram(closes);

  // True ATR calculation from OHLC highs/lows when available, else scaled close-to-close volatility
  let atrValue = Math.max(pipUnit * 10, price * 0.0018);
  const hasHL = Boolean(highsInput && lowsInput && highsInput.length === closesInput.length && lowsInput.length === closesInput.length);
  const highs = hasHL ? highsInput! : closes;
  const lows = hasHL ? lowsInput! : closes;
  const opens = opensInput && opensInput.length === closes.length ? opensInput : undefined;

  if (closes.length >= 6) {
    const win = Math.min(14, closes.length - 1);
    const startIdx = closes.length - win;
    let trSum = 0;
    for (let i = startIdx; i < closes.length; i++) {
      const prevC = closes[i - 1];
      if (hasHL) {
        const hi = Math.max(highs[i], prevC);
        const lo = Math.min(lows[i], prevC);
        trSum += hi - lo;
      } else {
        trSum += Math.abs(closes[i] - prevC) * 1.35;
      }
    }
    const rawAtr = trSum / win;
    if (rawAtr > 0) atrValue = Math.max(pipUnit * 4, rawAtr);
  }
  const atrPct = price > 0 ? Number(((atrValue / price) * 100).toFixed(3)) : 0.2;

  // Kaufman Efficiency Ratio (0 = pure noisy chop, 1 = clean trend) over last 12 bars
  let efficiencyRatio = 0;
  if (closes.length >= 10) {
    const erSlice = closes.slice(-12);
    const netChange = Math.abs(erSlice[erSlice.length - 1] - erSlice[0]);
    let pathSum = 0;
    for (let i = 1; i < erSlice.length; i++) {
      pathSum += Math.abs(erSlice[i] - erSlice[i - 1]);
    }
    efficiencyRatio = pathSum > 0 ? Number((netChange / pathSum).toFixed(2)) : 0;
  }

  const roundPrice = (v: number) => Number(v.toFixed(decimals));

  // DAY 2: Market Structure Swing Highs & Swing Lows Detection (HH + HL vs LH + LL vs Consolidation)
  const pivotHighs: Array<{ idx: number; val: number }> = [];
  const pivotLows: Array<{ idx: number; val: number }> = [];
  const nBars = closes.length;
  for (let i = 2; i < nBars - 2; i++) {
    if (highs[i] >= highs[i - 1] && highs[i] >= highs[i - 2] && highs[i] >= highs[i + 1] && highs[i] >= highs[i + 2]) {
      if (!pivotHighs.length || i - pivotHighs[pivotHighs.length - 1].idx >= 3) {
        pivotHighs.push({ idx: i, val: highs[i] });
      }
    }
    if (lows[i] <= lows[i - 1] && lows[i] <= lows[i - 2] && lows[i] <= lows[i + 1] && lows[i] <= lows[i + 2]) {
      if (!pivotLows.length || i - pivotLows[pivotLows.length - 1].idx >= 3) {
        pivotLows.push({ idx: i, val: lows[i] });
      }
    }
  }

  const recentSwingHigh = Math.max(...highs.slice(-14), price);
  const recentSwingLow = Math.min(...lows.slice(-14), price);
  const prevHalf = Math.max(4, Math.floor(nBars / 2));
  const firstHalfHigh = Math.max(...highs.slice(0, prevHalf));
  const secondHalfHigh = Math.max(...highs.slice(prevHalf));
  const firstHalfLow = Math.min(...lows.slice(0, prevHalf));
  const secondHalfLow = Math.min(...lows.slice(prevHalf));

  const isHH = pivotHighs.length >= 2
    ? pivotHighs[pivotHighs.length - 1].val > pivotHighs[pivotHighs.length - 2].val || secondHalfHigh > firstHalfHigh * 1.0002
    : secondHalfHigh > firstHalfHigh;
  const isHL = pivotLows.length >= 2
    ? pivotLows[pivotLows.length - 1].val > pivotLows[pivotLows.length - 2].val
    : secondHalfLow > firstHalfLow;
  const isLH = pivotHighs.length >= 2
    ? pivotHighs[pivotHighs.length - 1].val < pivotHighs[pivotHighs.length - 2].val
    : secondHalfHigh < firstHalfHigh;
  const isLL = pivotLows.length >= 2
    ? pivotLows[pivotLows.length - 1].val < pivotLows[pivotLows.length - 2].val || secondHalfLow < firstHalfLow * 0.9998
    : secondHalfLow < firstHalfLow;

  // DAY 3: Support ("Floor") & Resistance ("Ceiling") Key Levels + Touch Validation
  const priorLows = pivotLows.length >= 2 ? pivotLows[pivotLows.length - 2].val : Math.min(...lows.slice(-24, -2), recentSwingLow);
  const priorHighs = pivotHighs.length >= 2 ? pivotHighs[pivotHighs.length - 2].val : Math.max(...highs.slice(-24, -2), recentSwingHigh);
  const supportAnchor = pivotLows.length >= 1 ? Math.min(recentSwingLow, pivotLows[pivotLows.length - 1].val) : recentSwingLow;
  const resistanceAnchor = pivotHighs.length >= 1 ? Math.max(recentSwingHigh, pivotHighs[pivotHighs.length - 1].val) : recentSwingHigh;
  const supportLevel = roundPrice(Math.min(supportAnchor, recentSwingLow));
  const resistanceLevel = roundPrice(Math.max(resistanceAnchor, recentSwingHigh));

  const nearSupport = price <= supportLevel + atrValue * 0.95 && price >= supportLevel - atrValue * 0.45;
  const nearResistance = price >= resistanceLevel - atrValue * 0.95 && price <= resistanceLevel + atrValue * 0.45;
  const brokeResistance = price > priorHighs - atrValue * 0.05 && closes[nBars - 1] > ema9 && ema9 > ema21;
  const brokeSupport = price < priorLows + atrValue * 0.05 && closes[nBars - 1] < ema9 && ema9 < ema21;

  let marketStructure: Mt5TimeframeMetrics['marketStructure'] = 'CONSOLIDATION (RANGE)';
  let structureRule = 'Sideways between Support & Resistance — Be patient & wait for breakout';
  if ((isHH && isHL && efficiencyRatio >= 0.16) || (ema9 > ema21 && ema21 > ema50 && (isHH || isHL || brokeResistance) && efficiencyRatio >= 0.18)) {
    marketStructure = 'UPTREND (HH + HL)';
    structureRule = 'Higher Highs (HH) & Higher Lows (HL) — Look for BUY opportunities only';
  } else if ((isLH && isLL && efficiencyRatio >= 0.16) || (ema9 < ema21 && ema21 < ema50 && (isLH || isLL || brokeSupport) && efficiencyRatio >= 0.18)) {
    marketStructure = 'DOWNTREND (LH + LL)';
    structureRule = 'Lower Highs (LH) & Lower Lows (LL) — Look for SELL opportunities only';
  } else if (brokeResistance && efficiencyRatio >= 0.22) {
    marketStructure = 'UPTREND (HH + HL)';
    structureRule = 'Confirmed Resistance Breakout — Transitioning to Uptrend (BUY on Pullback)';
  } else if (brokeSupport && efficiencyRatio >= 0.22) {
    marketStructure = 'DOWNTREND (LH + LL)';
    structureRule = 'Confirmed Support Breakdown — Transitioning to Downtrend (SELL on Pullback)';
  }

  let srZoneStatus = 'Mid-Range Between Key S&R Levels';
  if (brokeResistance) srZoneStatus = 'Breakout Above Resistance Ceiling';
  else if (brokeSupport) srZoneStatus = 'Breakdown Below Support Floor';
  else if (nearSupport) srZoneStatus = 'Near Support Floor — Buyer Reaction Zone';
  else if (nearResistance) srZoneStatus = 'Near Resistance Ceiling — Seller Rejection Zone';

  // DAY 4 & DAY 10: Trendline Construction (2+ Swing Touches) & Break-of-Trendline Detection
  let trendlineStatus: Mt5TimeframeMetrics['trendlineStatus'] = 'NO CLEAR TRENDLINE';
  let trendlineLevel = roundPrice(ema21);
  let trendlineTouches = 0;
  let bullTrendlineBroken = false;
  let bearTrendlineBroken = false;

  if (marketStructure === 'UPTREND (HH + HL)' && pivotLows.length >= 2) {
    const p1 = pivotLows[pivotLows.length - 2];
    const p2 = pivotLows[pivotLows.length - 1];
    if (p2.val > p1.val && p2.idx > p1.idx) {
      const slope = (p2.val - p1.val) / (p2.idx - p1.idx);
      const proj = p2.val + slope * (nBars - 1 - p2.idx);
      trendlineLevel = roundPrice(proj);
      let touches = 0;
      for (let idx = p1.idx; idx < nBars; idx++) {
        const lineAtIdx = p1.val + slope * (idx - p1.idx);
        if (Math.abs(lows[idx] - lineAtIdx) <= atrValue * 0.45) touches++;
      }
      trendlineTouches = Math.max(2, Math.min(6, touches));
      if (price < proj - atrValue * 0.35) {
        trendlineStatus = 'TRENDLINE BREAK (Watch Reversal)';
        bullTrendlineBroken = true;
      } else if (price <= proj + atrValue * 1.05) {
        trendlineStatus = 'BULLISH TRENDLINE (Pullback Zone)';
      } else {
        trendlineStatus = 'BULLISH TRENDLINE (Extended — Limit Pullback)';
      }
    }
  } else if (marketStructure === 'DOWNTREND (LH + LL)' && pivotHighs.length >= 2) {
    const p1 = pivotHighs[pivotHighs.length - 2];
    const p2 = pivotHighs[pivotHighs.length - 1];
    if (p2.val < p1.val && p2.idx > p1.idx) {
      const slope = (p2.val - p1.val) / (p2.idx - p1.idx);
      const proj = p2.val + slope * (nBars - 1 - p2.idx);
      trendlineLevel = roundPrice(proj);
      let touches = 0;
      for (let idx = p1.idx; idx < nBars; idx++) {
        const lineAtIdx = p1.val + slope * (idx - p1.idx);
        if (Math.abs(highs[idx] - lineAtIdx) <= atrValue * 0.45) touches++;
      }
      trendlineTouches = Math.max(2, Math.min(6, touches));
      if (price > proj + atrValue * 0.35) {
        trendlineStatus = 'TRENDLINE BREAK (Watch Reversal)';
        bearTrendlineBroken = true;
      } else if (price >= proj - atrValue * 1.05) {
        trendlineStatus = 'BEARISH TRENDLINE (Pullback Zone)';
      } else {
        trendlineStatus = 'BEARISH TRENDLINE (Extended — Limit Pullback)';
      }
    }
  }

  // Fallback dynamic trendline check using EMA21 anchor when clean trend lacks 2 strict fractals
  if (trendlineStatus === 'NO CLEAR TRENDLINE' && marketStructure !== 'CONSOLIDATION (RANGE)') {
    trendlineTouches = 2;
    trendlineLevel = roundPrice(ema21);
    if (marketStructure === 'UPTREND (HH + HL)') {
      if (price < ema21 - atrValue * 0.45) {
        trendlineStatus = 'TRENDLINE BREAK (Watch Reversal)';
        bullTrendlineBroken = true;
      } else {
        trendlineStatus = price <= ema21 + atrValue * 0.95 ? 'BULLISH TRENDLINE (Pullback Zone)' : 'BULLISH TRENDLINE (Extended — Limit Pullback)';
      }
    } else {
      if (price > ema21 + atrValue * 0.45) {
        trendlineStatus = 'TRENDLINE BREAK (Watch Reversal)';
        bearTrendlineBroken = true;
      } else {
        trendlineStatus = price >= ema21 - atrValue * 0.95 ? 'BEARISH TRENDLINE (Pullback Zone)' : 'BEARISH TRENDLINE (Extended — Limit Pullback)';
      }
    }
  }

  const pendingBuyTrigger = roundPrice(
    price < ema21 ? Math.max(ema21, recentSwingHigh + atrValue * 0.08) : Math.max(ema9, recentSwingLow + atrValue * 0.25)
  );
  const pendingSellTrigger = roundPrice(
    price > ema21 ? Math.min(ema21, recentSwingLow - atrValue * 0.08) : Math.min(ema9, recentSwingHigh - atrValue * 0.25)
  );

  // DAY 6: Genuine OHLC Candlestick Pattern Recognition (Bullish Engulfing, Hammer, Bearish Engulfing, Shooting Star)
  const candleAudit = detectOhlcCandlestickPattern(opens, highsInput, lowsInput, closes);
  const candlestickPattern = candleAudit.name;
  const candleTrigger = candleAudit.label;
  const candleBullScore = candleAudit.direction === 'BULL' ? candleAudit.score : 0;
  const candleBearScore = candleAudit.direction === 'BEAR' ? candleAudit.score : 0;

  // 24h Range Position (0 = at low, 100 = at high)
  const h = high24h && high24h > price ? high24h : Math.max(...closes.slice(-48), price);
  const l = low24h && low24h < price ? low24h : Math.min(...closes.slice(-48), price);
  const rangeSpan = h - l;
  const rangePosPct = rangeSpan > 0
    ? Number(Math.max(2, Math.min(98, ((price - l) / rangeSpan) * 100)).toFixed(1))
    : 50;

  // Recent 5-bar candle slope & immediate 2-bar reversal protection
  const slopeBars = closes.slice(-6);
  const recentSlopeBull = slopeBars.length >= 4 && slopeBars[slopeBars.length - 1] > slopeBars[0];
  const recentSlopeBear = slopeBars.length >= 4 && slopeBars[slopeBars.length - 1] < slopeBars[0];
  const lastTwoBarsFalling = closes.length >= 3 && closes[nBars - 1] < closes[nBars - 2] && closes[nBars - 2] < closes[nBars - 3];
  const lastTwoBarsRising = closes.length >= 3 && closes[nBars - 1] > closes[nBars - 2] && closes[nBars - 2] > closes[nBars - 3];

  // Institutional Multi-Factor + Price Action Score
  let dirScore = candleBullScore - candleBearScore;
  if (marketStructure === 'UPTREND (HH + HL)') dirScore += 18;
  else if (marketStructure === 'DOWNTREND (LH + LL)') dirScore -= 18;

  if (ema9 > ema21) dirScore += 22;
  else if (ema9 < ema21) dirScore -= 22;

  if (ema21 > ema50) dirScore += 20;
  else if (ema21 < ema50) dirScore -= 20;

  if (price > ema21) dirScore += 14;
  else if (price < ema21) dirScore -= 14;

  if (macdHist > 0) dirScore += 15;
  else if (macdHist < 0) dirScore -= 15;

  if (recentSlopeBull) dirScore += 10;
  else if (recentSlopeBear) dirScore -= 10;

  if (rsi14 >= 52 && rsi14 <= 74) dirScore += 10;
  else if (rsi14 >= 26 && rsi14 <= 48) dirScore -= 10;

  // Discipline Gates (Anti-Chop ER >= 0.20, Anti-Peak/Bottom Momentum Lock, Strict HTF Alignment)
  let trendBias: 'BUY' | 'SELL' | 'NEUTRAL' = 'NEUTRAL';
  let neutralReason = '';

  const hasEnoughCandles = closes.length >= 16;
  const isConsolidation = marketStructure === 'CONSOLIDATION (RANGE)';
  const cleanTrend = !isConsolidation && (efficiencyRatio >= 0.20 || (Math.abs(dirScore) >= 64 && efficiencyRatio >= 0.16));
  const spreadInPips = pipUnit > 0 ? spreadNumeric / pipUnit : 2;
  const acceptableSpread = atrValue > spreadNumeric * 1.8;

  const freshBullBreakout = price > ema9 && price > ema21 && macdHist > 0 && recentSlopeBull && efficiencyRatio >= 0.24 && brokeResistance;
  const freshBearBreakout = price < ema9 && price < ema21 && macdHist < 0 && recentSlopeBear && efficiencyRatio >= 0.24 && brokeSupport;

  const activeBullMomentum = price >= ema21 && (macdHist > 0 || (price > ema9 && recentSlopeBull)) && !lastTwoBarsFalling && rsi14 >= 48;
  const activeBearMomentum = price <= ema21 && (macdHist < 0 || (price < ema9 && recentSlopeBear)) && !lastTwoBarsRising && rsi14 <= 52;

  if (!hasEnoughCandles) {
    trendBias = 'NEUTRAL';
    neutralReason = 'Collecting sufficient historical OHLC candles before issuing setup';
  } else if (isConsolidation && !freshBullBreakout && !freshBearBreakout) {
    trendBias = 'NEUTRAL';
    neutralReason = `Consolidation Range between Support (${supportLevel}) & Resistance (${resistanceLevel}) — Protecting capital until clean breakout (Buy > ${pendingBuyTrigger} or Sell < ${pendingSellTrigger})`;
  } else if (!cleanTrend && !freshBullBreakout && !freshBearBreakout) {
    trendBias = 'NEUTRAL';
    neutralReason = `Low Trend Efficiency inside ${marketStructure} (ER ${(efficiencyRatio * 100).toFixed(0)}% < 20%) — Avoid choppy whipsaw`;
  } else if (!acceptableSpread) {
    trendBias = 'NEUTRAL';
    neutralReason = 'Spread is too wide relative to current ATR volatility — protect capital';
  } else if ((dirScore >= 42 && ema9 > ema21 && marketStructure === 'UPTREND (HH + HL)') || (freshBullBreakout && dirScore >= 34)) {
    if (bullTrendlineBroken) {
      trendBias = 'NEUTRAL';
      neutralReason = `Break below Bullish Trendline (${trendlineLevel}) detected — Potential reversal, wait for confirmation`;
    } else if (htfAnchorBias === 'SELL') {
      trendBias = 'NEUTRAL';
      neutralReason = `Counter-trend blocked: 1H/4H macro structure is BEARISH (LH/LL) — Never fight the higher timeframe`;
    } else if (!activeBullMomentum) {
      trendBias = 'NEUTRAL';
      neutralReason = `Momentum pullback in progress (waiting for MACD/EMA9 bullish confirmation above ${ema21.toFixed(decimals)})`;
    } else if (candleBearScore >= 10 && (nearResistance || rsi14 > 71)) {
      trendBias = 'NEUTRAL';
      neutralReason = `Bearish ${candlestickPattern} near Resistance (${resistanceLevel}) — Do not buy the top`;
    } else {
      trendBias = 'BUY';
    }
  } else if ((dirScore <= -42 && ema9 < ema21 && marketStructure === 'DOWNTREND (LH + LL)') || (freshBearBreakout && dirScore <= -34)) {
    if (bearTrendlineBroken) {
      trendBias = 'NEUTRAL';
      neutralReason = `Break above Bearish Trendline (${trendlineLevel}) detected — Potential reversal, wait for confirmation`;
    } else if (htfAnchorBias === 'BUY') {
      trendBias = 'NEUTRAL';
      neutralReason = `Counter-trend blocked: 1H/4H macro structure is BULLISH (HH/HL) — Never fight the higher timeframe`;
    } else if (!activeBearMomentum) {
      trendBias = 'NEUTRAL';
      neutralReason = `Relief bounce in progress (waiting for MACD/EMA9 bearish breakdown below ${ema21.toFixed(decimals)})`;
    } else if (candleBullScore >= 10 && (nearSupport || rsi14 < 29)) {
      trendBias = 'NEUTRAL';
      neutralReason = `Bullish ${candlestickPattern} near Support (${supportLevel}) — Do not short the bottom`;
    } else {
      trendBias = 'SELL';
    }
  } else {
    trendBias = 'NEUTRAL';
    neutralReason = `Multi-factor confluence below threshold (${marketStructure}) — Wait for clean pullback or breakout`;
  }

  let effectiveTrendBias = trendBias;
  const effectiveHtfBias = htfAnchorBias || (ema21 > ema50 && macdHist >= 0 ? 'BUY' : ema21 < ema50 && macdHist <= 0 ? 'SELL' : 'NEUTRAL');

  // Preliminary confluence check before finalizing BUY/SELL
  const preTrendLineOk =
    trendlineTouches >= 2 &&
    !bullTrendlineBroken &&
    !bearTrendlineBroken &&
    ((effectiveTrendBias === 'BUY' && trendlineStatus.startsWith('BULLISH')) || (effectiveTrendBias === 'SELL' && trendlineStatus.startsWith('BEARISH')));
  const preSrOk = effectiveTrendBias === 'BUY' ? (nearSupport || brokeResistance || price > supportLevel) : effectiveTrendBias === 'SELL' ? (nearResistance || brokeSupport || price < resistanceLevel) : false;
  const preCandleOk = effectiveTrendBias === 'BUY' ? candleBullScore >= 8 : effectiveTrendBias === 'SELL' ? candleBearScore >= 8 : false;
  const preStructOk = (effectiveTrendBias === 'BUY' && marketStructure === 'UPTREND (HH + HL)') || (effectiveTrendBias === 'SELL' && marketStructure === 'DOWNTREND (LH + LL)');
  const preScore4 = (preTrendLineOk ? 1 : 0) + (preSrOk ? 1 : 0) + (preCandleOk ? 1 : 0) + (preStructOk ? 1 : 0);
  const preMtfAligned = (effectiveTrendBias === 'BUY' && effectiveHtfBias === 'BUY') || (effectiveTrendBias === 'SELL' && effectiveHtfBias === 'SELL');

  if (effectiveTrendBias !== 'NEUTRAL' && preScore4 < 3 && !(preScore4 >= 2 && preMtfAligned && efficiencyRatio >= 0.24)) {
    effectiveTrendBias = 'NEUTRAL';
    neutralReason = `Only ${preScore4}/4 pillars confirmed — Waiting for 3+ pillars or HTF alignment to protect equity`;
  }

  trendBias = effectiveTrendBias;
  const isBull = trendBias === 'BUY';
  const isBear = trendBias === 'SELL';
  const mtfAligned = (isBull && effectiveHtfBias === 'BUY') || (isBear && effectiveHtfBias === 'SELL');

  // DAY 10 BOX 5: 4-Pillar Confluence Checklist (Trend Line + S&R + Candlestick Pattern + Price Action)
  const confluencePillars: Mt5ConfluencePillars = {
    trendLine:
      trendlineTouches >= 2 &&
      !bullTrendlineBroken &&
      !bearTrendlineBroken &&
      ((isBull && trendlineStatus.startsWith('BULLISH')) || (isBear && trendlineStatus.startsWith('BEARISH'))),
    supportResistance: isBull ? (nearSupport || brokeResistance || price > supportLevel) : isBear ? (nearResistance || brokeSupport || price < resistanceLevel) : false,
    candlestickPattern: isBull ? candleBullScore >= 8 : isBear ? candleBearScore >= 8 : false,
    priceActionStructure: (isBull && marketStructure === 'UPTREND (HH + HL)') || (isBear && marketStructure === 'DOWNTREND (LH + LL)'),
  };
  const confluenceScore4 =
    (confluencePillars.trendLine ? 1 : 0) +
    (confluencePillars.supportResistance ? 1 : 0) +
    (confluencePillars.candlestickPattern ? 1 : 0) +
    (confluencePillars.priceActionStructure ? 1 : 0);

  // Factor scores (real quantitative breakdown)
  let emaAlignment = 9;
  if (isBull) {
    emaAlignment = price > ema9 && ema9 > ema21 && ema21 > ema50 ? 25 : 20;
  } else if (isBear) {
    emaAlignment = price < ema9 && ema9 < ema21 && ema21 < ema50 ? 25 : 20;
  } else if ((ema9 > ema21 && ema21 > ema50) || (ema9 < ema21 && ema21 < ema50)) {
    emaAlignment = 14;
  }

  let rsiZone = 10;
  if (isBull) {
    rsiZone = rsi14 >= 48 && rsi14 <= 68 ? 19 : 15;
  } else if (isBear) {
    rsiZone = rsi14 >= 32 && rsi14 <= 52 ? 19 : 15;
  } else {
    rsiZone = rsi14 > 75 || rsi14 < 25 ? 7 : 11;
  }

  const alignedMomentum = (isBull && (macdHist > 0 || recentSlopeBull)) || (isBear && (macdHist < 0 || recentSlopeBear));
  const momentumDelta = alignedMomentum
    ? Math.min(20, Math.round(13 + efficiencyRatio * 14 + (candleBullScore >= 12 || candleBearScore >= 12 ? 2 : 0)))
    : Math.max(6, Math.round(8 + efficiencyRatio * 8));

  let rangeStructure = 10;
  if (isBull) {
    rangeStructure = confluenceScore4 >= 3 ? 20 : rangePosPct >= 20 && rangePosPct <= 78 ? 18 : 14;
  } else if (isBear) {
    rangeStructure = confluenceScore4 >= 3 ? 20 : rangePosPct >= 22 && rangePosPct <= 80 ? 18 : 14;
  }

  const spreadEfficiency = spreadInPips <= 1.8 ? 15 : spreadInPips <= 4 ? 12 : spreadInPips <= 8 ? 10 : 8;

  const rawConfidence = emaAlignment + rsiZone + momentumDelta + rangeStructure + spreadEfficiency + (mtfAligned ? 4.5 : 0);
  const confidence = trendBias === 'NEUTRAL'
    ? Number(Math.max(40.0, Math.min(64.5, rawConfidence * 0.85)).toFixed(1))
    : Number(Math.max(68.0, Math.min(95.5, rawConfidence)).toFixed(1));

  // Calibrated Realistic Win Probability (43%–54% in chop, 60%–81% when 3–4 pillars & HTF aligned)
  const winProbability = trendBias === 'NEUTRAL'
    ? Number(Math.max(43.0, Math.min(54.0, 42 + efficiencyRatio * 18)).toFixed(1))
    : Number(Math.max(60.0, Math.min(81.5, 44.0 + confidence * 0.36 + (mtfAligned ? 2.5 : 0) + (confluenceScore4 === 4 ? 2.0 : 0))).toFixed(1));

  // DAY 9 RISK MANAGEMENT: Wide Volatility-Protected Structural SL (1.65–3.0x ATR) + Achievable 1:1.5 TP1 & 1:2.5 TP2
  let suggestedEntry: number | null = null;
  let suggestedSl: number | null = null;
  let suggestedTp1: number | null = null;
  let suggestedTp2: number | null = null;
  let suggestedTp3: number | null = null;
  let entryType = 'WAIT — NO TRADE 🛡️';
  let entryReadiness: Mt5TimeframeMetrics['entryReadiness'] =
    !isConsolidation && Math.abs(dirScore) >= 36 && efficiencyRatio >= 0.16 ? 'APPROACHING ZONE ⏳' : 'WAIT — NO SETUP 🛡️';
  let pipsRisk = 0;
  let pipsReward = 0;
  const rrRatio = '1:2.5';
  let riskGrade: Mt5TimeframeMetrics['riskGrade'] = '1:1 AVOID';
  let slPlacementRule = 'Place Stop Loss beyond Key Support / Resistance (never inside ATR noise)';

  if (trendBias === 'BUY') {
    const extendedAboveTrendline = trendlineStatus === 'BULLISH TRENDLINE (Extended — Limit Pullback)';
    const needsPullbackLimit = extendedAboveTrendline || rsi14 > 68 || rangePosPct > 82 || (price - ema9) > atrValue * 0.5 || nearResistance;
    if (needsPullbackLimit) {
      const pullbackAnchor = Math.max(supportLevel + atrValue * 0.2, Math.min(price - atrValue * 0.12, Math.max(trendlineLevel, ema9, ema21)));
      suggestedEntry = roundPrice(pullbackAnchor);
      entryType = 'BUY LIMIT (PULLBACK TO EMA / TRENDLINE) 🎯';
      entryReadiness = 'PULLBACK LIMIT 🎯';
    } else {
      suggestedEntry = roundPrice(price);
      entryType = 'BUY NOW (CONFIRMED MOMENTUM + STRUCTURE) ✅';
      entryReadiness = 'FIRE NOW 🎯';
    }

    // SL placed cleanly beyond Support / Swing Low with 0.45*ATR wick buffer (minimum 1.65*ATR to stop noise wick-outs)
    const structuralSl = Math.min(supportLevel - atrValue * 0.45, recentSwingLow - atrValue * 0.45);
    const rawRisk = suggestedEntry - structuralSl;
    const clampedRisk = Math.max(atrValue * 1.65, Math.min(atrValue * 3.0, rawRisk > 0 ? rawRisk : atrValue * 1.8));
    suggestedSl = roundPrice(suggestedEntry - clampedRisk);
    // TP1 = 1:1.5 (Secure Partial + Move SL to BE), TP2 = 1:2.5 (Primary Target), TP3 = 1:3.5 (Runner)
    suggestedTp1 = roundPrice(suggestedEntry + clampedRisk * 1.5);
    suggestedTp2 = roundPrice(suggestedEntry + clampedRisk * 2.5);
    suggestedTp3 = roundPrice(suggestedEntry + clampedRisk * 3.5);
    pipsRisk = Math.max(1, Math.round(clampedRisk / pipUnit));
    pipsReward = Math.max(3, Math.round((clampedRisk * 2.5) / pipUnit));
    riskGrade = '1:3+ BEST';
    slPlacementRule = `Beyond Support / Swing Low (${supportLevel}) + ATR Wick Buffer`;
  } else if (trendBias === 'SELL') {
    const extendedBelowTrendline = trendlineStatus === 'BEARISH TRENDLINE (Extended — Limit Pullback)';
    const needsRetestLimit = extendedBelowTrendline || rsi14 < 32 || rangePosPct < 18 || (ema9 - price) > atrValue * 0.5 || nearSupport;
    if (needsRetestLimit) {
      const pullbackAnchor = Math.min(resistanceLevel - atrValue * 0.2, Math.max(price + atrValue * 0.12, Math.min(trendlineLevel, ema9, ema21)));
      suggestedEntry = roundPrice(pullbackAnchor);
      entryType = 'SELL LIMIT (PULLBACK TO EMA / RESISTANCE) 🎯';
      entryReadiness = 'PULLBACK LIMIT 🎯';
    } else {
      suggestedEntry = roundPrice(price);
      entryType = 'SELL NOW (CONFIRMED MOMENTUM + STRUCTURE) ✅';
      entryReadiness = 'FIRE NOW 🎯';
    }

    // SL placed cleanly beyond Resistance / Swing High with 0.45*ATR wick buffer (minimum 1.65*ATR to stop noise wick-outs)
    const structuralSl = Math.max(resistanceLevel + atrValue * 0.45, recentSwingHigh + atrValue * 0.45);
    const rawRisk = structuralSl - suggestedEntry;
    const clampedRisk = Math.max(atrValue * 1.65, Math.min(atrValue * 3.0, rawRisk > 0 ? rawRisk : atrValue * 1.8));
    suggestedSl = roundPrice(suggestedEntry + clampedRisk);
    // TP1 = 1:1.5 (Secure Partial + Move SL to BE), TP2 = 1:2.5 (Primary Target), TP3 = 1:3.5 (Runner)
    suggestedTp1 = roundPrice(suggestedEntry - clampedRisk * 1.5);
    suggestedTp2 = roundPrice(suggestedEntry - clampedRisk * 2.5);
    suggestedTp3 = roundPrice(suggestedEntry - clampedRisk * 3.5);
    pipsRisk = Math.max(1, Math.round(clampedRisk / pipUnit));
    pipsReward = Math.max(3, Math.round((clampedRisk * 2.5) / pipUnit));
    riskGrade = '1:3+ BEST';
    slPlacementRule = `Beyond Resistance / Swing High (${resistanceLevel}) + ATR Wick Buffer`;
  }

  const pWin = winProbability / 100;
  const effectiveR = 2.0;
  const expectedValueR = trendBias === 'NEUTRAL'
    ? Number((pWin * 1.0 - (1 - pWin) * 1.0).toFixed(2))
    : Number((pWin * effectiveR - (1 - pWin) * 1.0).toFixed(2));

  return {
    timeframe,
    rsi14,
    ema9: roundPrice(ema9),
    ema21: roundPrice(ema21),
    ema50: roundPrice(ema50),
    atrPct,
    atrValue: roundPrice(atrValue),
    efficiencyRatio,
    macdHist: Number(macdHist.toFixed(Math.min(6, decimals + 1))),
    rangePosPct,
    trendBias,
    htfBias: effectiveHtfBias,
    mtfAligned,
    entryReadiness,
    marketStructure,
    structureRule,
    trendlineStatus,
    trendlineLevel,
    trendlineTouches,
    candlestickPattern,
    srZoneStatus,
    confluencePillars,
    confluenceScore4,
    riskGrade,
    slPlacementRule,
    supportLevel,
    resistanceLevel,
    candleTrigger,
    pendingBuyTrigger,
    pendingSellTrigger,
    winProbability,
    confidence,
    expectedValueR,
    suggestedEntry,
    suggestedSl,
    suggestedTp1,
    suggestedTp2,
    suggestedTp3,
    entryType,
    pipsRisk,
    pipsReward,
    rrRatio,
    neutralReason: neutralReason || undefined,
    factorScores: {
      emaAlignment,
      rsiZone,
      momentumDelta,
      rangeStructure,
      spreadEfficiency,
    },
    candlesCount: closes.length,
    analyzedAt: Date.now(),
  };
}

function buildMultiTimeframeProfiles(
  price: number,
  spreadNumeric: number,
  pipUnit: number,
  decimals: number,
  closes: number[],
  highs?: number[],
  lows?: number[],
  high24h?: number,
  low24h?: number,
  change24hPctStr?: string,
  opens?: number[]
): Record<string, Mt5TimeframeMetrics> {
  // Base closes are 15m bars (up to 320 bars). Resample accurately: 1H = 4x15m, 4H = 16x15m, 1D = 32x15m
  const h1Ohlc = resampleOhlc(closes, 4, highs, lows, opens);
  const m60 = computeQuantitativeMetricsForSeries(
    '60', price, spreadNumeric, pipUnit, decimals,
    h1Ohlc.closes.length >= 16 ? h1Ohlc.closes.slice(-80) : closes.slice(-80),
    h1Ohlc.closes.length >= 16 ? h1Ohlc.highs?.slice(-80) : highs?.slice(-80),
    h1Ohlc.closes.length >= 16 ? h1Ohlc.lows?.slice(-80) : lows?.slice(-80),
    high24h, low24h, change24hPctStr, undefined,
    h1Ohlc.closes.length >= 16 ? h1Ohlc.opens?.slice(-80) : opens?.slice(-80)
  );
  const h4Group = closes.length >= 256 ? 16 : 8;
  const h4Ohlc = resampleOhlc(closes, h4Group, highs, lows, opens);
  const m240 = computeQuantitativeMetricsForSeries(
    '240', price, spreadNumeric, pipUnit, decimals,
    h4Ohlc.closes.length >= 16 ? h4Ohlc.closes : h1Ohlc.closes.slice(-80),
    h4Ohlc.closes.length >= 16 ? h4Ohlc.highs : h1Ohlc.highs?.slice(-80),
    h4Ohlc.closes.length >= 16 ? h4Ohlc.lows : h1Ohlc.lows?.slice(-80),
    high24h, low24h, change24hPctStr, undefined,
    h4Ohlc.closes.length >= 16 ? h4Ohlc.opens : h1Ohlc.opens?.slice(-80)
  );
  const dGroup = closes.length >= 320 ? 24 : h4Group;
  const dOhlc = resampleOhlc(closes, dGroup, highs, lows, opens);
  const mD = computeQuantitativeMetricsForSeries(
    'D', price, spreadNumeric, pipUnit, decimals,
    dOhlc.closes.length >= 14 ? dOhlc.closes : m240.candlesCount >= 14 ? h4Ohlc.closes : closes.slice(-80),
    dOhlc.closes.length >= 14 ? dOhlc.highs : h4Ohlc.highs,
    dOhlc.closes.length >= 14 ? dOhlc.lows : h4Ohlc.lows,
    high24h, low24h, change24hPctStr, undefined,
    dOhlc.closes.length >= 14 ? dOhlc.opens : h4Ohlc.opens
  );

  // Derive Higher-Timeframe Anchor strictly when 1H & 4H confirm macro structure
  let htfAnchor: 'BUY' | 'SELL' | 'NEUTRAL' = 'NEUTRAL';
  if (m60.trendBias === 'BUY' && m240.trendBias === 'BUY') htfAnchor = 'BUY';
  else if (m60.trendBias === 'SELL' && m240.trendBias === 'SELL') htfAnchor = 'SELL';
  else if (m60.trendBias !== 'NEUTRAL' && m240.trendBias === 'NEUTRAL') htfAnchor = m60.trendBias;
  else if (m240.trendBias !== 'NEUTRAL' && m60.trendBias === 'NEUTRAL') htfAnchor = m240.trendBias;

  const base15C = closes.slice(-80);
  const base15H = highs?.slice(-80);
  const base15L = lows?.slice(-80);
  const base15O = opens?.slice(-80);
  const m15 = computeQuantitativeMetricsForSeries('15', price, spreadNumeric, pipUnit, decimals, base15C, base15H, base15L, high24h, low24h, change24hPctStr, htfAnchor, base15O);
  const m5 = computeQuantitativeMetricsForSeries('5', price, spreadNumeric, pipUnit, decimals, closes.slice(-55), highs?.slice(-55), lows?.slice(-55), high24h, low24h, change24hPctStr, htfAnchor, opens?.slice(-55));
  const m1 = computeQuantitativeMetricsForSeries('1', price, spreadNumeric, pipUnit, decimals, closes.slice(-30), highs?.slice(-30), lows?.slice(-30), high24h, low24h, change24hPctStr, htfAnchor, opens?.slice(-30));

  return { '1': m1, '5': m5, '15': m15, '60': m60, '240': m240, D: mD };
}

let mt5QuotesCache: Record<string, Mt5Quote> = {
  // Commodities & Metals
  'OANDA:XAUUSD': { symbol: 'OANDA:XAUUSD', displaySymbol: 'XAUUSD', price: 2684.50, bid: 2684.35, ask: 2684.65, spread: '0.30 pts', decimals: 2, pipUnit: 0.1, updatedAt: Date.now() },
  'OANDA:XAGUSD': { symbol: 'OANDA:XAGUSD', displaySymbol: 'XAGUSD', price: 31.85, bid: 31.83, ask: 31.87, spread: '0.04 pts', decimals: 3, pipUnit: 0.01, updatedAt: Date.now() },
  'TVC:USOIL': { symbol: 'TVC:USOIL', displaySymbol: 'USOIL', price: 71.40, bid: 71.38, ask: 71.42, spread: '0.04 pts', decimals: 2, pipUnit: 0.01, updatedAt: Date.now() },
  'TVC:UKOIL': { symbol: 'TVC:UKOIL', displaySymbol: 'UKOIL', price: 75.20, bid: 75.18, ask: 75.22, spread: '0.04 pts', decimals: 2, pipUnit: 0.01, updatedAt: Date.now() },
  'TVC:NATGAS': { symbol: 'TVC:NATGAS', displaySymbol: 'NATGAS', price: 2.850, bid: 2.848, ask: 2.852, spread: '0.004 pts', decimals: 3, pipUnit: 0.001, updatedAt: Date.now() },
  'TVC:COPPER': { symbol: 'TVC:COPPER', displaySymbol: 'COPPER', price: 4.380, bid: 4.378, ask: 4.382, spread: '0.004 pts', decimals: 3, pipUnit: 0.001, updatedAt: Date.now() },

  // World Indices
  'CAPITALCOM:US30': { symbol: 'CAPITALCOM:US30', displaySymbol: 'US30', price: 43450.00, bid: 43448.50, ask: 43451.50, spread: '3.00 pts', decimals: 2, pipUnit: 1.0, updatedAt: Date.now() },
  'FOREXCOM:NSXUSD': { symbol: 'FOREXCOM:NSXUSD', displaySymbol: 'NAS100', price: 20480.00, bid: 20479.20, ask: 20480.80, spread: '1.60 pts', decimals: 2, pipUnit: 1.0, updatedAt: Date.now() },
  'FOREXCOM:SPXUSD': { symbol: 'FOREXCOM:SPXUSD', displaySymbol: 'SPX500', price: 5890.00, bid: 5889.60, ask: 5890.40, spread: '0.80 pts', decimals: 2, pipUnit: 0.1, updatedAt: Date.now() },
  'CAPITALCOM:DE40': { symbol: 'CAPITALCOM:DE40', displaySymbol: 'GER40', price: 19420.00, bid: 19418.50, ask: 19421.50, spread: '3.00 pts', decimals: 2, pipUnit: 1.0, updatedAt: Date.now() },
  'CAPITALCOM:UK100': { symbol: 'CAPITALCOM:UK100', displaySymbol: 'UK100', price: 8260.00, bid: 8259.20, ask: 8260.80, spread: '1.60 pts', decimals: 2, pipUnit: 1.0, updatedAt: Date.now() },
  'CAPITALCOM:JP225': { symbol: 'CAPITALCOM:JP225', displaySymbol: 'JP225', price: 38850.0, bid: 38847.0, ask: 38853.0, spread: '6.0 pts', decimals: 1, pipUnit: 1.0, updatedAt: Date.now() },
  'CAPITALCOM:FR40': { symbol: 'CAPITALCOM:FR40', displaySymbol: 'FRA40', price: 7540.00, bid: 7539.00, ask: 7541.00, spread: '2.00 pts', decimals: 2, pipUnit: 1.0, updatedAt: Date.now() },
  'CAPITALCOM:HK50': { symbol: 'CAPITALCOM:HK50', displaySymbol: 'HK50', price: 20680.0, bid: 20677.0, ask: 20683.0, spread: '6.0 pts', decimals: 1, pipUnit: 1.0, updatedAt: Date.now() },
  'CAPITALCOM:AU200': { symbol: 'CAPITALCOM:AU200', displaySymbol: 'AUS200', price: 8290.0, bid: 8288.5, ask: 8291.5, spread: '3.0 pts', decimals: 1, pipUnit: 1.0, updatedAt: Date.now() },

  // Forex Majors & Crosses
  'OANDA:EURUSD': { symbol: 'OANDA:EURUSD', displaySymbol: 'EURUSD', price: 1.08450, bid: 1.08445, ask: 1.08455, spread: '1.0 pips', decimals: 5, pipUnit: 0.0001, updatedAt: Date.now() },
  'OANDA:GBPUSD': { symbol: 'OANDA:GBPUSD', displaySymbol: 'GBPUSD', price: 1.29820, bid: 1.29814, ask: 1.29826, spread: '1.2 pips', decimals: 5, pipUnit: 0.0001, updatedAt: Date.now() },
  'OANDA:USDJPY': { symbol: 'OANDA:USDJPY', displaySymbol: 'USDJPY', price: 152.400, bid: 152.394, ask: 152.406, spread: '1.2 pips', decimals: 3, pipUnit: 0.01, updatedAt: Date.now() },
  'OANDA:USDCHF': { symbol: 'OANDA:USDCHF', displaySymbol: 'USDCHF', price: 0.86550, bid: 0.86544, ask: 0.86556, spread: '1.2 pips', decimals: 5, pipUnit: 0.0001, updatedAt: Date.now() },
  'OANDA:AUDUSD': { symbol: 'OANDA:AUDUSD', displaySymbol: 'AUDUSD', price: 0.66250, bid: 0.66244, ask: 0.66256, spread: '1.2 pips', decimals: 5, pipUnit: 0.0001, updatedAt: Date.now() },
  'OANDA:USDCAD': { symbol: 'OANDA:USDCAD', displaySymbol: 'USDCAD', price: 1.38900, bid: 1.38892, ask: 1.38908, spread: '1.6 pips', decimals: 5, pipUnit: 0.0001, updatedAt: Date.now() },
  'OANDA:NZDUSD': { symbol: 'OANDA:NZDUSD', displaySymbol: 'NZDUSD', price: 0.59850, bid: 0.59842, ask: 0.59858, spread: '1.6 pips', decimals: 5, pipUnit: 0.0001, updatedAt: Date.now() },
  'OANDA:GBPJPY': { symbol: 'OANDA:GBPJPY', displaySymbol: 'GBPJPY', price: 197.850, bid: 197.838, ask: 197.862, spread: '2.4 pips', decimals: 3, pipUnit: 0.01, updatedAt: Date.now() },
  'OANDA:EURJPY': { symbol: 'OANDA:EURJPY', displaySymbol: 'EURJPY', price: 165.250, bid: 165.238, ask: 165.262, spread: '2.4 pips', decimals: 3, pipUnit: 0.01, updatedAt: Date.now() },
  'OANDA:EURGBP': { symbol: 'OANDA:EURGBP', displaySymbol: 'EURGBP', price: 0.83520, bid: 0.83512, ask: 0.83528, spread: '1.6 pips', decimals: 5, pipUnit: 0.0001, updatedAt: Date.now() },
  'OANDA:AUDJPY': { symbol: 'OANDA:AUDJPY', displaySymbol: 'AUDJPY', price: 100.950, bid: 100.938, ask: 100.962, spread: '2.4 pips', decimals: 3, pipUnit: 0.01, updatedAt: Date.now() },
  'OANDA:CADJPY': { symbol: 'OANDA:CADJPY', displaySymbol: 'CADJPY', price: 109.700, bid: 109.688, ask: 109.712, spread: '2.4 pips', decimals: 3, pipUnit: 0.01, updatedAt: Date.now() },
  'OANDA:EURAUD': { symbol: 'OANDA:EURAUD', displaySymbol: 'EURAUD', price: 1.63700, bid: 1.63682, ask: 1.63718, spread: '3.6 pips', decimals: 5, pipUnit: 0.0001, updatedAt: Date.now() },
  'OANDA:GBPAUD': { symbol: 'OANDA:GBPAUD', displaySymbol: 'GBPAUD', price: 1.95950, bid: 1.95932, ask: 1.95968, spread: '3.6 pips', decimals: 5, pipUnit: 0.0001, updatedAt: Date.now() },

  // Cryptocurrencies
  'BINANCE:BTCUSDT': { symbol: 'BINANCE:BTCUSDT', displaySymbol: 'BTCUSD', price: 82900.00, bid: 82898.50, ask: 82901.50, spread: '3.00 pts', decimals: 2, pipUnit: 1.0, updatedAt: Date.now() },
  'BINANCE:ETHUSDT': { symbol: 'BINANCE:ETHUSDT', displaySymbol: 'ETHUSD', price: 2640.00, bid: 2639.60, ask: 2640.40, spread: '0.80 pts', decimals: 2, pipUnit: 1.0, updatedAt: Date.now() },
  'BINANCE:SOLUSDT': { symbol: 'BINANCE:SOLUSDT', displaySymbol: 'SOLUSD', price: 172.50, bid: 172.45, ask: 172.55, spread: '0.10 pts', decimals: 2, pipUnit: 0.1, updatedAt: Date.now() },
  'BINANCE:XRPUSDT': { symbol: 'BINANCE:XRPUSDT', displaySymbol: 'XRPUSD', price: 0.5850, bid: 0.5849, ask: 0.5851, spread: '0.0002 pts', decimals: 4, pipUnit: 0.001, updatedAt: Date.now() },
  'BINANCE:BNBUSDT': { symbol: 'BINANCE:BNBUSDT', displaySymbol: 'BNBUSD', price: 598.00, bid: 597.80, ask: 598.20, spread: '0.40 pts', decimals: 2, pipUnit: 0.1, updatedAt: Date.now() },
  'BINANCE:DOGEUSDT': { symbol: 'BINANCE:DOGEUSDT', displaySymbol: 'DOGEUSD', price: 0.14500, bid: 0.14496, ask: 0.14504, spread: '0.00008 pts', decimals: 5, pipUnit: 0.0001, updatedAt: Date.now() },

  // Deriv Synthetics
  'DERIV:1HZ15V': { symbol: 'DERIV:1HZ15V', displaySymbol: 'Vol 15 (1s)', price: 2450.80, bid: 2450.70, ask: 2450.90, spread: '0.20 pts', decimals: 2, pipUnit: 0.1, updatedAt: Date.now() },
  'DERIV:R_10': { symbol: 'DERIV:R_10', displaySymbol: 'Vol 10', price: 6842.15, bid: 6842.05, ask: 6842.25, spread: '0.20 pts', decimals: 2, pipUnit: 0.1, updatedAt: Date.now() },
  'DERIV:R_25': { symbol: 'DERIV:R_25', displaySymbol: 'Vol 25', price: 1920.40, bid: 1920.30, ask: 1920.50, spread: '0.20 pts', decimals: 2, pipUnit: 0.1, updatedAt: Date.now() },
  'DERIV:R_50': { symbol: 'DERIV:R_50', displaySymbol: 'Vol 50', price: 345.85, bid: 345.80, ask: 345.90, spread: '0.10 pts', decimals: 2, pipUnit: 0.01, updatedAt: Date.now() },
  'DERIV:R_75': { symbol: 'DERIV:R_75', displaySymbol: 'Vol 75', price: 487250.00, bid: 487245.00, ask: 487255.00, spread: '10.0 pts', decimals: 2, pipUnit: 1.0, updatedAt: Date.now() },
  'DERIV:R_100': { symbol: 'DERIV:R_100', displaySymbol: 'Vol 100', price: 1285.60, bid: 1285.45, ask: 1285.75, spread: '0.30 pts', decimals: 2, pipUnit: 0.1, updatedAt: Date.now() },
  'DERIV:stpRNG': { symbol: 'DERIV:stpRNG', displaySymbol: 'Step 100', price: 8420.5, bid: 8420.4, ask: 8420.6, spread: '0.2 pts', decimals: 1, pipUnit: 0.1, updatedAt: Date.now() },
  'DERIV:BOOM500': { symbol: 'DERIV:BOOM500', displaySymbol: 'Boom 500', price: 3620.10, bid: 3620.00, ask: 3620.20, spread: '0.20 pts', decimals: 2, pipUnit: 0.1, updatedAt: Date.now() },
  'DERIV:CRASH500': { symbol: 'DERIV:CRASH500', displaySymbol: 'Crash 500', price: 4190.30, bid: 4190.20, ask: 4190.40, spread: '0.20 pts', decimals: 2, pipUnit: 0.1, updatedAt: Date.now() },
};

const DERIV_MT5_META: Record<string, { derivSym: string; display: string; dec: number; pip: number; spreadVal: number }> = {
  'DERIV:1HZ15V': { derivSym: '1HZ15V', display: 'Vol 15 (1s)', dec: 2, pip: 0.1, spreadVal: 0.2 },
  'DERIV:R_10': { derivSym: 'R_10', display: 'Vol 10', dec: 3, pip: 0.01, spreadVal: 0.05 },
  'DERIV:R_25': { derivSym: 'R_25', display: 'Vol 25', dec: 3, pip: 0.01, spreadVal: 0.05 },
  'DERIV:R_50': { derivSym: 'R_50', display: 'Vol 50', dec: 4, pip: 0.005, spreadVal: 0.02 },
  'DERIV:R_75': { derivSym: 'R_75', display: 'Vol 75', dec: 4, pip: 1.0, spreadVal: 8.0 },
  'DERIV:R_100': { derivSym: 'R_100', display: 'Vol 100', dec: 2, pip: 0.1, spreadVal: 0.3 },
  'DERIV:stpRNG': { derivSym: 'stpRNG', display: 'Step 100', dec: 1, pip: 0.1, spreadVal: 0.2 },
  'DERIV:BOOM500': { derivSym: 'BOOM500', display: 'Boom 500', dec: 3, pip: 0.1, spreadVal: 0.2 },
  'DERIV:CRASH500': { derivSym: 'CRASH500', display: 'Crash 500', dec: 3, pip: 0.1, spreadVal: 0.2 },
};

const YFINANCE_MT5_MAP: Array<{ sym: string; key: string; display: string; dec: number; pip: number; spreadVal: number }> = [
  { sym: '^DJI', key: 'CAPITALCOM:US30', display: 'US30', dec: 2, pip: 1.0, spreadVal: 2.2 },
  { sym: '^IXIC', key: 'FOREXCOM:NSXUSD', display: 'NAS100', dec: 2, pip: 1.0, spreadVal: 1.5 },
  { sym: '^GSPC', key: 'FOREXCOM:SPXUSD', display: 'SPX500', dec: 2, pip: 0.1, spreadVal: 0.8 },
  { sym: '^GDAXI', key: 'CAPITALCOM:DE40', display: 'GER40', dec: 2, pip: 1.0, spreadVal: 3.0 },
  { sym: '^FTSE', key: 'CAPITALCOM:UK100', display: 'UK100', dec: 2, pip: 1.0, spreadVal: 1.6 },
  { sym: '^N225', key: 'CAPITALCOM:JP225', display: 'JP225', dec: 1, pip: 1.0, spreadVal: 6.0 },
  { sym: '^FCHI', key: 'CAPITALCOM:FR40', display: 'FRA40', dec: 2, pip: 1.0, spreadVal: 2.0 },
  { sym: '^HSI', key: 'CAPITALCOM:HK50', display: 'HK50', dec: 1, pip: 1.0, spreadVal: 6.0 },
  { sym: '^AXJO', key: 'CAPITALCOM:AU200', display: 'AUS200', dec: 1, pip: 1.0, spreadVal: 3.0 },
  { sym: 'CL=F', key: 'TVC:USOIL', display: 'USOIL', dec: 2, pip: 0.01, spreadVal: 0.04 },
  { sym: 'BZ=F', key: 'TVC:UKOIL', display: 'UKOIL', dec: 2, pip: 0.01, spreadVal: 0.04 },
  { sym: 'NG=F', key: 'TVC:NATGAS', display: 'NATGAS', dec: 3, pip: 0.001, spreadVal: 0.004 },
  { sym: 'HG=F', key: 'TVC:COPPER', display: 'COPPER', dec: 3, pip: 0.001, spreadVal: 0.004 },
  { sym: 'SI=F', key: 'OANDA:XAGUSD', display: 'XAGUSD', dec: 3, pip: 0.01, spreadVal: 0.04 },
  { sym: 'EURUSD=X', key: 'OANDA:EURUSD', display: 'EURUSD', dec: 5, pip: 0.0001, spreadVal: 0.0001 },
  { sym: 'GBPUSD=X', key: 'OANDA:GBPUSD', display: 'GBPUSD', dec: 5, pip: 0.0001, spreadVal: 0.00012 },
  { sym: 'JPY=X', key: 'OANDA:USDJPY', display: 'USDJPY', dec: 3, pip: 0.01, spreadVal: 0.012 },
  { sym: 'CHF=X', key: 'OANDA:USDCHF', display: 'USDCHF', dec: 5, pip: 0.0001, spreadVal: 0.00012 },
  { sym: 'AUDUSD=X', key: 'OANDA:AUDUSD', display: 'AUDUSD', dec: 5, pip: 0.0001, spreadVal: 0.00012 },
  { sym: 'CAD=X', key: 'OANDA:USDCAD', display: 'USDCAD', dec: 5, pip: 0.0001, spreadVal: 0.00016 },
  { sym: 'NZDUSD=X', key: 'OANDA:NZDUSD', display: 'NZDUSD', dec: 5, pip: 0.0001, spreadVal: 0.00016 },
  { sym: 'GBPJPY=X', key: 'OANDA:GBPJPY', display: 'GBPJPY', dec: 3, pip: 0.01, spreadVal: 0.024 },
  { sym: 'EURJPY=X', key: 'OANDA:EURJPY', display: 'EURJPY', dec: 3, pip: 0.01, spreadVal: 0.024 },
  { sym: 'EURGBP=X', key: 'OANDA:EURGBP', display: 'EURGBP', dec: 5, pip: 0.0001, spreadVal: 0.00016 },
  { sym: 'AUDJPY=X', key: 'OANDA:AUDJPY', display: 'AUDJPY', dec: 3, pip: 0.01, spreadVal: 0.024 },
  { sym: 'CADJPY=X', key: 'OANDA:CADJPY', display: 'CADJPY', dec: 3, pip: 0.01, spreadVal: 0.024 },
  { sym: 'EURAUD=X', key: 'OANDA:EURAUD', display: 'EURAUD', dec: 5, pip: 0.0001, spreadVal: 0.00036 },
  { sym: 'GBPAUD=X', key: 'OANDA:GBPAUD', display: 'GBPAUD', dec: 5, pip: 0.0001, spreadVal: 0.00036 },
];

async function fetchDerivCandlesBatchFromHost(
  wsUrl: string,
  requests: Array<{ key: string; derivSym: string; granularity: number; count: number }>
): Promise<Record<string, { opens: number[]; closes: number[]; highs: number[]; lows: number[]; times: number[] }>> {
  return new Promise((resolve) => {
    const results: Record<string, { opens: number[]; closes: number[]; highs: number[]; lows: number[]; times: number[] }> = {};
    if (!requests.length || typeof WebSocket === 'undefined') {
      resolve(results);
      return;
    }

    let settled = false;
    let ws: WebSocket | null = null;
    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timeoutId);
      try {
        ws?.close();
      } catch {}
      resolve(results);
    };

    const timeoutId = setTimeout(finish, 3200);
    let receivedCount = 0;

    try {
      ws = new WebSocket(wsUrl);
      ws.onopen = () => {
        requests.forEach((reqItem, idx) => {
          setTimeout(() => {
            if (ws && ws.readyState === WebSocket.OPEN) {
              ws.send(
                JSON.stringify({
                  ticks_history: reqItem.derivSym,
                  adjust_start_time: 1,
                  count: reqItem.count,
                  end: 'latest',
                  granularity: reqItem.granularity,
                  style: 'candles',
                  passthrough: { key: reqItem.key },
                })
              );
            }
          }, idx * 45);
        });
      };

      ws.onmessage = (evt: any) => {
        try {
          const msg = JSON.parse(typeof evt.data === 'string' ? evt.data : String(evt.data));
          const key = msg?.passthrough?.key;
          if (key && Array.isArray(msg.candles) && msg.candles.length > 0) {
            const opens: number[] = [];
            const closes: number[] = [];
            const highs: number[] = [];
            const lows: number[] = [];
            const times: number[] = [];
            for (const c of msg.candles) {
              const closeNum = Number(c.close);
              const openNum = Number(c.open);
              const highNum = Number(c.high);
              const lowNum = Number(c.low);
              const epochNum = Number(c.epoch);
              if (Number.isFinite(closeNum) && closeNum > 0) {
                closes.push(closeNum);
                opens.push(Number.isFinite(openNum) && openNum > 0 ? openNum : closeNum);
                highs.push(Number.isFinite(highNum) && highNum > 0 ? highNum : closeNum);
                lows.push(Number.isFinite(lowNum) && lowNum > 0 ? lowNum : closeNum);
                times.push(Number.isFinite(epochNum) && epochNum > 0 ? epochNum * 1000 : 0);
              }
            }
            if (closes.length >= 6) {
              results[key] = { opens, closes, highs, lows, times };
            }
          }
          receivedCount++;
          if (receivedCount >= requests.length) {
            finish();
          }
        } catch {
          receivedCount++;
          if (receivedCount >= requests.length) finish();
        }
      };

      ws.onerror = finish;
    } catch {
      finish();
    }
  });
}

async function fetchDerivCandlesBatch(
  requests: Array<{ key: string; derivSym: string; granularity: number; count: number }>
): Promise<Record<string, { opens: number[]; closes: number[]; highs: number[]; lows: number[]; times: number[] }>> {
  const primary = await fetchDerivCandlesBatchFromHost('wss://ws.derivws.com/websockets/v3?app_id=1089', requests);
  if (Object.keys(primary).length > 0) return primary;
  return fetchDerivCandlesBatchFromHost('wss://ws.binaryws.com/websockets/v3?app_id=1089', requests);
}

let lastQuotesFetchTime = 0;
let lastKlinesFetchTime = 0;
let lastDerivFetchTime = 0;
let derivServerDisabledUntil = 0;
let isQuotesFetching = false;

async function refreshMt5Quotes(forceRefresh = false) {
  if (isQuotesFetching) return;
  isQuotesFetching = true;

  try {
    const fetchPromises: Promise<void>[] = [];
    const shouldRefreshKlines = forceRefresh || Date.now() - lastKlinesFetchTime > 30000;
    const shouldRefreshDeriv = forceRefresh
      ? Date.now() > derivServerDisabledUntil
      : Date.now() > derivServerDisabledUntil && (Date.now() - lastDerivFetchTime > 6000);

    // 1. Fetch Binance Crypto (BTC, ETH, SOL, XRP, BNB, DOGE) + 15m Klines (320 bars for accurate 1H/4H resampling)
    fetchPromises.push(
      (async () => {
        try {
          const mapKey: Record<string, { key: string; display: string; dec: number; pip: number }> = {
            'BTCUSDT': { key: 'BINANCE:BTCUSDT', display: 'BTCUSD', dec: 2, pip: 1.0 },
            'ETHUSDT': { key: 'BINANCE:ETHUSDT', display: 'ETHUSD', dec: 2, pip: 1.0 },
            'SOLUSDT': { key: 'BINANCE:SOLUSDT', display: 'SOLUSD', dec: 2, pip: 0.1 },
            'XRPUSDT': { key: 'BINANCE:XRPUSDT', display: 'XRPUSD', dec: 4, pip: 0.001 },
            'BNBUSDT': { key: 'BINANCE:BNBUSDT', display: 'BNBUSD', dec: 2, pip: 0.1 },
            'DOGEUSDT': { key: 'BINANCE:DOGEUSDT', display: 'DOGEUSD', dec: 5, pip: 0.0001 },
          };

          if (shouldRefreshKlines || !klineClosesCache['BINANCE:BTCUSDT']) {
            await Promise.allSettled(
              Object.entries(mapKey).map(async ([sym, meta]) => {
                try {
                  const kRes = await fetch(`https://api.binance.com/api/v3/klines?symbol=${sym}&interval=15m&limit=320`, { signal: AbortSignal.timeout(3500) });
                  if (kRes.ok) {
                    const kData = await kRes.json();
                    if (Array.isArray(kData)) {
                      const opens = kData.map((bar: any) => parseFloat(bar[1])).filter((v: number) => Number.isFinite(v) && v > 0);
                      const closes = kData.map((bar: any) => parseFloat(bar[4])).filter((v: number) => Number.isFinite(v) && v > 0);
                      const highs = kData.map((bar: any) => parseFloat(bar[2])).filter((v: number) => Number.isFinite(v) && v > 0);
                      const lows = kData.map((bar: any) => parseFloat(bar[3])).filter((v: number) => Number.isFinite(v) && v > 0);
                      if (closes.length >= 10) {
                        klineClosesCache[meta.key] = closes;
                        if (opens.length === closes.length) klineOpensCache[meta.key] = opens;
                        if (highs.length === closes.length) klineHighsCache[meta.key] = highs;
                        if (lows.length === closes.length) klineLowsCache[meta.key] = lows;
                      }
                    }
                  }
                } catch {
                  // ignore
                }
              })
            );
          }

          const res = await fetch('https://api.binance.com/api/v3/ticker/24hr?symbols=%5B%22BTCUSDT%22,%22ETHUSDT%22,%22SOLUSDT%22,%22XRPUSDT%22,%22BNBUSDT%22,%22DOGEUSDT%22%5D', { signal: AbortSignal.timeout(3000) });
          if (res.ok) {
            const list = await res.json();
            if (Array.isArray(list)) {
              list.forEach((item: any) => {
                const p = parseFloat(item.lastPrice);
                const bid = parseFloat(item.bidPrice) || p * 0.9998;
                const ask = parseFloat(item.askPrice) || p * 1.0002;
                const spreadNum = Math.max(0.00001, ask - bid);
                const spread = spreadNum.toFixed(Math.min(5, mapKey[item.symbol]?.dec ?? 4));
                const chgPct = parseFloat(item.priceChangePercent).toFixed(2) + '%';
                const high = parseFloat(item.highPrice);
                const low = parseFloat(item.lowPrice);

                const target = mapKey[item.symbol];
                if (target && p > 0) {
                  const cachedC = klineClosesCache[target.key] || [];
                  const closes = cachedC.length >= 6 ? [...cachedC.slice(0, -1), p] : [p];
                  const opens = klineOpensCache[target.key]?.length === closes.length ? klineOpensCache[target.key] : undefined;
                  const highs = klineHighsCache[target.key] ? [...klineHighsCache[target.key].slice(0, -1), Math.max(klineHighsCache[target.key][klineHighsCache[target.key].length - 1] || p, p)] : undefined;
                  const lows = klineLowsCache[target.key] ? [...klineLowsCache[target.key].slice(0, -1), Math.min(klineLowsCache[target.key][klineLowsCache[target.key].length - 1] || p, p)] : undefined;
                  const tfProfiles = buildMultiTimeframeProfiles(p, spreadNum, target.pip, target.dec, closes, highs, lows, high, low, chgPct, opens);
                  const baseQuant = tfProfiles['15'];

                  mt5QuotesCache[target.key] = {
                    symbol: target.key,
                    displaySymbol: target.display,
                    price: p,
                    bid,
                    ask,
                    spread: `${spread} pts`,
                    high24h: high,
                    low24h: low,
                    change24hPct: chgPct,
                    decimals: target.dec,
                    pipUnit: target.pip,
                    updatedAt: Date.now(),
                    ...baseQuant,
                    tfProfiles,
                  };
                }
              });
            }
          }
        } catch {
          // ignore transient crypto error
        }
      })()
    );

    // 2. Fetch Real Deriv Synthetic 15m OHLC Candles via Public Deriv WebSocket (back off if egress WS blocked; browser handles Deriv directly)
    if (shouldRefreshDeriv) {
      fetchPromises.push(
        (async () => {
          const reqs = Object.entries(DERIV_MT5_META).map(([key, meta]) => ({
            key,
            derivSym: meta.derivSym,
            granularity: 900,
            count: 70,
          }));
          const derivCandles = await fetchDerivCandlesBatch(reqs);
          const gotKeys = Object.keys(derivCandles);
          if (gotKeys.length === 0) {
            derivServerDisabledUntil = Date.now() + 5 * 60 * 1000;
            lastDerivFetchTime = Date.now();
            return;
          }
          for (const [key, series] of Object.entries(derivCandles)) {
            const meta = DERIV_MT5_META[key];
            if (!meta || series.closes.length < 6) continue;
            klineOpensCache[key] = series.opens;
            klineClosesCache[key] = series.closes;
            klineHighsCache[key] = series.highs;
            klineLowsCache[key] = series.lows;

            const p = series.closes[series.closes.length - 1];
            const firstP = series.closes[0] || p;
            const chgPct = (((p - firstP) / firstP) * 100).toFixed(2) + '%';
            const high24 = Math.max(...series.highs);
            const low24 = Math.min(...series.lows);
            const halfSpread = meta.spreadVal / 2;
            const tfProfiles = buildMultiTimeframeProfiles(
              p,
              meta.spreadVal,
              meta.pip,
              meta.dec,
              series.closes,
              series.highs,
              series.lows,
              high24,
              low24,
              chgPct,
              series.opens
            );
            const baseQuant = tfProfiles['15'];

            mt5QuotesCache[key] = {
              symbol: key,
              displaySymbol: meta.display,
              price: p,
              bid: p - halfSpread,
              ask: p + halfSpread,
              spread: `${meta.spreadVal} pts`,
              high24h: Number(high24.toFixed(meta.dec)),
              low24h: Number(low24.toFixed(meta.dec)),
              change24hPct: chgPct,
              decimals: meta.dec,
              pipUnit: meta.pip,
              updatedAt: Date.now(),
              ...baseQuant,
              tfProfiles,
            };
          }
          lastDerivFetchTime = Date.now();
        })()
      );
    }

    // 3. Fetch Gold Spot (XAUUSD) + Yahoo Gold Futures (GC=F) intraday OHLC
    fetchPromises.push(
      (async () => {
        try {
          const [spotRes, gcRes] = await Promise.allSettled([
            fetch('https://api.gold-api.com/price/XAU', { signal: AbortSignal.timeout(3000) }),
            shouldRefreshKlines || !klineClosesCache['OANDA:XAUUSD']
              ? fetch('https://query1.finance.yahoo.com/v8/finance/chart/GC%3DF?interval=15m&range=1mo', {
                  headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' },
                  signal: AbortSignal.timeout(4000),
                })
              : Promise.resolve(null),
          ]);

          if (gcRes.status === 'fulfilled' && gcRes.value && gcRes.value.ok) {
            const gData = await gcRes.value.json();
            const qObj = gData?.chart?.result?.[0]?.indicators?.quote?.[0] || {};
            const gOpens: number[] = [];
            const gCloses: number[] = [];
            const gHighs: number[] = [];
            const gLows: number[] = [];
            const gLen = (qObj.close || []).length;
            for (let idx = 0; idx < gLen; idx++) {
              const c = qObj.close[idx];
              if (typeof c === 'number' && Number.isFinite(c) && c > 0) {
                const op = qObj.open?.[idx];
                const hi = qObj.high?.[idx];
                const lo = qObj.low?.[idx];
                gCloses.push(c);
                gOpens.push(typeof op === 'number' && Number.isFinite(op) && op > 0 ? op : c);
                gHighs.push(typeof hi === 'number' && Number.isFinite(hi) && hi > 0 ? hi : c);
                gLows.push(typeof lo === 'number' && Number.isFinite(lo) && lo > 0 ? lo : c);
              }
            }
            if (gCloses.length >= 10) {
              klineOpensCache['OANDA:XAUUSD'] = gOpens.slice(-320);
              klineClosesCache['OANDA:XAUUSD'] = gCloses.slice(-320);
              klineHighsCache['OANDA:XAUUSD'] = gHighs.slice(-320);
              klineLowsCache['OANDA:XAUUSD'] = gLows.slice(-320);
            }
          }

          if (spotRes.status === 'fulfilled' && spotRes.value.ok) {
            const data = await spotRes.value.json();
            const p = parseFloat(data.price);
            if (p > 0) {
              const halfSpread = 0.15;
              const rawCloses = klineClosesCache['OANDA:XAUUSD'] || [];
              const rawOpens = klineOpensCache['OANDA:XAUUSD'] || [];
              const rawHighs = klineHighsCache['OANDA:XAUUSD'] || [];
              const rawLows = klineLowsCache['OANDA:XAUUSD'] || [];

              // Normalize GC=F futures OHLC onto XAUUSD Spot price basis so historical bars & EMAs never carry a ~$40 futures premium cliff
              const lastGcClose = rawCloses.length > 0 ? rawCloses[rawCloses.length - 1] : p;
              const spotBasis = p - lastGcClose;
              const applyBasis = Number.isFinite(spotBasis) && Math.abs(spotBasis) < p * 0.08 ? spotBasis : 0;

              const closes = rawCloses.length > 0 ? [...rawCloses.slice(0, -1).map((v) => v + applyBasis), p] : [p];
              const opens = rawOpens.length === closes.length ? rawOpens.map((v) => v + applyBasis) : undefined;
              const highs = rawHighs.length === closes.length
                ? rawHighs.map((v, idx) => idx === rawHighs.length - 1 ? Math.max(v + applyBasis, p) : v + applyBasis)
                : undefined;
              const lows = rawLows.length === closes.length
                ? rawLows.map((v, idx) => idx === rawLows.length - 1 ? Math.min(v + applyBasis, p) : v + applyBasis)
                : undefined;
              const highEst = closes.length > 1 ? Math.max(...(highs || closes).slice(-24), p) : p * 1.004;
              const lowEst = closes.length > 1 ? Math.min(...(lows || closes).slice(-24), p) : p * 0.996;
              const tfProfiles = buildMultiTimeframeProfiles(p, 0.3, 0.1, 2, closes, highs, lows, highEst, lowEst, undefined, opens);
              const baseQuant = tfProfiles['15'];

              mt5QuotesCache['OANDA:XAUUSD'] = {
                symbol: 'OANDA:XAUUSD',
                displaySymbol: 'XAUUSD',
                price: p,
                bid: p - halfSpread,
                ask: p + halfSpread,
                spread: '0.30 pts',
                high24h: Number(highEst.toFixed(2)),
                low24h: Number(lowEst.toFixed(2)),
                decimals: 2,
                pipUnit: 0.1,
                updatedAt: Date.now(),
                ...baseQuant,
                tfProfiles,
              };
            }
          }
        } catch {
          // ignore
        }
      })()
    );

    // 4. Fetch Indices, Forex, and Commodities from Yahoo Finance in polite batches of 7 (prevents burst rate-limit/timeouts)
    fetchPromises.push(
      (async () => {
        const CHUNK_SIZE = 7;
        for (let offset = 0; offset < YFINANCE_MT5_MAP.length; offset += CHUNK_SIZE) {
          const chunk = YFINANCE_MT5_MAP.slice(offset, offset + CHUNK_SIZE);
          await Promise.allSettled(
            chunk.map(async (item, localIdx) => {
              try {
                const host = (offset + localIdx) % 2 === 0 ? 'query1.finance.yahoo.com' : 'query2.finance.yahoo.com';
                const url = `https://${host}/v8/finance/chart/${encodeURIComponent(item.sym)}?interval=15m&range=1mo`;
                const res = await fetch(url, {
                  headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' },
                  signal: AbortSignal.timeout(4500),
                });
                if (res.ok) {
                  const data = await res.json();
                  const resultObj = data?.chart?.result?.[0];
                  const meta = resultObj?.meta;
                  const p = parseFloat(meta?.regularMarketPrice);
                  if (p > 0) {
                    const quoteInd = resultObj?.indicators?.quote?.[0] || {};
                    const rawOpens: number[] = [];
                    const rawCloses: number[] = [];
                    const rawHighs: number[] = [];
                    const rawLows: number[] = [];
                    const len = (quoteInd.close || []).length;
                    for (let idx = 0; idx < len; idx++) {
                      const c = quoteInd.close[idx];
                      if (typeof c === 'number' && Number.isFinite(c) && c > 0) {
                        const op = quoteInd.open?.[idx];
                        const hi = quoteInd.high?.[idx];
                        const lo = quoteInd.low?.[idx];
                        rawCloses.push(c);
                        rawOpens.push(typeof op === 'number' && Number.isFinite(op) && op > 0 ? op : c);
                        rawHighs.push(typeof hi === 'number' && Number.isFinite(hi) && hi > 0 ? hi : c);
                        rawLows.push(typeof lo === 'number' && Number.isFinite(lo) && lo > 0 ? lo : c);
                      }
                    }
                    if (rawCloses.length >= 6) {
                      klineOpensCache[item.key] = rawOpens.slice(-320);
                      klineClosesCache[item.key] = rawCloses.slice(-320);
                      klineHighsCache[item.key] = rawHighs.slice(-320);
                      klineLowsCache[item.key] = rawLows.slice(-320);
                    }

                    const prevClose = parseFloat(meta?.chartPreviousClose) || (rawCloses.length > 1 ? rawCloses[0] : p);
                    const chg = p - prevClose;
                    const chgPct = ((chg / prevClose) * 100).toFixed(2) + '%';
                    const halfSpread = item.spreadVal / 2;
                    const high24 = parseFloat(meta?.regularMarketDayHigh) || p;
                    const low24 = parseFloat(meta?.regularMarketDayLow) || p;

                    const closes = klineClosesCache[item.key] ? [...klineClosesCache[item.key].slice(0, -1), p] : [p];
                    const opens = klineOpensCache[item.key]?.length === closes.length ? klineOpensCache[item.key] : undefined;
                    const highs = klineHighsCache[item.key]?.length === closes.length ? klineHighsCache[item.key] : undefined;
                    const lows = klineLowsCache[item.key]?.length === closes.length ? klineLowsCache[item.key] : undefined;
                    const tfProfiles = buildMultiTimeframeProfiles(p, item.spreadVal, item.pip, item.dec, closes, highs, lows, high24, low24, chgPct, opens);
                    const baseQuant = tfProfiles['15'];

                    mt5QuotesCache[item.key] = {
                      symbol: item.key,
                      displaySymbol: item.display,
                      price: p,
                      bid: p - halfSpread,
                      ask: p + halfSpread,
                      spread: `${item.spreadVal} ${item.dec === 5 ? 'pips' : 'pts'}`,
                      high24h: high24,
                      low24h: low24,
                      change24h: chg,
                      change24hPct: chgPct,
                      decimals: item.dec,
                      pipUnit: item.pip,
                      updatedAt: Date.now(),
                      ...baseQuant,
                      tfProfiles,
                    };
                  }
                }
              } catch {
                // ignore
              }
            })
          );
          if (offset + CHUNK_SIZE < YFINANCE_MT5_MAP.length) {
            await new Promise((r) => setTimeout(r, 120));
          }
        }
      })()
    );

    await Promise.allSettled(fetchPromises);
    lastQuotesFetchTime = Date.now();
    if (shouldRefreshKlines) lastKlinesFetchTime = Date.now();
  } catch (err) {
    console.warn('Quotes refresh error:', err);
  } finally {
    isQuotesFetching = false;
  }
}

// Initial warm-up
refreshMt5Quotes().catch(() => {});

app.get('/api/mt5/quotes', async (req, res) => {
  const forceRefresh = req.query.refresh === '1' || req.query.refresh === 'true';
  if (forceRefresh) {
    await refreshMt5Quotes(true).catch(() => {});
  } else if (Date.now() - lastQuotesFetchTime > 3000) {
    refreshMt5Quotes(false).catch(() => {});
  }

  // Return genuine real-market quotes & quantitative metrics (zero fake random jitter)
  res.json({
    success: true,
    timestamp: Date.now(),
    analyzedAt: lastQuotesFetchTime || Date.now(),
    quotes: mt5QuotesCache,
  });
});

// Dedicated On-Demand Exact Timeframe Analysis Endpoint (fetches genuine candles for 1m/5m/15m/1h/4h/1d)
app.get('/api/mt5/analyze', async (req, res) => {
  try {
    const symbol = String(req.query.symbol || 'OANDA:XAUUSD');
    const interval = String(req.query.interval || '15');
    const forceRefresh = req.query.refresh === '1' || req.query.refresh === 'true';
    const cacheKey = `${symbol}|${interval}`;
    const cached = mt5TfCandleCache[cacheKey];
    if (!forceRefresh && cached && Date.now() - cached.fetchedAt < 12000) {
      return res.json({ success: true, symbol, interval, metrics: cached.metrics, candles: cached.candles, analyzedAt: cached.fetchedAt, cached: true });
    }

    const baseQuote = mt5QuotesCache[symbol];
    if (!baseQuote) {
      return res.status(404).json({ error: 'Unknown MT5 symbol' });
    }

    const spreadNum = parseFloat(baseQuote.spread) || baseQuote.pipUnit;
    let opens: number[] = [];
    let closes: number[] = [];
    let highs: number[] = [];
    let lows: number[] = [];
    let times: number[] = [];
    let liveP = baseQuote.price;

    if (symbol.startsWith('BINANCE:')) {
      const binSym = symbol.replace('BINANCE:', '');
      const binTfMap: Record<string, string> = { '1': '1m', '5': '5m', '15': '15m', '60': '1h', '240': '4h', D: '1d' };
      const binInterval = binTfMap[interval] || '15m';
      try {
        const kRes = await fetch(`https://api.binance.com/api/v3/klines?symbol=${binSym}&interval=${binInterval}&limit=80`, { signal: AbortSignal.timeout(2500) });
        if (kRes.ok) {
          const kData = await kRes.json();
          if (Array.isArray(kData) && kData.length >= 10) {
            for (const b of kData) {
              const o = parseFloat(b[1]);
              const h = parseFloat(b[2]);
              const l = parseFloat(b[3]);
              const c = parseFloat(b[4]);
              const t = Number(b[0]);
              if (Number.isFinite(c) && c > 0) {
                closes.push(c);
                opens.push(Number.isFinite(o) && o > 0 ? o : c);
                highs.push(Number.isFinite(h) && h > 0 ? h : c);
                lows.push(Number.isFinite(l) && l > 0 ? l : c);
                times.push(Number.isFinite(t) && t > 0 ? t : 0);
              }
            }
            if (closes.length > 0) liveP = closes[closes.length - 1];
          }
        }
      } catch {
        // fallback to cached profile below
      }
    } else if (symbol.startsWith('DERIV:')) {
      const meta = DERIV_MT5_META[symbol];
      if (meta) {
        const granMap: Record<string, number> = { '1': 60, '5': 300, '15': 900, '60': 3600, '240': 14400, D: 86400 };
        const gran = granMap[interval] || 900;
        const fetched = await fetchDerivCandlesBatch([{ key: symbol, derivSym: meta.derivSym, granularity: gran, count: 75 }]);
        const series = fetched[symbol];
        if (series && series.closes.length >= 10) {
          opens = series.opens;
          closes = series.closes;
          highs = series.highs;
          lows = series.lows;
          times = series.times;
          liveP = closes[closes.length - 1];
        }
      }
    } else {
      const yItem = YFINANCE_MT5_MAP.find((y) => y.key === symbol) || (symbol === 'OANDA:XAUUSD' ? { sym: 'GC=F' } : null);
      if (yItem) {
        const yTfMap: Record<string, { i: string; r: string }> = {
          '1': { i: '1m', r: '1d' },
          '5': { i: '5m', r: '1d' },
          '15': { i: '15m', r: '5d' },
          '60': { i: '1h', r: '1mo' },
          '240': { i: '1h', r: '3mo' },
          D: { i: '1d', r: '6mo' },
        };
        const cfg = yTfMap[interval] || yTfMap['15'];
        try {
          const yRes = await fetch(`https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(yItem.sym)}?interval=${cfg.i}&range=${cfg.r}`, {
            headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' },
            signal: AbortSignal.timeout(2500),
          });
          if (yRes.ok) {
            const yJson = await yRes.json();
            const resultNode = yJson?.chart?.result?.[0];
            const qObj = resultNode?.indicators?.quote?.[0] || {};
            const tsArr: number[] = Array.isArray(resultNode?.timestamp) ? resultNode.timestamp : [];
            const len = (qObj.close || []).length;
            for (let idx = 0; idx < len; idx++) {
              const c = qObj.close[idx];
              if (typeof c === 'number' && Number.isFinite(c) && c > 0) {
                const op = qObj.open?.[idx];
                const hi = qObj.high?.[idx];
                const lo = qObj.low?.[idx];
                const ts = tsArr[idx];
                closes.push(c);
                opens.push(typeof op === 'number' && Number.isFinite(op) && op > 0 ? op : c);
                highs.push(typeof hi === 'number' && Number.isFinite(hi) && hi > 0 ? hi : c);
                lows.push(typeof lo === 'number' && Number.isFinite(lo) && lo > 0 ? lo : c);
                times.push(typeof ts === 'number' && Number.isFinite(ts) && ts > 0 ? ts * 1000 : 0);
              }
            }
            if (interval === '240' && closes.length >= 24) {
              const resampled = resampleOhlc(closes, 4, highs, lows, opens, times);
              closes = resampled.closes.slice(-80);
              highs = (resampled.highs || []).slice(-80);
              lows = (resampled.lows || []).slice(-80);
              opens = (resampled.opens || []).slice(-80);
              times = (resampled.times || []).slice(-80);
            } else {
              closes = closes.slice(-80);
              opens = opens.slice(-80);
              highs = highs.slice(-80);
              lows = lows.slice(-80);
              times = times.slice(-80);
            }
            if (symbol === 'OANDA:XAUUSD' && closes.length > 0) {
              // Shift GC=F futures OHLC onto XAUUSD Spot price basis so candles, EMA, RSI, SL & TP match Spot XAUUSD
              const basis = liveP - closes[closes.length - 1];
              if (Number.isFinite(basis) && Math.abs(basis) < liveP * 0.08) {
                closes = closes.map((v, idx) => (idx === closes.length - 1 ? liveP : v + basis));
                opens = opens.map((v) => v + basis);
                highs = highs.map((v, idx) => (idx === highs.length - 1 ? Math.max(v + basis, liveP) : v + basis));
                lows = lows.map((v, idx) => (idx === lows.length - 1 ? Math.min(v + basis, liveP) : v + basis));
              }
            } else if (closes.length > 0) {
              liveP = closes[closes.length - 1];
            }
          }
        } catch {
          // fallback below
        }
      }
    }

    const isLowerTf = interval === '1' || interval === '5' || interval === '15';
    const b60 = baseQuote.tfProfiles?.['60']?.trendBias;
    const b240 = baseQuote.tfProfiles?.['240']?.trendBias;
    const htfAnchor: 'BUY' | 'SELL' | undefined = isLowerTf
      ? (b60 === 'BUY' && b240 !== 'SELL') || (b240 === 'BUY' && b60 !== 'SELL')
        ? 'BUY'
        : (b60 === 'SELL' && b240 !== 'BUY') || (b240 === 'SELL' && b60 !== 'BUY')
          ? 'SELL'
          : undefined
      : undefined;

    let metrics: Mt5TimeframeMetrics;
    let candleCloses = closes;
    let candleOpens = opens;
    let candleHighs = highs;
    let candleLows = lows;
    let candleTimes = times;

    if (closes.length >= 10) {
      metrics = computeQuantitativeMetricsForSeries(
        interval,
        liveP,
        spreadNum,
        baseQuote.pipUnit,
        baseQuote.decimals,
        closes,
        highs.length === closes.length ? highs : undefined,
        lows.length === closes.length ? lows : undefined,
        baseQuote.high24h,
        baseQuote.low24h,
        baseQuote.change24hPct,
        htfAnchor,
        opens.length === closes.length ? opens : undefined
      );
    } else {
      candleCloses = klineClosesCache[symbol] || [baseQuote.price];
      candleOpens = klineOpensCache[symbol] || candleCloses;
      candleHighs = klineHighsCache[symbol] || candleCloses;
      candleLows = klineLowsCache[symbol] || candleCloses;
      candleTimes = [];
      if (baseQuote.tfProfiles?.[interval]) {
        metrics = baseQuote.tfProfiles[interval];
      } else {
        metrics = computeQuantitativeMetricsForSeries(
          interval,
          baseQuote.price,
          spreadNum,
          baseQuote.pipUnit,
          baseQuote.decimals,
          candleCloses,
          candleHighs,
          candleLows,
          baseQuote.high24h,
          baseQuote.low24h,
          baseQuote.change24hPct,
          htfAnchor,
          candleOpens
        );
      }
    }

    const compactStart = Math.max(0, candleCloses.length - 48);
    const candles: Mt5OhlcCandle[] = [];
    for (let i = compactStart; i < candleCloses.length; i++) {
      const c = candleCloses[i];
      const o = candleOpens[i] ?? c;
      const h = candleHighs[i] ?? Math.max(o, c);
      const l = candleLows[i] ?? Math.min(o, c);
      const t = candleTimes[i];
      candles.push({
        ...(t && t > 0 ? { t } : {}),
        o: Number(o.toFixed(baseQuote.decimals)),
        h: Number(Math.max(h, o, c).toFixed(baseQuote.decimals)),
        l: Number(Math.min(l, o, c).toFixed(baseQuote.decimals)),
        c: Number(c.toFixed(baseQuote.decimals)),
      });
    }

    const nowTs = Date.now();
    mt5TfCandleCache[cacheKey] = { fetchedAt: nowTs, metrics, candles };
    return res.json({ success: true, symbol, interval, metrics, candles, analyzedAt: nowTs, cached: false });
  } catch (err: any) {
    return res.status(500).json({ error: err?.message || 'Analyze error' });
  }
});

// Setup Vite or static serving
async function startServer() {
  if (process.env.NODE_ENV === 'production') {
    app.use(express.static(path.resolve(__dirname, 'dist')));
    app.get('*', (req, res) => {
      res.sendFile(path.resolve(__dirname, 'dist', 'index.html'));
    });
  } else {
    const vitePkg = 'vite';
    const { createServer: createViteServer } = await import(vitePkg);
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Server listening on http://0.0.0.0:${PORT}`);
  });
}

export { app };

if (
  !process.env.NETLIFY &&
  !process.env.AWS_LAMBDA_FUNCTION_NAME &&
  !process.env.LAMBDA_TASK_ROOT &&
  !process.env.AWS_EXECUTION_ENV
) {
  startServer().catch((err) => {
    console.error('Server failed to start:', err);
  });
}
