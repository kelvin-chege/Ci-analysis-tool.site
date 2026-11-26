import React, { useEffect, useMemo, useRef, useState } from 'react';

export interface Mt5OhlcCandle {
  t?: number;
  o: number;
  h: number;
  l: number;
  c: number;
}

export interface Mt5ChartMovingScannerProps {
  children: React.ReactNode;
  symbol: string;
  displaySymbol: string;
  timeframe: string;
  decimals: number;
  pipUnit: number;
  livePrice: number;
  candles: Mt5OhlcCandle[];
  isMarketOpen: boolean;
  theme: 'dark' | 'light';
  action: string;
  confidence?: number;
  winProbability?: number;
  rsi14?: number;
  htfBias?: 'BUY' | 'SELL' | 'NEUTRAL';
  mtfAligned?: boolean;
  marketStructure?: string;
  trendlineStatus?: string;
  trendlineLevel?: number;
  supportLevel?: number;
  resistanceLevel?: number;
  candlestickPattern?: string;
  srZoneStatus?: string;
  entryReadiness?: string;
  atrValue?: number;
  entry?: string;
  sl?: string;
  tp1?: string;
  tp2?: string;
  rrRatio?: string;
  pendingBuyTrigger?: number;
  pendingSellTrigger?: number;
  refreshKey?: number;
  lastAnalyzedAt?: number;
  onUpdateAnalysis?: () => void;
}

const TF_LABEL_MAP: Record<string, string> = {
  '1': '1M',
  '5': '5M',
  '15': '15M',
  '60': '1H',
  '240': '4H',
  D: '1D',
};

const TF_SECONDS_MAP: Record<string, number> = {
  '1': 60,
  '5': 300,
  '15': 900,
  '60': 3600,
  '240': 14400,
  D: 86400,
};

function formatPriceVal(val: number, decimals: number): string {
  if (!Number.isFinite(val)) return '—';
  return val.toLocaleString(undefined, {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  });
}

function formatTimeVal(epochMs: number | undefined, tf: string): string {
  if (!epochMs || !Number.isFinite(epochMs)) return 'Recent Bar';
  const d = new Date(epochMs);
  if (tf === 'D') {
    return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  }
  return d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', hour12: false });
}

function formatCountdown(secondsLeft: number): string {
  const s = Math.max(0, Math.floor(secondsLeft));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  if (h > 0) {
    return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}`;
  }
  return `${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}`;
}

function calcEmaSeries(values: number[], period: number): number[] {
  if (values.length === 0) return [];
  const k = 2 / (period + 1);
  const out: number[] = [values[0]];
  for (let i = 1; i < values.length; i++) {
    out.push(values[i] * k + out[i - 1] * (1 - k));
  }
  return out;
}

function calcEma(values: number[], period: number): number {
  const s = calcEmaSeries(values, period);
  return s.length > 0 ? s[s.length - 1] : 0;
}

function calcRsi(closes: number[], period = 14): number {
  if (closes.length < 3) return 50;
  const start = Math.max(1, closes.length - period);
  let gains = 0;
  let losses = 0;
  for (let i = start; i < closes.length; i++) {
    const diff = closes[i] - closes[i - 1];
    if (diff > 0) gains += diff;
    else losses += Math.abs(diff);
  }
  const len = Math.max(1, closes.length - start);
  const avgGain = gains / len;
  const avgLoss = losses / len;
  if (avgLoss === 0) return avgGain > 0 ? 80 : 50;
  const rs = avgGain / avgLoss;
  return 100 - 100 / (1 + rs);
}

function classifySingleCandle(c: Mt5OhlcCandle, prev: Mt5OhlcCandle | undefined, atr: number) {
  const range = Math.max(c.h - c.l, 1e-9);
  const body = Math.abs(c.c - c.o);
  const bodyRatio = Math.min(1, body / range);
  const upperWick = c.h - Math.max(c.o, c.c);
  const lowerWick = Math.min(c.o, c.c) - c.l;
  const upperPct = Math.round((upperWick / range) * 100);
  const lowerPct = Math.round((lowerWick / range) * 100);
  const isBull = c.c >= c.o;

  let label = isBull ? 'Bullish Flow' : 'Bearish Flow';
  if (prev) {
    const prevBull = prev.c >= prev.o;
    const prevBody = Math.abs(prev.c - prev.o);
    if (!prevBull && isBull && c.c >= prev.o && c.o <= prev.c && body > prevBody * 0.9) {
      label = 'Bullish Engulfing';
    } else if (prevBull && !isBull && c.c <= prev.o && c.o >= prev.c && body > prevBody * 0.9) {
      label = 'Bearish Engulfing';
    } else if (c.h <= prev.h && c.l >= prev.l) {
      label = 'Inside Compression Bar';
    }
  }
  if (label === 'Bullish Flow' || label === 'Bearish Flow') {
    if (bodyRatio <= 0.16) {
      label = 'Doji Indecision';
    } else if (lowerPct >= 55 && upperPct <= 22) {
      label = 'Hammer / Demand Pin';
    } else if (upperPct >= 55 && lowerPct <= 22) {
      label = 'Shooting Star / Supply Pin';
    } else if (atr > 0 && range >= atr * 1.45 && bodyRatio >= 0.58) {
      label = isBull ? 'Bullish Expansion Thrust' : 'Bearish Expansion Thrust';
    } else if (bodyRatio >= 0.72) {
      label = isBull ? 'Strong Bullish Marubozu' : 'Strong Bearish Marubozu';
    }
  }

  return {
    isBull,
    range,
    body,
    bodyPct: Math.round(bodyRatio * 100),
    upperPct,
    lowerPct,
    atrRatio: atr > 0 ? range / atr : 1,
    label,
  };
}

interface FactorVote {
  name: string;
  vote: 'BUY' | 'SELL' | 'WAIT';
  detail: string;
}

interface ScannerPrediction {
  direction: 'BUY' | 'SELL' | 'WAIT';
  headline: string;
  badgeText: string;
  confidence: number;
  winProb: number;
  buyPressurePct: number;
  sellPressurePct: number;
  factors: FactorVote[];
  planType: 'CONFIRMED EXECUTION' | 'CONSOLIDATION WATCH';
  planEntry: string;
  planSl: string;
  planTp1: string;
  planTp2: string;
  planRr: string;
  rationale: string;
  positionSide: 'LONG' | 'SHORT';
  isConfirmedPosition: boolean;
  numericEntry: number;
  numericSl: number;
  numericTp1: number;
  numericTp2: number;
  riskPips: number;
  rewardPips: number;
}

interface Mt5LiveSignalRecord {
  id: string;
  side: 'LONG' | 'SHORT';
  entry: number;
  sl: number;
  tp1: number;
  tp2: number;
  status: 'ACTIVE' | 'HIT TP1 ✅' | 'HIT TP2 🔥' | 'HIT SL ❌';
  openedAt: number;
}

function parseNumericPrice(val?: string): number | null {
  if (!val) return null;
  const cleaned = val.replace(/,/g, '').replace(/[^0-9.-]/g, ' ').trim().split(/\s+/)[0];
  if (!cleaned) return null;
  const num = Number(cleaned);
  return Number.isFinite(num) && num > 0 ? num : null;
}

function computeScannerPrediction(
  windowCandles: Mt5OhlcCandle[],
  params: {
    tfLabel: string;
    decimals: number;
    pipUnit: number;
    atr: number;
    action: string;
    confidence?: number;
    winProbability?: number;
    rsi14?: number;
    htfBias?: 'BUY' | 'SELL' | 'NEUTRAL';
    mtfAligned?: boolean;
    marketStructure?: string;
    trendlineStatus?: string;
    supportLevel?: number;
    resistanceLevel?: number;
    candlestickPattern?: string;
    entryReadiness?: string;
    entry?: string;
    sl?: string;
    tp1?: string;
    tp2?: string;
    rrRatio?: string;
    pendingBuyTrigger?: number;
    pendingSellTrigger?: number;
  }
): ScannerPrediction | null {
  const n = windowCandles.length;
  if (n < 4) return null;

  const closes = windowCandles.map((c) => c.c);
  const highs = windowCandles.map((c) => c.h);
  const lows = windowCandles.map((c) => c.l);
  const lastCandle = windowCandles[n - 1];
  const prevCandle = windowCandles[n - 2];
  const latestPrice = lastCandle.c;

  // 1. Structure vote
  const split = Math.max(2, Math.floor(n / 2));
  const earlyHigh = Math.max(...highs.slice(0, split));
  const earlyLow = Math.min(...lows.slice(0, split));
  const recentHigh = Math.max(...highs.slice(split));
  const recentLow = Math.min(...lows.slice(split));

  let structureVote: 'BUY' | 'SELL' | 'WAIT' = 'WAIT';
  let structureDetail = 'Range Box';
  if (params.marketStructure) {
    if (params.marketStructure.includes('UPTREND')) {
      structureVote = 'BUY';
      structureDetail = 'HH + HL Uptrend';
    } else if (params.marketStructure.includes('DOWNTREND')) {
      structureVote = 'SELL';
      structureDetail = 'LH + LL Downtrend';
    } else {
      structureVote = 'WAIT';
      structureDetail = 'Sideways Box';
    }
  } else if (recentHigh > earlyHigh && recentLow >= earlyLow) {
    structureVote = 'BUY';
    structureDetail = 'Higher High + HL';
  } else if (recentLow < earlyLow && recentHigh <= earlyHigh) {
    structureVote = 'SELL';
    structureDetail = 'Lower High + LL';
  }

  // 2. EMA(9) vs EMA(21) momentum vote
  const ema9 = calcEma(closes, 9);
  const ema21 = calcEma(closes, Math.min(21, n));
  let emaVote: 'BUY' | 'SELL' | 'WAIT' = 'WAIT';
  let emaDetail = 'Flat Cross';
  if (ema9 > ema21 && latestPrice >= ema21) {
    emaVote = 'BUY';
    emaDetail = latestPrice > ema9 ? 'EMA 9>21 Bullish' : 'Pullback to EMA9';
  } else if (ema9 < ema21 && latestPrice <= ema21) {
    emaVote = 'SELL';
    emaDetail = latestPrice < ema9 ? 'EMA 9<21 Bearish' : 'Rally to EMA9';
  }

  // 3. RSI(14) momentum vote (NEVER invert trend into counter-trend signal)
  const computedRsi = typeof params.rsi14 === 'number' ? params.rsi14 : calcRsi(closes, 14);
  let rsiVote: 'BUY' | 'SELL' | 'WAIT' = 'WAIT';
  let rsiDetail = `RSI ${Math.round(computedRsi)}`;
  if (computedRsi >= 52 && computedRsi <= 72) {
    rsiVote = 'BUY';
    rsiDetail = `RSI ${Math.round(computedRsi)} Bull Zone`;
  } else if (computedRsi <= 48 && computedRsi >= 28) {
    rsiVote = 'SELL';
    rsiDetail = `RSI ${Math.round(computedRsi)} Bear Zone`;
  } else if (computedRsi > 72) {
    rsiVote = 'WAIT';
    rsiDetail = `RSI ${Math.round(computedRsi)} Stretched High (Wait Pullback)`;
  } else if (computedRsi < 28) {
    rsiVote = 'WAIT';
    rsiDetail = `RSI ${Math.round(computedRsi)} Stretched Low (Wait Rally)`;
  }

  // 4. Support / Resistance & Trendline Reaction vote
  const sup = params.supportLevel && params.supportLevel > 0 ? params.supportLevel : Math.min(...lows);
  const res = params.resistanceLevel && params.resistanceLevel > 0 ? params.resistanceLevel : Math.max(...highs);
  const boxSpan = Math.max(res - sup, 1e-9);
  const posPct = ((latestPrice - sup) / boxSpan) * 100;

  let zoneVote: 'BUY' | 'SELL' | 'WAIT' = 'WAIT';
  let zoneDetail = `Mid-Zone (${Math.round(posPct)}%)`;
  if (params.trendlineStatus?.includes('BULLISH TRENDLINE') && !params.trendlineStatus?.includes('Extended')) {
    zoneVote = 'BUY';
    zoneDetail = 'Bull Trendline Zone';
  } else if (params.trendlineStatus?.includes('BEARISH TRENDLINE') && !params.trendlineStatus?.includes('Extended')) {
    zoneVote = 'SELL';
    zoneDetail = 'Bear Trendline Zone';
  } else if (posPct <= 34 && structureVote !== 'SELL') {
    zoneVote = 'BUY';
    zoneDetail = `Near Support (${Math.round(posPct)}%)`;
  } else if (posPct >= 66 && structureVote !== 'BUY') {
    zoneVote = 'SELL';
    zoneDetail = `Near Resistance (${Math.round(posPct)}%)`;
  }

  // 5. Recent 6-candle body pressure & active candle pattern
  const recentBars = windowCandles.slice(-Math.min(6, n));
  let buyForce = 0;
  let sellForce = 0;
  for (const bar of recentBars) {
    const rng = Math.max(bar.h - bar.l, 1e-9);
    const body = bar.c - bar.o;
    const lowerWick = Math.min(bar.o, bar.c) - bar.l;
    const upperWick = bar.h - Math.max(bar.o, bar.c);
    if (body >= 0) buyForce += Math.abs(body) / rng + (lowerWick / rng) * 0.55;
    else sellForce += Math.abs(body) / rng + (upperWick / rng) * 0.55;
  }
  const lastMeta = classifySingleCandle(lastCandle, prevCandle, params.atr);
  let candleVote: 'BUY' | 'SELL' | 'WAIT' = 'WAIT';
  const candleDetail = params.candlestickPattern || lastMeta.label;
  if (candleDetail.toLowerCase().includes('bullish') || candleDetail.toLowerCase().includes('hammer') || buyForce > sellForce * 1.25) {
    candleVote = 'BUY';
  } else if (candleDetail.toLowerCase().includes('bearish') || candleDetail.toLowerCase().includes('shooting') || sellForce > buyForce * 1.25) {
    candleVote = 'SELL';
  }

  const weights: Array<{ vote: 'BUY' | 'SELL' | 'WAIT'; w: number }> = [
    { vote: structureVote, w: 28 },
    { vote: emaVote, w: 22 },
    { vote: rsiVote, w: 14 },
    { vote: zoneVote, w: 20 },
    { vote: candleVote, w: 16 },
  ];

  let buyPoints = 0;
  let sellPoints = 0;
  for (const item of weights) {
    if (item.vote === 'BUY') buyPoints += item.w;
    else if (item.vote === 'SELL') sellPoints += item.w;
    else {
      buyPoints += item.w * 0.35;
      sellPoints += item.w * 0.35;
    }
  }
  if (params.htfBias === 'BUY') buyPoints += 12;
  else if (params.htfBias === 'SELL') sellPoints += 12;

  const totalPts = Math.max(1, buyPoints + sellPoints);
  const buyPressurePct = Math.round((buyPoints / totalPts) * 100);
  const sellPressurePct = 100 - buyPressurePct;

  // Strictly obey verified quantitative engine action (never fabricate BUY/SELL during WAIT/NEUTRAL)
  const isConfirmedBuy = params.action === 'STRONG BUY ↑';
  const isConfirmedSell = params.action === 'STRONG SELL ↓';
  let direction: 'BUY' | 'SELL' | 'WAIT' = 'WAIT';
  let planType: ScannerPrediction['planType'] = 'CONSOLIDATION WATCH';
  let headline = `WAIT — NO TRADE (CAPITAL PROTECTED)`;
  let badgeText = `CHOP / COUNTER-TREND BLOCKED`;
  let computedConf = typeof params.confidence === 'number' ? params.confidence : 52;

  if (isConfirmedBuy) {
    direction = 'BUY';
    planType = 'CONFIRMED EXECUTION';
    headline = `STRONG BUY ↑ CONFIRMED`;
    badgeText = `4-PILLAR LONG ENTRY`;
    computedConf = Math.max(68, params.confidence ?? 78);
  } else if (isConfirmedSell) {
    direction = 'SELL';
    planType = 'CONFIRMED EXECUTION';
    headline = `STRONG SELL ↓ CONFIRMED`;
    badgeText = `4-PILLAR SHORT ENTRY`;
    computedConf = Math.max(68, params.confidence ?? 78);
  } else {
    computedConf = Math.min(64.5, typeof params.confidence === 'number' ? params.confidence : 52);
  }

  const winProb =
    typeof params.winProbability === 'number' && params.winProbability > 0
      ? params.winProbability
      : direction === 'WAIT'
        ? 48
        : 66;

  const safePip = params.pipUnit > 0 ? params.pipUnit : 0.01;
  const safeAtr = Math.max(params.atr || (res - sup) * 0.25, safePip * 6);
  const riskDist = Math.max(safeAtr * 1.65, safePip * 8);

  let planEntry = formatPriceVal(latestPrice, params.decimals);
  let planSl = '—';
  let planTp1 = '—';
  let planTp2 = '—';
  const planRr = params.rrRatio || '1:2.5';

  let positionSide: 'LONG' | 'SHORT' = direction === 'SELL' ? 'SHORT' : direction === 'BUY' ? 'LONG' : buyPressurePct >= sellPressurePct ? 'LONG' : 'SHORT';
  let isConfirmedPosition = false;
  let numericEntry = latestPrice;
  let numericSl = latestPrice - riskDist;
  let numericTp1 = latestPrice + riskDist * 1.5;
  let numericTp2 = latestPrice + riskDist * 2.5;

  const hasValidSignalLevels =
    (isConfirmedBuy || isConfirmedSell) &&
    params.entry &&
    params.sl &&
    params.tp1 &&
    !params.entry.includes('WAIT') &&
    params.entry !== 'CLOSED' &&
    params.sl !== '—';

  const parsedEntry = hasValidSignalLevels ? parseNumericPrice(params.entry) : null;
  const parsedSl = hasValidSignalLevels ? parseNumericPrice(params.sl) : null;
  const parsedTp1 = hasValidSignalLevels ? parseNumericPrice(params.tp1) : null;
  const parsedTp2 = hasValidSignalLevels ? parseNumericPrice(params.tp2) : null;

  if (hasValidSignalLevels && parsedEntry && parsedSl && parsedTp1) {
    planEntry = params.entry!;
    planSl = params.sl!;
    planTp1 = params.tp1!;
    planTp2 = params.tp2 || params.tp1!;
    numericEntry = parsedEntry;
    numericSl = parsedSl;
    numericTp1 = parsedTp1;
    numericTp2 = parsedTp2 || parsedTp1;
    positionSide = direction === 'SELL' ? 'SHORT' : 'LONG';
    isConfirmedPosition = true;
  } else if (direction === 'BUY') {
    const slPrice = Math.min(latestPrice - riskDist, sup - safeAtr * 0.45);
    const actualRisk = Math.max(latestPrice - slPrice, safePip * 4);
    planEntry = formatPriceVal(latestPrice, params.decimals);
    planSl = formatPriceVal(slPrice, params.decimals);
    planTp1 = formatPriceVal(latestPrice + actualRisk * 1.5, params.decimals);
    planTp2 = formatPriceVal(latestPrice + actualRisk * 2.5, params.decimals);
    positionSide = 'LONG';
    isConfirmedPosition = true;
    numericEntry = latestPrice;
    numericSl = slPrice;
    numericTp1 = latestPrice + actualRisk * 1.5;
    numericTp2 = latestPrice + actualRisk * 2.5;
  } else if (direction === 'SELL') {
    const slPrice = Math.max(latestPrice + riskDist, res + safeAtr * 0.45);
    const actualRisk = Math.max(slPrice - latestPrice, safePip * 4);
    planEntry = formatPriceVal(latestPrice, params.decimals);
    planSl = formatPriceVal(slPrice, params.decimals);
    planTp1 = formatPriceVal(latestPrice - actualRisk * 1.5, params.decimals);
    planTp2 = formatPriceVal(latestPrice - actualRisk * 2.5, params.decimals);
    positionSide = 'SHORT';
    isConfirmedPosition = true;
    numericEntry = latestPrice;
    numericSl = slPrice;
    numericTp1 = latestPrice - actualRisk * 1.5;
    numericTp2 = latestPrice - actualRisk * 2.5;
  } else {
    const buyBrk = params.pendingBuyTrigger && params.pendingBuyTrigger > 0 ? params.pendingBuyTrigger : res;
    const sellBrk = params.pendingSellTrigger && params.pendingSellTrigger > 0 ? params.pendingSellTrigger : sup;
    planEntry = `Buy > ${formatPriceVal(buyBrk, params.decimals)} | Sell < ${formatPriceVal(sellBrk, params.decimals)}`;
    planSl = `Stand Aside`;
    planTp1 = `1:1.5 Breakout`;
    planTp2 = `1:2.5 Target`;
    isConfirmedPosition = false;
  }

  const riskPips = Math.max(1, Math.round(Math.abs(numericEntry - numericSl) / safePip));
  const rewardPips = Math.max(2, Math.round(Math.abs(numericTp2 - numericEntry) / safePip));

  const buyVotes = [structureVote, emaVote, rsiVote, zoneVote, candleVote].filter((v) => v === 'BUY').length;
  const sellVotes = [structureVote, emaVote, rsiVote, zoneVote, candleVote].filter((v) => v === 'SELL').length;

  let rationale = '';
  if (direction === 'BUY') {
    rationale = `${buyVotes}/5 ${params.tfLabel} pillars + HTF lock confirm BUY (${buyPressurePct}% buyer flow). ${structureDetail}, ${emaDetail}, SL protected beyond Support (${planSl}), targeting TP1 ${planTp1} (1:1.5) and TP2 ${planTp2} (1:2.5).`;
  } else if (direction === 'SELL') {
    rationale = `${sellVotes}/5 ${params.tfLabel} pillars + HTF lock confirm SELL (${sellPressurePct}% seller flow). ${structureDetail}, ${emaDetail}, SL protected beyond Resistance (${planSl}), targeting TP1 ${planTp1} (1:1.5) and TP2 ${planTp2} (1:2.5).`;
  } else {
    rationale = `Chop Shield / HTF Filter active (${buyPressurePct}% Buy / ${sellPressurePct}% Sell inside ${formatPriceVal(sup, params.decimals)}–${formatPriceVal(res, params.decimals)}). Do NOT enter random trades here — wait for clean ${params.tfLabel} breakout close.`;
  }

  return {
    direction,
    headline,
    badgeText,
    confidence: computedConf,
    winProb,
    buyPressurePct,
    sellPressurePct,
    factors: [
      { name: 'Structure', vote: structureVote, detail: structureDetail },
      { name: 'EMA 9/21', vote: emaVote, detail: emaDetail },
      { name: 'RSI(14)', vote: rsiVote, detail: rsiDetail },
      { name: 'S&R / Line', vote: zoneVote, detail: zoneDetail },
      { name: 'Candles', vote: candleVote, detail: candleDetail },
    ],
    planType,
    planEntry,
    planSl,
    planTp1,
    planTp2,
    planRr,
    rationale,
    positionSide,
    isConfirmedPosition,
    numericEntry,
    numericSl,
    numericTp1,
    numericTp2,
    riskPips,
    rewardPips,
  };
}

export const Mt5ChartMovingScanner: React.FC<Mt5ChartMovingScannerProps> = ({
  children,
  symbol,
  displaySymbol,
  timeframe,
  decimals,
  pipUnit,
  livePrice,
  candles,
  isMarketOpen,
  theme,
  action,
  confidence,
  winProbability,
  rsi14,
  htfBias,
  mtfAligned,
  marketStructure,
  trendlineStatus,
  trendlineLevel,
  supportLevel,
  resistanceLevel,
  candlestickPattern,
  srZoneStatus,
  entryReadiness,
  atrValue,
  entry,
  sl,
  tp1,
  tp2,
  rrRatio,
  pendingBuyTrigger,
  pendingSellTrigger,
  lastAnalyzedAt,
  onUpdateAnalysis,
}) => {
  const isLight = theme === 'light';
  const tfLabel = TF_LABEL_MAP[timeframe] || timeframe;

  const [chartViewMode, setChartViewMode] = useState<'pro_position' | 'tradingview'>('pro_position');
  const [showPositionTool, setShowPositionTool] = useState<boolean>(true);
  const [inspectedIdx, setInspectedIdx] = useState<number | null>(null);
  const [signalLedger, setSignalLedger] = useState<Record<string, Mt5LiveSignalRecord[]>>({});
  const [countdownSec, setCountdownSec] = useState<number>(() => {
    const period = TF_SECONDS_MAP[timeframe] || 900;
    const nowSec = Math.floor(Date.now() / 1000);
    return period - (nowSec % period);
  });

  const pairTfKey = `${symbol}|${timeframe}`;
  const lastSymbolTfRef = useRef<string>(pairTfKey);
  const lastIssuedSigRef = useRef<string>('');

  useEffect(() => {
    if (lastSymbolTfRef.current !== pairTfKey) {
      lastSymbolTfRef.current = pairTfKey;
      lastIssuedSigRef.current = '';
      setInspectedIdx(null);
    }
  }, [pairTfKey]);

  // Live timeframe candle close countdown
  useEffect(() => {
    const updateCountdown = () => {
      const period = TF_SECONDS_MAP[timeframe] || 900;
      const nowSec = Math.floor(Date.now() / 1000);
      setCountdownSec(period - (nowSec % period));
    };
    updateCountdown();
    const timer = setInterval(updateCountdown, 1000);
    return () => clearInterval(timer);
  }, [timeframe]);

  // Merge livePrice into rightmost candle
  const syncedCandles = useMemo<Mt5OhlcCandle[]>(() => {
    if (!candles || candles.length === 0) return [];
    const cloned = candles.slice(-48);
    if (livePrice > 0 && cloned.length > 0) {
      const last = cloned[cloned.length - 1];
      cloned[cloned.length - 1] = {
        ...last,
        c: livePrice,
        h: Math.max(last.h, livePrice),
        l: Math.min(last.l, livePrice),
      };
    }
    return cloned;
  }, [candles, livePrice]);

  const closesArr = useMemo(() => syncedCandles.map((c) => c.c), [syncedCandles]);
  const ema9Series = useMemo(() => calcEmaSeries(closesArr, 9), [closesArr]);
  const ema21Series = useMemo(() => calcEmaSeries(closesArr, 21), [closesArr]);
  const ema50Series = useMemo(() => calcEmaSeries(closesArr, 50), [closesArr]);

  // Movement Analytics across visible real candles
  const movementAnalytics = useMemo(() => {
    const n = syncedCandles.length;
    if (n === 0) return null;

    const trList: number[] = [];
    for (let i = 0; i < n; i++) {
      const c = syncedCandles[i];
      const prevC = i > 0 ? syncedCandles[i - 1].c : c.o;
      trList.push(Math.max(c.h - c.l, Math.abs(c.h - prevC), Math.abs(c.l - prevC)));
    }
    const atrSlice = trList.slice(-14);
    const computedAtr = atrValue && atrValue > 0 ? atrValue : atrSlice.reduce((a, b) => a + b, 0) / Math.max(1, atrSlice.length);

    let bullCount = 0;
    let bearCount = 0;
    let sumBodyPct = 0;
    let sumUpperPct = 0;
    let sumLowerPct = 0;

    const recentStart = Math.max(0, n - 20);
    let recentBull = 0;
    let recentBear = 0;

    for (let i = 0; i < n; i++) {
      const c = syncedCandles[i];
      const range = Math.max(c.h - c.l, 1e-9);
      const body = Math.abs(c.c - c.o);
      const upper = c.h - Math.max(c.o, c.c);
      const lower = Math.min(c.o, c.c) - c.l;
      const isBull = c.c >= c.o;

      if (isBull) bullCount++;
      else bearCount++;

      if (i >= recentStart) {
        if (isBull) recentBull++;
        else recentBear++;
      }

      sumBodyPct += (body / range) * 100;
      sumUpperPct += (upper / range) * 100;
      sumLowerPct += (lower / range) * 100;
    }

    const lastIsBull = syncedCandles[n - 1].c >= syncedCandles[n - 1].o;
    let streakCount = 0;
    for (let i = n - 1; i >= 0; i--) {
      if ((syncedCandles[i].c >= syncedCandles[i].o) === lastIsBull) streakCount++;
      else break;
    }

    const avgBodyPct = Math.round(sumBodyPct / n);
    const avgUpperWickPct = Math.round(sumUpperPct / n);
    const avgLowerWickPct = Math.round(sumLowerPct / n);

    const lastBar = syncedCandles[n - 1];
    const prevBar = n > 1 ? syncedCandles[n - 2] : undefined;
    const lastMeta = classifySingleCandle(lastBar, prevBar, computedAtr);
    const bar5Ref = syncedCandles[Math.max(0, n - 6)];
    const bar20Ref = syncedCandles[Math.max(0, n - 21)];

    const safePip = pipUnit > 0 ? pipUnit : 0.01;
    const move5Pips = Number(((lastBar.c - bar5Ref.o) / safePip).toFixed(1));
    const move20Pips = Number(((lastBar.c - bar20Ref.o) / safePip).toFixed(1));
    const liveBodyPips = Number(((lastBar.c - lastBar.o) / safePip).toFixed(1));
    const liveSpreadPips = Number(((lastBar.h - lastBar.l) / safePip).toFixed(1));

    const speedLabel =
      lastMeta.atrRatio >= 1.45
        ? `Expanding Impulse (${lastMeta.atrRatio.toFixed(1)}x ATR)`
        : lastMeta.atrRatio <= 0.6
          ? `Tight Compression (${lastMeta.atrRatio.toFixed(1)}x ATR)`
          : `Normal Flow (${lastMeta.atrRatio.toFixed(1)}x ATR)`;

    const wickBiasLabel =
      avgLowerWickPct >= avgUpperWickPct + 6
        ? `Buyer Demand Absorption (${avgLowerWickPct}% lower wicks)`
        : avgUpperWickPct >= avgLowerWickPct + 6
          ? `Seller Rejection Overhead (${avgUpperWickPct}% upper wicks)`
          : 'Balanced Two-Way Wicks';

    let narrative = '';
    const isRange = marketStructure?.includes('CONSOLIDATION');
    const isUptrend = marketStructure?.includes('UPTREND');
    const isDowntrend = marketStructure?.includes('DOWNTREND');

    if (isRange) {
      narrative = `On ${tfLabel}, price is consolidating inside a sideways range (${recentBull} bull / ${recentBear} bear in last ${Math.min(20, n)} bars). Stand aside until a clean breakout closes outside S&R.`;
    } else if (isUptrend) {
      narrative = `On ${tfLabel}, buyers hold structure (HH + HL) with ${recentBull} bullish vs ${recentBear} bearish bars (${move5Pips >= 0 ? '+' : ''}${move5Pips} pips in 5 bars).`;
    } else if (isDowntrend) {
      narrative = `On ${tfLabel}, sellers hold structure (LH + LL) with ${recentBear} bearish vs ${recentBull} bullish bars (${move5Pips >= 0 ? '+' : ''}${move5Pips} pips in 5 bars).`;
    } else {
      narrative = `On ${tfLabel}, ${n} live candles mapped (${bullCount} bull / ${bearCount} bear) averaging ${avgBodyPct}% body fill.`;
    }

    return {
      n,
      computedAtr,
      bullCount,
      bearCount,
      recentBull,
      recentBear,
      streakCount,
      streakDir: lastIsBull ? 'Bullish' : 'Bearish',
      avgBodyPct,
      avgUpperWickPct,
      avgLowerWickPct,
      move5Pips,
      move20Pips,
      liveBodyPips,
      liveSpreadPips,
      speedLabel,
      wickBiasLabel,
      lastMeta,
      narrative,
    };
  }, [syncedCandles, atrValue, pipUnit, marketStructure, tfLabel]);

  const activePred = useMemo(() => {
    if (!movementAnalytics || syncedCandles.length < 4) return null;
    return computeScannerPrediction(syncedCandles, {
      tfLabel,
      decimals,
      pipUnit,
      atr: movementAnalytics.computedAtr,
      action,
      confidence,
      winProbability,
      rsi14,
      htfBias,
      mtfAligned,
      marketStructure,
      trendlineStatus,
      supportLevel,
      resistanceLevel,
      candlestickPattern,
      entryReadiness,
      entry,
      sl,
      tp1,
      tp2,
      rrRatio,
      pendingBuyTrigger,
      pendingSellTrigger,
    });
  }, [
    movementAnalytics,
    syncedCandles,
    tfLabel,
    decimals,
    pipUnit,
    action,
    confidence,
    winProbability,
    rsi14,
    htfBias,
    mtfAligned,
    marketStructure,
    trendlineStatus,
    supportLevel,
    resistanceLevel,
    candlestickPattern,
    entryReadiness,
    entry,
    sl,
    tp1,
    tp2,
    rrRatio,
    pendingBuyTrigger,
    pendingSellTrigger,
  ]);

  // Real-time Signal Ledger tracking confirmed MT5 predictions against incoming live price
  useEffect(() => {
    if (!(livePrice > 0)) return;
    setSignalLedger((prev) => {
      const list = prev[pairTfKey];
      if (!list || list.length === 0) return prev;
      let changed = false;
      const updated = list.map((rec) => {
        if (rec.status === 'HIT TP2 🔥' || rec.status === 'HIT SL ❌') return rec;
        if (rec.side === 'LONG') {
          if (livePrice >= rec.tp2) {
            changed = true;
            return { ...rec, status: 'HIT TP2 🔥' as const };
          }
          if (livePrice >= rec.tp1 && rec.status === 'ACTIVE') {
            changed = true;
            return { ...rec, status: 'HIT TP1 ✅' as const };
          }
          if (livePrice <= rec.sl && rec.status === 'ACTIVE') {
            changed = true;
            return { ...rec, status: 'HIT SL ❌' as const };
          }
        } else {
          if (livePrice <= rec.tp2) {
            changed = true;
            return { ...rec, status: 'HIT TP2 🔥' as const };
          }
          if (livePrice <= rec.tp1 && rec.status === 'ACTIVE') {
            changed = true;
            return { ...rec, status: 'HIT TP1 ✅' as const };
          }
          if (livePrice >= rec.sl && rec.status === 'ACTIVE') {
            changed = true;
            return { ...rec, status: 'HIT SL ❌' as const };
          }
        }
        return rec;
      });
      return changed ? { ...prev, [pairTfKey]: updated } : prev;
    });
  }, [livePrice, pairTfKey]);

  useEffect(() => {
    if (!activePred || !activePred.isConfirmedPosition || !isMarketOpen) return;
    const atrTol = Math.max((movementAnalytics?.computedAtr || pipUnit * 5) * 0.4, pipUnit * 2);
    const bucket = Math.round(activePred.numericEntry / atrTol);
    const sigKey = `${pairTfKey}|${activePred.positionSide}|${bucket}`;
    if (lastIssuedSigRef.current === sigKey) return;

    setSignalLedger((prev) => {
      const existing = prev[pairTfKey] || [];
      if (existing.some((r) => r.status === 'ACTIVE' && r.side === activePred.positionSide)) {
        return prev;
      }
      lastIssuedSigRef.current = sigKey;
      const item: Mt5LiveSignalRecord = {
        id: `${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        side: activePred.positionSide,
        entry: activePred.numericEntry,
        sl: activePred.numericSl,
        tp1: activePred.numericTp1,
        tp2: activePred.numericTp2,
        status: 'ACTIVE',
        openedAt: Date.now(),
      };
      return { ...prev, [pairTfKey]: [item, ...existing].slice(0, 8) };
    });
  }, [activePred, isMarketOpen, movementAnalytics?.computedAtr, pairTfKey, pipUnit]);

  const currentLedger = signalLedger[pairTfKey] || [];
  const activeTrackedSignal = currentLedger.find((r) => r.status === 'ACTIVE') || null;
  const ledgerWins = currentLedger.filter((r) => r.status === 'HIT TP1 ✅' || r.status === 'HIT TP2 🔥').length;
  const ledgerLosses = currentLedger.filter((r) => r.status === 'HIT SL ❌').length;
  const ledgerClosed = ledgerWins + ledgerLosses;

  const predAccent =
    activePred?.direction === 'BUY'
      ? '#10b981'
      : activePred?.direction === 'SELL'
        ? '#ef4444'
        : '#f59e0b';

  // Bounds include candles, S&R, and active Position Entry/SL/TP1/TP2 so chart coordinates align 1:1 with price
  const chartBounds = useMemo(() => {
    if (syncedCandles.length === 0) return { minP: 0, maxP: 1, span: 1 };
    let minP = Infinity;
    let maxP = -Infinity;
    for (const c of syncedCandles) {
      if (c.l < minP) minP = c.l;
      if (c.h > maxP) maxP = c.h;
    }
    const baseSpan = Math.max(maxP - minP, 1e-9);
    if (supportLevel && supportLevel > 0 && Math.abs(supportLevel - minP) < baseSpan * 1.6) {
      minP = Math.min(minP, supportLevel);
    }
    if (resistanceLevel && resistanceLevel > 0 && Math.abs(resistanceLevel - maxP) < baseSpan * 1.6) {
      maxP = Math.max(maxP, resistanceLevel);
    }
    if (showPositionTool && activePred && activePred.isConfirmedPosition) {
      for (const lv of [activePred.numericEntry, activePred.numericSl, activePred.numericTp1, activePred.numericTp2]) {
        if (lv > 0 && Math.abs(lv - activePred.numericEntry) <= baseSpan * 2.5) {
          minP = Math.min(minP, lv);
          maxP = Math.max(maxP, lv);
        }
      }
    }
    const pad = Math.max((maxP - minP) * 0.09, 1e-6);
    minP -= pad;
    maxP += pad;
    return { minP, maxP, span: Math.max(maxP - minP, 1e-9) };
  }, [syncedCandles, supportLevel, resistanceLevel, showPositionTool, activePred]);

  const activeBarIdx =
    inspectedIdx !== null && inspectedIdx < syncedCandles.length
      ? inspectedIdx
      : Math.max(0, syncedCandles.length - 1);
  const inspectedCandle = syncedCandles[activeBarIdx];
  const inspectedPrev = activeBarIdx > 0 ? syncedCandles[activeBarIdx - 1] : undefined;
  const inspectedMeta = useMemo(() => {
    if (!inspectedCandle || !movementAnalytics) return null;
    return classifySingleCandle(inspectedCandle, inspectedPrev, movementAnalytics.computedAtr);
  }, [inspectedCandle, inspectedPrev, movementAnalytics]);

  const panelBg = isLight ? '#ffffff' : '#0b111e';
  const panelBorder = isLight ? '#cbd5e1' : '#1e2c48';
  const subSurfaceBg = isLight ? '#f8fafc' : '#101829';
  const textPrimary = isLight ? '#0f172a' : '#f1f5f9';
  const textMuted = isLight ? '#475569' : '#94a3b8';
  const accentColor = isLight ? '#0284c7' : '#00ffcc';

  const safePip = pipUnit > 0 ? pipUnit : 0.01;
  const livePosOffsetPips =
    activePred && activePred.isConfirmedPosition && livePrice > 0
      ? Math.round(((livePrice - activePred.numericEntry) / safePip) * (activePred.positionSide === 'LONG' ? 1 : -1))
      : 0;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 0 }}>
      {/* PRO TERMINAL TOP CONTROL BAR */}
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          flexWrap: 'wrap',
          gap: 8,
          padding: '8px 14px',
          background: isLight ? '#f1f5f9' : '#090e19',
          borderLeft: `1px solid ${panelBorder}`,
          borderRight: `1px solid ${panelBorder}`,
          borderTop: `1px solid ${panelBorder}`,
          fontSize: 11,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <span
            style={{
              color: accentColor,
              fontWeight: 800,
              letterSpacing: '0.4px',
              textTransform: 'uppercase',
              whiteSpace: 'nowrap',
            }}
          >
            LIVE PRO CHART + POSITION ({tfLabel})
          </span>

          {activePred && (
            <span
              style={{
                color: predAccent,
                background:
                  activePred.direction === 'BUY'
                    ? 'rgba(16, 185, 129, 0.14)'
                    : activePred.direction === 'SELL'
                      ? 'rgba(239, 68, 68, 0.14)'
                      : 'rgba(245, 158, 11, 0.14)',
                border: `1px solid ${predAccent}`,
                padding: '2px 8px',
                borderRadius: 4,
                fontWeight: 800,
                fontVariantNumeric: 'tabular-nums',
                whiteSpace: 'nowrap',
              }}
            >
              {activePred.direction === 'BUY'
                ? `▲ LONG ${activePred.confidence}%`
                : activePred.direction === 'SELL'
                  ? `▼ SHORT ${activePred.confidence}%`
                  : `⚖️ WAIT • CHOP SHIELD (${activePred.confidence}%)`}
            </span>
          )}

          {ledgerClosed > 0 && (
            <span
              style={{
                color: textPrimary,
                background: isLight ? '#e2e8f0' : '#162238',
                padding: '2px 8px',
                borderRadius: 4,
                fontWeight: 700,
                whiteSpace: 'nowrap',
              }}
            >
              Session: <b style={{ color: '#10b981' }}>{ledgerWins}W</b> /{' '}
              <b style={{ color: '#ef4444' }}>{ledgerLosses}L</b> (
              {Math.round((ledgerWins / ledgerClosed) * 100)}%)
            </span>
          )}

          <span style={{ color: textMuted, fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' }}>
            Next {tfLabel} Close: <b style={{ color: textPrimary }}>{formatCountdown(countdownSec)}</b>
          </span>

          {!isMarketOpen && (
            <span style={{ color: '#f59e0b', fontWeight: 700, whiteSpace: 'nowrap' }}>
              Market Closed (Weekend)
            </span>
          )}
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
          {/* Mode Toggle: Real Price-Locked Pro Chart vs TradingView External Widget */}
          <div style={{ display: 'flex', borderRadius: 5, overflow: 'hidden', border: `1px solid ${panelBorder}` }}>
            <button
              type="button"
              onClick={() => setChartViewMode('pro_position')}
              style={{
                background: chartViewMode === 'pro_position' ? (isLight ? '#0284c7' : '#00ffcc') : subSurfaceBg,
                color: chartViewMode === 'pro_position' ? (isLight ? '#ffffff' : '#070b14') : textMuted,
                border: 'none',
                fontSize: 11,
                fontWeight: 800,
                padding: '4px 10px',
                cursor: 'pointer',
                margin: 0,
              }}
            >
              📈 Live Long/Short Chart
            </button>
            <button
              type="button"
              onClick={() => setChartViewMode('tradingview')}
              style={{
                background: chartViewMode === 'tradingview' ? (isLight ? '#0284c7' : '#00ffcc') : subSurfaceBg,
                color: chartViewMode === 'tradingview' ? (isLight ? '#ffffff' : '#070b14') : textMuted,
                border: 'none',
                borderLeft: `1px solid ${panelBorder}`,
                fontSize: 11,
                fontWeight: 800,
                padding: '4px 10px',
                cursor: 'pointer',
                margin: 0,
              }}
            >
              🌐 TradingView Widget
            </button>
          </div>

          {chartViewMode === 'pro_position' && (
            <button
              type="button"
              onClick={() => setShowPositionTool((v) => !v)}
              style={{
                background: showPositionTool ? (isLight ? '#0284c7' : 'rgba(16, 185, 129, 0.18)') : subSurfaceBg,
                color: showPositionTool ? (isLight ? '#ffffff' : '#10b981') : textMuted,
                border: `1px solid ${showPositionTool ? '#10b981' : panelBorder}`,
                fontSize: 11,
                fontWeight: 700,
                padding: '4px 9px',
                borderRadius: 5,
                cursor: 'pointer',
                margin: 0,
              }}
            >
              {showPositionTool ? '📐 Position ON' : '📐 Position OFF'}
            </button>
          )}

          {onUpdateAnalysis && (
            <button
              type="button"
              onClick={onUpdateAnalysis}
              style={{
                background: isLight ? '#0284c7' : 'rgba(0, 255, 204, 0.16)',
                color: isLight ? '#ffffff' : '#00ffcc',
                border: `1px solid ${accentColor}`,
                fontSize: 11,
                fontWeight: 800,
                padding: '4px 9px',
                borderRadius: 5,
                cursor: 'pointer',
                margin: 0,
              }}
            >
              🔄 Update Analysis
            </button>
          )}

          {lastAnalyzedAt && lastAnalyzedAt > 0 && (
            <span style={{ color: textMuted, fontSize: 10.5, fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' }}>
              {new Date(lastAnalyzedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })}
            </span>
          )}
        </div>
      </div>

      {/* MAIN CHART AREA (480px): REAL PRICE-LOCKED PRO CHART DEFAULT OR CLEAN TRADINGVIEW WIDGET */}
      <div
        style={{
          position: 'relative',
          width: '100%',
          minHeight: 480,
          background: panelBg,
          borderLeft: `1px solid ${panelBorder}`,
          borderRight: `1px solid ${panelBorder}`,
        }}
      >
        {/* Keep #tvchart mounted so TradingView widget doesn't lose state on tab switches */}
        <div style={{ display: chartViewMode === 'tradingview' ? 'block' : 'none', width: '100%', height: 480 }}>
          {children}
        </div>

        {chartViewMode === 'pro_position' && (
          <div style={{ width: '100%', height: 480, display: 'flex', flexDirection: 'column' }}>
            {/* OHLC Bar Crosshair HUD */}
            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                flexWrap: 'wrap',
                gap: 8,
                padding: '5px 12px',
                background: subSurfaceBg,
                borderBottom: `1px solid ${panelBorder}`,
                fontSize: 11,
                fontVariantNumeric: 'tabular-nums',
              }}
            >
              {inspectedCandle && inspectedMeta ? (
                <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', color: textMuted }}>
                  <span style={{ color: accentColor, fontWeight: 800 }}>
                    {displaySymbol} {tfLabel} #{activeBarIdx + 1}/{syncedCandles.length}
                  </span>
                  <span>{formatTimeVal(inspectedCandle.t, timeframe)}</span>
                  <span>O <b style={{ color: textPrimary }}>{formatPriceVal(inspectedCandle.o, decimals)}</b></span>
                  <span>H <b style={{ color: textPrimary }}>{formatPriceVal(inspectedCandle.h, decimals)}</b></span>
                  <span>L <b style={{ color: textPrimary }}>{formatPriceVal(inspectedCandle.l, decimals)}</b></span>
                  <span>
                    C <b style={{ color: inspectedMeta.isBull ? '#10b981' : '#ef4444' }}>{formatPriceVal(inspectedCandle.c, decimals)}</b>
                  </span>
                  <span><b style={{ color: textPrimary }}>{inspectedMeta.label}</b></span>
                </div>
              ) : (
                <span style={{ color: textMuted }}>Loading real {displaySymbol} {tfLabel} OHLC candles...</span>
              )}

              <div style={{ display: 'flex', gap: 10, fontSize: 10.5, color: textMuted }}>
                <span><b style={{ color: '#38bdf8' }}>━</b> EMA9</span>
                <span><b style={{ color: '#f59e0b' }}>━</b> EMA21</span>
                <span><b style={{ color: '#a855f7' }}>━</b> EMA50</span>
                {activePred?.isConfirmedPosition && (
                  <span style={{ color: livePosOffsetPips >= 0 ? '#10b981' : '#ef4444', fontWeight: 800 }}>
                    Live P&amp;L: {livePosOffsetPips >= 0 ? `+${livePosOffsetPips}` : livePosOffsetPips} pips
                  </span>
                )}
              </div>
            </div>

            {/* FULL 438px INTERACTIVE SVG CANDLESTICK + TRUE Y-PRICE-LOCKED POSITION CHART */}
            <div style={{ flex: 1, position: 'relative', width: '100%' }}>
              {syncedCandles.length >= 4 ? (
                (() => {
                  const svgW = 920;
                  const svgH = 435;
                  const padTop = 20;
                  const padBot = 24;
                  const padLeft = 10;
                  const rightAxisW = 88;
                  const forwardProjW = 205;
                  const plotRight = svgW - rightAxisW;
                  const candlesRight = plotRight - forwardProjW;
                  const plotH = svgH - padTop - padBot;

                  const toY = (p: number) =>
                    Math.max(padTop, Math.min(svgH - padBot, padTop + ((chartBounds.maxP - p) / chartBounds.span) * plotH));

                  const n = syncedCandles.length;
                  const stepX = (candlesRight - padLeft) / Math.max(n, 20);
                  const candleW = Math.max(4, Math.min(12, stepX * 0.68));
                  const lastIdx = n - 1;
                  const lastX = padLeft + (lastIdx + 0.5) * stepX;

                  const yTicks = [0, 0.2, 0.4, 0.6, 0.8, 1].map((r) => chartBounds.maxP - r * chartBounds.span);
                  const ema9Pts = ema9Series.map((v, i) => `${(padLeft + (i + 0.5) * stepX).toFixed(1)},${toY(v).toFixed(1)}`).join(' ');
                  const ema21Pts = ema21Series.map((v, i) => `${(padLeft + (i + 0.5) * stepX).toFixed(1)},${toY(v).toFixed(1)}`).join(' ');
                  const ema50Pts = ema50Series.map((v, i) => `${(padLeft + (i + 0.5) * stepX).toFixed(1)},${toY(v).toFixed(1)}`).join(' ');

                  const spotPrice = livePrice > 0 ? livePrice : syncedCandles[lastIdx].c;
                  const ySpot = toY(spotPrice);

                  return (
                    <svg
                      viewBox={`0 0 ${svgW} ${svgH}`}
                      preserveAspectRatio="none"
                      style={{ width: '100%', height: '100%', display: 'block', cursor: 'crosshair' }}
                      onMouseLeave={() => setInspectedIdx(null)}
                    >
                      <defs>
                        <marker id="proPosArrowUp" markerWidth="8" markerHeight="8" refX="5.5" refY="4" orient="auto">
                          <polygon points="0 0, 8 4, 0 8" fill="#34d399" />
                        </marker>
                        <marker id="proPosArrowDown" markerWidth="8" markerHeight="8" refX="5.5" refY="4" orient="auto">
                          <polygon points="0 0, 8 4, 0 8" fill="#fb7185" />
                        </marker>
                      </defs>

                      {/* Gridlines & Right Y-Axis Price Scale */}
                      {yTicks.map((lv, idx) => {
                        const y = toY(lv);
                        return (
                          <g key={idx}>
                            <line
                              x1={padLeft}
                              x2={plotRight}
                              y1={y}
                              y2={y}
                              stroke={isLight ? '#e2e8f0' : '#162238'}
                              strokeWidth="1"
                            />
                            <text
                              x={plotRight + 6}
                              y={y + 3.5}
                              fill={textMuted}
                              fontSize="10"
                              fontWeight="700"
                              style={{ fontVariantNumeric: 'tabular-nums' }}
                            >
                              {formatPriceVal(lv, decimals)}
                            </text>
                          </g>
                        );
                      })}
                      <line x1={plotRight} x2={plotRight} y1={0} y2={svgH} stroke={panelBorder} strokeWidth="1" />

                      {/* Key Resistance / Support / Trendline Levels */}
                      {resistanceLevel && resistanceLevel >= chartBounds.minP && resistanceLevel <= chartBounds.maxP && (
                        <>
                          <line
                            x1={padLeft}
                            x2={plotRight}
                            y1={toY(resistanceLevel)}
                            y2={toY(resistanceLevel)}
                            stroke="#ef4444"
                            strokeWidth="1"
                            strokeDasharray="5 4"
                            opacity="0.65"
                          />
                          <text x={padLeft + 4} y={toY(resistanceLevel) - 4} fill="#fca5a5" fontSize="9.5" fontWeight="800">
                            RESISTANCE {formatPriceVal(resistanceLevel, decimals)}
                          </text>
                        </>
                      )}

                      {supportLevel && supportLevel >= chartBounds.minP && supportLevel <= chartBounds.maxP && (
                        <>
                          <line
                            x1={padLeft}
                            x2={plotRight}
                            y1={toY(supportLevel)}
                            y2={toY(supportLevel)}
                            stroke="#10b981"
                            strokeWidth="1"
                            strokeDasharray="5 4"
                            opacity="0.65"
                          />
                          <text x={padLeft + 4} y={toY(supportLevel) + 11} fill="#6ee7b7" fontSize="9.5" fontWeight="800">
                            SUPPORT {formatPriceVal(supportLevel, decimals)}
                          </text>
                        </>
                      )}

                      {trendlineLevel && trendlineLevel >= chartBounds.minP && trendlineLevel <= chartBounds.maxP && (
                        <line
                          x1={padLeft}
                          x2={plotRight}
                          y1={toY(trendlineLevel)}
                          y2={toY(trendlineLevel)}
                          stroke="#38bdf8"
                          strokeWidth="1"
                          strokeDasharray="2 3"
                          opacity="0.7"
                        />
                      )}

                      {/* EMA 50, EMA 21, EMA 9 */}
                      {ema50Series.length >= 2 && <polyline fill="none" stroke="#a855f7" strokeWidth="1.4" points={ema50Pts} opacity="0.8" />}
                      {ema21Series.length >= 2 && <polyline fill="none" stroke="#f59e0b" strokeWidth="1.5" points={ema21Pts} opacity="0.9" />}
                      {ema9Series.length >= 2 && <polyline fill="none" stroke="#38bdf8" strokeWidth="1.6" points={ema9Pts} opacity="0.95" />}

                      {/* Real Live Candlesticks */}
                      {syncedCandles.map((c, idx) => {
                        const cx = padLeft + (idx + 0.5) * stepX;
                        const isBull = c.c >= c.o;
                        const color = isBull ? '#10b981' : '#ef4444';
                        const yH = toY(c.h);
                        const yL = toY(c.l);
                        const yO = toY(c.o);
                        const yC = toY(c.c);
                        const bodyTop = Math.min(yO, yC);
                        const bodyH = Math.max(2, Math.abs(yC - yO));
                        const isLast = idx === lastIdx;
                        const isHovered = idx === activeBarIdx;

                        return (
                          <g key={idx} onMouseEnter={() => setInspectedIdx(idx)}>
                            <rect
                              x={cx - stepX / 2}
                              y={padTop}
                              width={stepX}
                              height={plotH}
                              fill={
                                isLast
                                  ? 'rgba(0, 255, 204, 0.08)'
                                  : isHovered
                                    ? 'rgba(56, 189, 248, 0.09)'
                                    : 'transparent'
                              }
                            />
                            <line x1={cx} x2={cx} y1={yH} y2={yL} stroke={color} strokeWidth={isLast ? '2' : '1.3'} />
                            <rect
                              x={cx - candleW / 2}
                              y={bodyTop}
                              width={candleW}
                              height={bodyH}
                              rx="0.8"
                              fill={color}
                              stroke={isLast ? '#00ffcc' : 'none'}
                              strokeWidth={isLast ? '1.3' : '0'}
                            />
                          </g>
                        );
                      })}

                      {/* TRUE Y-PRICE-LOCKED LONG / SHORT POSITION ON LAST APPEARING CANDLE */}
                      {showPositionTool && activePred && (
                        activePred.isConfirmedPosition ? (() => {
                          const posX = lastX;
                          const posW = Math.max(125, plotRight - posX - 6);
                          const yEntry = toY(activePred.numericEntry);
                          const ySl = toY(activePred.numericSl);
                          const yTp1 = toY(activePred.numericTp1);
                          const yTp2 = toY(activePred.numericTp2);
                          const isLong = activePred.positionSide === 'LONG';
                          const tpTop = Math.min(yEntry, yTp2);
                          const tpH = Math.max(18, Math.abs(yEntry - yTp2));
                          const slTop = Math.min(yEntry, ySl);
                          const slH = Math.max(14, Math.abs(ySl - yEntry));

                          return (
                            <g>
                              {/* Last candle vertical anchor */}
                              <line
                                x1={posX}
                                x2={posX}
                                y1={padTop}
                                y2={svgH - padBot}
                                stroke="#00ffcc"
                                strokeWidth="1.2"
                                strokeDasharray="3 3"
                                opacity="0.7"
                              />
                              {/* Profit Zone (TP1 + TP2) */}
                              <rect
                                x={posX}
                                y={tpTop}
                                width={posW}
                                height={tpH}
                                fill="rgba(16, 185, 129, 0.22)"
                                stroke="#10b981"
                                strokeWidth="1.3"
                              />
                              {/* Risk Protection Zone (SL) */}
                              <rect
                                x={posX}
                                y={slTop}
                                width={posW}
                                height={slH}
                                fill="rgba(239, 68, 68, 0.24)"
                                stroke="#ef4444"
                                strokeWidth="1.3"
                              />
                              {/* Dashed TP1 (1:1.5) */}
                              <line
                                x1={posX}
                                x2={posX + posW}
                                y1={yTp1}
                                y2={yTp1}
                                stroke="#6ee7b7"
                                strokeWidth="1.1"
                                strokeDasharray="4 3"
                              />
                              {/* Predicted Direction Trajectory Arrow */}
                              <path
                                d={`M ${posX + 4} ${yEntry} Q ${posX + posW * 0.45} ${(yEntry + yTp1) / 2} ${posX + posW - 14} ${yTp2 + (isLong ? 6 : -6)}`}
                                fill="none"
                                stroke={isLong ? '#34d399' : '#fb7185'}
                                strokeWidth="2.5"
                                strokeDasharray="6 3"
                                markerEnd={isLong ? 'url(#proPosArrowUp)' : 'url(#proPosArrowDown)'}
                              />
                              {/* Entry Horizontal Line + Dot on Last Candle */}
                              <line x1={posX} x2={posX + posW} y1={yEntry} y2={yEntry} stroke="#00ffcc" strokeWidth="2.2" />
                              <circle
                                cx={posX}
                                cy={yEntry}
                                r="5.5"
                                fill={isLong ? '#10b981' : '#ef4444'}
                                stroke="#ffffff"
                                strokeWidth="1.6"
                              />

                              {/* Axis tags for TP2 & SL */}
                              <rect x={plotRight + 2} y={yTp2 - 9} width={rightAxisW - 4} height="17" rx="3" fill="#065f46" />
                              <text x={plotRight + 6} y={yTp2 + 3} fill="#a7f3d0" fontSize="9.5" fontWeight="800">
                                {formatPriceVal(activePred.numericTp2, decimals)}
                              </text>

                              <rect x={plotRight + 2} y={ySl - 9} width={rightAxisW - 4} height="17" rx="3" fill="#991b1b" />
                              <text x={plotRight + 6} y={ySl + 3} fill="#fecaca" fontSize="9.5" fontWeight="800">
                                {formatPriceVal(activePred.numericSl, decimals)}
                              </text>

                              <text x={posX + 8} y={isLong ? yTp2 + 14 : yTp2 - 5} fill="#6ee7b7" fontSize="10.5" fontWeight="900">
                                TP2 (1:2.5) {formatPriceVal(activePred.numericTp2, decimals)}
                              </text>
                              <text x={posX + 8} y={isLong ? yTp1 + 13 : yTp1 - 4} fill="#a7f3d0" fontSize="9.5" fontWeight="800">
                                TP1 (1:1.5) {formatPriceVal(activePred.numericTp1, decimals)}
                              </text>
                              <text x={posX + 10} y={yEntry - 7} fill="#00ffcc" fontSize="11" fontWeight="900">
                                {isLong ? '▲ LONG' : '▼ SHORT'} ENTRY {formatPriceVal(activePred.numericEntry, decimals)}
                              </text>
                              <text x={posX + 8} y={isLong ? ySl - 5 : ySl + 13} fill="#fca5a5" fontSize="10" fontWeight="900">
                                SL {formatPriceVal(activePred.numericSl, decimals)} (-{activePred.riskPips}p)
                              </text>
                            </g>
                          );
                        })() : (
                          /* CHOP / WAIT SHIELD ON LAST CANDLE (NO FAKE BUY/SELL) */
                          <g>
                            <line
                              x1={lastX}
                              x2={lastX}
                              y1={padTop}
                              y2={svgH - padBot}
                              stroke="#f59e0b"
                              strokeWidth="1.2"
                              strokeDasharray="3 3"
                              opacity="0.7"
                            />
                            {pendingBuyTrigger && pendingBuyTrigger > 0 && (
                              <>
                                <line
                                  x1={lastX}
                                  x2={plotRight - 4}
                                  y1={toY(pendingBuyTrigger)}
                                  y2={toY(pendingBuyTrigger)}
                                  stroke="#10b981"
                                  strokeWidth="1.2"
                                  strokeDasharray="4 3"
                                />
                                <text x={lastX + 8} y={toY(pendingBuyTrigger) - 5} fill="#34d399" fontSize="10" fontWeight="800">
                                  BUY BREAKOUT &gt; {formatPriceVal(pendingBuyTrigger, decimals)}
                                </text>
                              </>
                            )}
                            {pendingSellTrigger && pendingSellTrigger > 0 && (
                              <>
                                <line
                                  x1={lastX}
                                  x2={plotRight - 4}
                                  y1={toY(pendingSellTrigger)}
                                  y2={toY(pendingSellTrigger)}
                                  stroke="#ef4444"
                                  strokeWidth="1.2"
                                  strokeDasharray="4 3"
                                />
                                <text x={lastX + 8} y={toY(pendingSellTrigger) + 12} fill="#fca5a5" fontSize="10" fontWeight="800">
                                  SELL BREAKDOWN &lt; {formatPriceVal(pendingSellTrigger, decimals)}
                                </text>
                              </>
                            )}
                            <rect
                              x={lastX + 8}
                              y={Math.max(padTop + 6, ySpot - 16)}
                              width="186"
                              height="24"
                              rx="4"
                              fill="rgba(245, 158, 11, 0.16)"
                              stroke="#f59e0b"
                              strokeWidth="1"
                            />
                            <text x={lastX + 16} y={Math.max(padTop + 21, ySpot)} fill="#fbbf24" fontSize="10.5" fontWeight="900">
                              ⚖️ WAIT — NO TRADE SETUP YET
                            </text>
                          </g>
                        )
                      )}

                      {/* Live Spot Price Badge on Right Y-Axis */}
                      <line
                        x1={padLeft}
                        x2={plotRight}
                        y1={ySpot}
                        y2={ySpot}
                        stroke="#00ffcc"
                        strokeWidth="1"
                        strokeDasharray="2 3"
                        opacity="0.75"
                      />
                      <rect x={plotRight + 2} y={ySpot - 9} width={rightAxisW - 4} height="18" rx="3" fill="#0284c7" />
                      <text
                        x={plotRight + 6}
                        y={ySpot + 3.5}
                        fill="#ffffff"
                        fontSize="10"
                        fontWeight="900"
                        style={{ fontVariantNumeric: 'tabular-nums' }}
                      >
                        {formatPriceVal(spotPrice, decimals)}
                      </text>
                    </svg>
                  );
                })()
              ) : (
                <div style={{ height: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center', color: textMuted, fontSize: 12 }}>
                  Syncing real {displaySymbol} {tfLabel} OHLC candle data...
                </div>
              )}
            </div>
          </div>
        )}
      </div>

      {/* PREDICTION VERDICT, LIVE SESSION SIGNAL TRACKER & CANDLE FLOW ANALYTICS */}
      <div
        style={{
          background: panelBg,
          border: `1px solid ${panelBorder}`,
          borderTop: 'none',
          borderRadius: '0 0 8px 8px',
          padding: 12,
          display: 'flex',
          flexDirection: 'column',
          gap: 10,
        }}
      >
        {/* Real-Time Session Signal Outcome Ledger (Zero fake stats) */}
        {currentLedger.length > 0 && (
          <div
            style={{
              background: subSurfaceBg,
              border: `1px solid ${panelBorder}`,
              borderRadius: 6,
              padding: '7px 10px',
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              flexWrap: 'wrap',
              gap: 8,
              fontSize: 11,
            }}
          >
            <div style={{ fontWeight: 800, color: accentColor }}>
              LIVE SESSION OUTCOME TRACKER ({displaySymbol} {tfLabel}):
              {activeTrackedSignal && (
                <span style={{ marginLeft: 8, color: activeTrackedSignal.side === 'LONG' ? '#10b981' : '#ef4444' }}>
                  Open {activeTrackedSignal.side} @ {formatPriceVal(activeTrackedSignal.entry, decimals)}
                </span>
              )}
            </div>
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
              {currentLedger.slice(0, 4).map((rec) => (
                <span
                  key={rec.id}
                  style={{
                    padding: '2px 7px',
                    borderRadius: 4,
                    fontSize: 10,
                    fontWeight: 700,
                    background:
                      rec.status.includes('HIT TP')
                        ? 'rgba(16,185,129,0.16)'
                        : rec.status.includes('HIT SL')
                          ? 'rgba(239,68,68,0.16)'
                          : 'rgba(56,189,248,0.16)',
                    color:
                      rec.status.includes('HIT TP')
                        ? '#10b981'
                        : rec.status.includes('HIT SL')
                          ? '#ef4444'
                          : '#38bdf8',
                  }}
                >
                  {rec.side} {formatPriceVal(rec.entry, decimals)} • {rec.status}
                </span>
              ))}
            </div>
          </div>
        )}

        {/* SCANNER PREDICTION VERDICT & CONFIDENCE PANEL */}
        {activePred && (
          <div
            style={{
              background:
                activePred.direction === 'BUY'
                  ? isLight
                    ? '#ecfdf5'
                    : 'rgba(16, 185, 129, 0.08)'
                  : activePred.direction === 'SELL'
                    ? isLight
                      ? '#fef2f2'
                      : 'rgba(239, 68, 68, 0.08)'
                    : isLight
                      ? '#fffbeb'
                      : 'rgba(245, 158, 11, 0.08)',
              border: `1px solid ${predAccent}`,
              borderRadius: 6,
              padding: '10px 12px',
              display: 'flex',
              flexDirection: 'column',
              gap: 9,
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                <span
                  style={{
                    background: predAccent,
                    color: '#070b14',
                    fontWeight: 900,
                    fontSize: 12,
                    padding: '4px 10px',
                    borderRadius: 4,
                    letterSpacing: '0.4px',
                    whiteSpace: 'nowrap',
                  }}
                >
                  {activePred.headline}
                </span>
                <span style={{ fontSize: 11, fontWeight: 700, color: textPrimary }}>
                  {activePred.badgeText}
                </span>
              </div>

              <div style={{ display: 'flex', alignItems: 'center', gap: 12, fontVariantNumeric: 'tabular-nums', fontSize: 12 }}>
                <span>Confidence: <b style={{ fontSize: 14, color: predAccent }}>{activePred.confidence}%</b></span>
                <span>Win Prob: <b style={{ fontSize: 14, color: textPrimary }}>{activePred.winProb}%</b></span>
                <span>R:R <b style={{ color: accentColor }}>{activePred.planRr}</b></span>
              </div>
            </div>

            {/* Buy vs Sell Pressure Meter */}
            <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11, fontWeight: 800, fontVariantNumeric: 'tabular-nums' }}>
                <span style={{ color: '#10b981' }}>BUYERS PRESSURE: {activePred.buyPressurePct}%</span>
                <span style={{ color: '#ef4444' }}>SELLERS PRESSURE: {activePred.sellPressurePct}%</span>
              </div>
              <div style={{ width: '100%', height: 7, borderRadius: 4, overflow: 'hidden', background: '#ef4444', display: 'flex' }}>
                <div style={{ width: `${activePred.buyPressurePct}%`, height: '100%', background: '#10b981', transition: 'width 160ms linear' }} />
              </div>
            </div>

            {/* 5 Factor Votes */}
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(145px, 1fr))', gap: 6 }}>
              {activePred.factors.map((f) => {
                const fColor = f.vote === 'BUY' ? '#10b981' : f.vote === 'SELL' ? '#ef4444' : '#f59e0b';
                return (
                  <div
                    key={f.name}
                    style={{ background: panelBg, border: `1px solid ${panelBorder}`, borderRadius: 5, padding: '5px 8px', fontSize: 10.5 }}
                  >
                    <div style={{ display: 'flex', justifyContent: 'space-between', fontWeight: 700 }}>
                      <span style={{ color: textMuted }}>{f.name}</span>
                      <span style={{ color: fColor }}>{f.vote}</span>
                    </div>
                    <div style={{ color: textPrimary, fontWeight: 700, marginTop: 1 }}>{f.detail}</div>
                  </div>
                );
              })}
            </div>

            {/* Execution Plan */}
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(130px, 1fr))', gap: 6, fontVariantNumeric: 'tabular-nums' }}>
              <div style={{ background: panelBg, border: `1px solid ${panelBorder}`, borderRadius: 5, padding: '6px 8px' }}>
                <div style={{ fontSize: 10, color: textMuted, fontWeight: 700 }}>ENTRY / TRIGGER</div>
                <div style={{ fontSize: 12, fontWeight: 800, color: accentColor }}>{activePred.planEntry}</div>
              </div>
              <div style={{ background: panelBg, border: `1px solid ${panelBorder}`, borderRadius: 5, padding: '6px 8px' }}>
                <div style={{ fontSize: 10, color: textMuted, fontWeight: 700 }}>STOP LOSS (ATR SHIELD)</div>
                <div style={{ fontSize: 12, fontWeight: 800, color: '#ef4444' }}>{activePred.planSl}</div>
              </div>
              <div style={{ background: panelBg, border: `1px solid ${panelBorder}`, borderRadius: 5, padding: '6px 8px' }}>
                <div style={{ fontSize: 10, color: textMuted, fontWeight: 700 }}>TP1 (1:1.5 SECURE)</div>
                <div style={{ fontSize: 12, fontWeight: 800, color: '#10b981' }}>{activePred.planTp1}</div>
              </div>
              <div style={{ background: panelBg, border: `1px solid ${panelBorder}`, borderRadius: 5, padding: '6px 8px' }}>
                <div style={{ fontSize: 10, color: textMuted, fontWeight: 700 }}>TP2 (1:2.5 TARGET)</div>
                <div style={{ fontSize: 12, fontWeight: 800, color: '#10b981' }}>{activePred.planTp2}</div>
              </div>
            </div>

            <div style={{ fontSize: 11.5, color: textPrimary, lineHeight: 1.45 }}>
              <b style={{ color: predAccent }}>Quantitative Decision:</b> {activePred.rationale}
            </div>
          </div>
        )}

        {/* CANDLE MOVEMENT DIAGNOSTICS */}
        {movementAnalytics && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(195px, 1fr))', gap: 8 }}>
              <div style={{ background: subSurfaceBg, border: `1px solid ${panelBorder}`, borderRadius: 6, padding: '8px 10px' }}>
                <div style={{ fontSize: 10, color: textMuted, fontWeight: 700, textTransform: 'uppercase' }}>
                  {tfLabel} Candle Flow &amp; Streak
                </div>
                <div style={{ fontSize: 13, fontWeight: 800, color: movementAnalytics.streakDir === 'Bullish' ? '#10b981' : '#ef4444', marginTop: 2 }}>
                  {movementAnalytics.streakCount}x Consecutive {movementAnalytics.streakDir}
                </div>
                <div style={{ fontSize: 11, color: textMuted, marginTop: 2 }}>
                  Last 20 bars: <b style={{ color: '#10b981' }}>{movementAnalytics.recentBull} Bull</b> / <b style={{ color: '#ef4444' }}>{movementAnalytics.recentBear} Bear</b> • 5-bar <b style={{ color: movementAnalytics.move5Pips >= 0 ? '#10b981' : '#ef4444' }}>{movementAnalytics.move5Pips >= 0 ? '+' : ''}{movementAnalytics.move5Pips}p</b>
                </div>
              </div>

              <div style={{ background: subSurfaceBg, border: `1px solid ${panelBorder}`, borderRadius: 6, padding: '8px 10px' }}>
                <div style={{ fontSize: 10, color: textMuted, fontWeight: 700, textTransform: 'uppercase' }}>
                  Body vs Wick Pressure
                </div>
                <div style={{ fontSize: 13, fontWeight: 800, color: textPrimary, marginTop: 2 }}>
                  Avg Body Fill: {movementAnalytics.avgBodyPct}%
                </div>
                <div style={{ fontSize: 11, color: textMuted, marginTop: 2 }}>
                  Demand Wick <b style={{ color: '#10b981' }}>{movementAnalytics.avgLowerWickPct}%</b> vs Supply <b style={{ color: '#ef4444' }}>{movementAnalytics.avgUpperWickPct}%</b>
                </div>
              </div>

              <div style={{ background: subSurfaceBg, border: `1px solid ${panelBorder}`, borderRadius: 6, padding: '8px 10px' }}>
                <div style={{ fontSize: 10, color: textMuted, fontWeight: 700, textTransform: 'uppercase' }}>
                  {tfLabel} Speed vs ATR(14)
                </div>
                <div style={{ fontSize: 13, fontWeight: 800, color: accentColor, marginTop: 2 }}>
                  {movementAnalytics.speedLabel}
                </div>
                <div style={{ fontSize: 11, color: textMuted, marginTop: 2 }}>
                  Live Bar Body: <b style={{ color: movementAnalytics.liveBodyPips >= 0 ? '#10b981' : '#ef4444' }}>{movementAnalytics.liveBodyPips >= 0 ? '+' : ''}{movementAnalytics.liveBodyPips}p</b>
                </div>
              </div>

              <div style={{ background: subSurfaceBg, border: `1px solid ${panelBorder}`, borderRadius: 6, padding: '8px 10px' }}>
                <div style={{ fontSize: 10, color: textMuted, fontWeight: 700, textTransform: 'uppercase' }}>
                  Structure &amp; Candle Trigger
                </div>
                <div style={{ fontSize: 13, fontWeight: 800, color: textPrimary, marginTop: 2 }}>
                  {marketStructure || 'Analyzing Structure'}
                </div>
                <div style={{ fontSize: 11, color: textMuted, marginTop: 2 }}>
                  {candlestickPattern || movementAnalytics.lastMeta.label} • <b style={{ color: accentColor }}>{entryReadiness || action}</b>
                </div>
              </div>
            </div>

            <div
              style={{
                background: subSurfaceBg,
                border: `1px solid ${panelBorder}`,
                borderRadius: 6,
                padding: '8px 12px',
                fontSize: 11.5,
                lineHeight: 1.5,
                color: textPrimary,
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                flexWrap: 'wrap',
                gap: 8,
              }}
            >
              <div>
                <b style={{ color: accentColor }}>{tfLabel} Market Movement Diagnosis:</b> <span>{movementAnalytics.narrative}</span>
                {srZoneStatus && <span style={{ color: textMuted }}> Zone check: {srZoneStatus}.</span>}
              </div>
              <div style={{ fontSize: 11, color: textMuted, fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' }}>
                20-Bar Net: <b style={{ color: movementAnalytics.move20Pips >= 0 ? '#10b981' : '#ef4444' }}>{movementAnalytics.move20Pips >= 0 ? '+' : ''}{movementAnalytics.move20Pips} pips</b>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
