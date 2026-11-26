import React, { useState, useEffect, useRef, useCallback, useMemo } from 'react';

export type ScannerTradeMode = 'OVER' | 'UNDER' | 'EVEN' | 'ODD' | 'RISE' | 'FALL' | 'WAIT';

export interface VolatilityScanItem {
  symbol: string;
  displayName: string;
  category: 'standard' | '1s' | 'jump' | 'step';
  pipSize: number;
  price: number;
  priceFormatted: string;
  priceChangeDir: 'up' | 'down' | 'same';
  lastDigit: number;
  recentDigits: number[];
  // Over / Under metrics (100T + 15T dual window)
  overCount: number;
  underCount: number;
  overPct: number;
  underPct: number;
  streakCount: number;
  streakType: 'OVER' | 'UNDER' | 'MIXED';
  bestBarrier: string;
  bestBarrierWinRate: number;
  bias: 'STRONG OVER 🔥' | 'STRONG UNDER ❄️' | 'MODERATE OVER' | 'MODERATE UNDER' | 'BALANCED RANGE';
  recommendation: string;
  entryStatus: 'ENTER_NOW' | 'WAIT_TRIGGER' | 'AVOID_CHOP';
  entryPoint: string;
  ouScore: number;
  // Even / Odd metrics (100T + 15T dual window)
  evenPct: number;
  oddPct: number;
  eoDominantSide: 'EVEN' | 'ODD' | 'BALANCED';
  eoDominantPct: number;
  eoRecentPct: number;
  eoEdgeScore: number;
  eoWinRate: number;
  eoBias: 'STRONG EVEN ⚡' | 'STRONG ODD ⚡' | 'MODERATE EVEN' | 'MODERATE ODD' | 'E/O BALANCED';
  eoEntryStatus: 'ENTER_NOW' | 'WAIT_TRIGGER' | 'AVOID_CHOP';
  eoEntryHint: string;
  eoScore: number;
  // Rise / Fall metrics (100T real price history + EMA9/21/50 + Efficiency Ratio)
  bullStrength: number;
  bearStrength: number;
  rfUpTickPct: number;
  rfDownTickPct: number;
  priceEfficiencyPct: number;
  priceStreakCount: number;
  priceStreakDir: 'RISE' | 'FALL' | 'FLAT';
  riseFallSide: 'RISE' | 'FALL' | 'WAIT';
  riseFallAction: 'STRONG RISE ↑' | 'STRONG FALL ↓' | 'MODERATE RISE' | 'MODERATE FALL' | 'CHOP / WAIT';
  riseFallWinRate: number;
  riseFallEntryStatus: 'ENTER_NOW' | 'WAIT_TRIGGER' | 'AVOID_CHOP';
  riseFallHint: string;
  riseFallScore: number;
  // Differs / Matches metrics
  coldDigit: number;
  coldDigitTicksAgo: number;
  differSafeWinRate: number;
  hotDigit: number;
  // Unified Multi-Strategy Summary
  edgeScore: number;
  readinessScore: number;
  accuracyConfidence: number;
  overallStrengthScore: number;
  bestTradeType: ScannerTradeMode;
  bestTradeLabel: string;
  bestTradeWinRate: number;
  lossPreventionTicks: string;
  rank: number;
  isStrongestOverall?: boolean;
  isStrongestOver?: boolean;
  isStrongestUnder?: boolean;
  isStrongestEvenOdd?: boolean;
  isStrongestRiseFall?: boolean;
  isStrongestDiffer?: boolean;
  ticksReceived: number;
  lastUpdatedTime: string;
}

// Comprehensive registry of 28 Deriv Synthetic Indices
const SCANNER_REGISTRY: Array<{
  symbol: string;
  displayName: string;
  category: 'standard' | '1s' | 'jump' | 'step';
  pipSize: number;
  basePrice: number;
}> = [
  { symbol: 'R_10', displayName: 'Vol 10 Index', category: 'standard', pipSize: 3, basePrice: 6245.321 },
  { symbol: '1HZ10V', displayName: 'Vol 10 (1s) Index', category: '1s', pipSize: 2, basePrice: 10452.85 },
  { symbol: 'R_15', displayName: 'Vol 15 Index', category: 'standard', pipSize: 3, basePrice: 3845.12 },
  { symbol: '1HZ15V', displayName: 'Vol 15 (1s) Index', category: '1s', pipSize: 2, basePrice: 4125.85 },
  { symbol: 'R_25', displayName: 'Vol 25 Index', category: 'standard', pipSize: 3, basePrice: 2315.684 },
  { symbol: '1HZ25V', displayName: 'Vol 25 (1s) Index', category: '1s', pipSize: 2, basePrice: 8431.25 },
  { symbol: 'R_30', displayName: 'Vol 30 Index', category: 'standard', pipSize: 3, basePrice: 4920.35 },
  { symbol: '1HZ30V', displayName: 'Vol 30 (1s) Index', category: '1s', pipSize: 2, basePrice: 5612.4 },
  { symbol: 'R_50', displayName: 'Vol 50 Index', category: 'standard', pipSize: 4, basePrice: 421.5642 },
  { symbol: '1HZ50V', displayName: 'Vol 50 (1s) Index', category: '1s', pipSize: 2, basePrice: 3254.9 },
  { symbol: 'R_75', displayName: 'Vol 75 Index', category: 'standard', pipSize: 4, basePrice: 785641.2541 },
  { symbol: '1HZ75V', displayName: 'Vol 75 (1s) Index', category: '1s', pipSize: 2, basePrice: 51241.65 },
  { symbol: 'R_90', displayName: 'Vol 90 Index', category: 'standard', pipSize: 4, basePrice: 8412.5 },
  { symbol: '1HZ90V', displayName: 'Vol 90 (1s) Index', category: '1s', pipSize: 2, basePrice: 1684.2 },
  { symbol: 'R_100', displayName: 'Vol 100 Index', category: 'standard', pipSize: 2, basePrice: 1985.45 },
  { symbol: '1HZ100V', displayName: 'Vol 100 (1s) Index', category: '1s', pipSize: 2, basePrice: 4892.12 },
  { symbol: 'R_150', displayName: 'Vol 150 Index', category: 'standard', pipSize: 2, basePrice: 3451.2 },
  { symbol: '1HZ150V', displayName: 'Vol 150 (1s) Index', category: '1s', pipSize: 2, basePrice: 7654.3 },
  { symbol: 'R_200', displayName: 'Vol 200 Index', category: 'standard', pipSize: 2, basePrice: 8912.4 },
  { symbol: '1HZ200V', displayName: 'Vol 200 (1s) Index', category: '1s', pipSize: 2, basePrice: 12543.8 },
  { symbol: 'R_250', displayName: 'Vol 250 Index', category: 'standard', pipSize: 2, basePrice: 13980.6 },
  { symbol: '1HZ250V', displayName: 'Vol 250 (1s) Index', category: '1s', pipSize: 2, basePrice: 18450.3 },
  { symbol: 'R_300', displayName: 'Vol 300 Index', category: 'standard', pipSize: 2, basePrice: 21450.2 },
  { symbol: '1HZ300V', displayName: 'Vol 300 (1s) Index', category: '1s', pipSize: 2, basePrice: 27850.9 },
  { symbol: 'stpRNG', displayName: 'Step Index 100', category: 'step', pipSize: 1, basePrice: 8945.5 },
  { symbol: 'stpRNG5', displayName: 'Step Index 500', category: 'step', pipSize: 1, basePrice: 14210.2 },
  { symbol: 'JD50', displayName: 'Jump 50 Index', category: 'jump', pipSize: 2, basePrice: 6512.45 },
  { symbol: 'JD75', displayName: 'Jump 75 Index', category: 'jump', pipSize: 2, basePrice: 9845.12 },
];

type ScannerFilterMode = 'all' | 'over' | 'under' | 'even_odd' | 'rise_fall' | 'differ' | '1s' | 'standard';

interface Props {
  theme: 'dark' | 'light';
  currentActiveVol: string;
  onSelectMarket: (symbol: string, bestTrade?: ScannerTradeMode) => void;
}

function calcPriceEma(values: number[], period: number): number {
  if (values.length === 0) return 0;
  const k = 2 / (period + 1);
  let ema = values[0];
  for (let i = 1; i < values.length; i++) {
    ema = values[i] * k + ema * (1 - k);
  }
  return ema;
}

export const MultiVolOverUnderScanner: React.FC<Props> = ({ theme, currentActiveVol, onSelectMarket }) => {
  const [filter, setFilter] = useState<ScannerFilterMode>('all');
  const [items, setItems] = useState<VolatilityScanItem[]>([]);
  const [connectionStatus, setConnectionStatus] = useState<'connected' | 'connecting' | 'fallback'>('connecting');
  const [totalTicksReceived, setTotalTicksReceived] = useState<number>(0);
  const [latencyMs, setLatencyMs] = useState<number>(24);
  const [selectedItemToast, setSelectedItemToast] = useState<string>('');
  const [lastScanTime, setLastScanTime] = useState<string>('Live Streaming');
  const [soundAlerts, setSoundAlerts] = useState<boolean>(true);
  const [scanTriggerSeq, setScanTriggerSeq] = useState<number>(0);

  const wsRef = useRef<WebSocket | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const lastAlertTimeRef = useRef<number>(0);
  const digitsCacheRef = useRef<Record<string, number[]>>({});
  const pricesHistoryCacheRef = useRef<Record<string, number[]>>({});
  const lastPriceCacheRef = useRef<Record<string, number>>({});

  // Helper sound alert using Web Audio API
  const playSignalChime = useCallback(() => {
    if (!soundAlerts) return;
    const now = Date.now();
    if (now - lastAlertTimeRef.current < 6000) return;
    lastAlertTimeRef.current = now;

    try {
      if (!audioCtxRef.current) {
        const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
        if (AudioCtx) audioCtxRef.current = new AudioCtx();
      }
      const ctx = audioCtxRef.current;
      if (ctx && ctx.state !== 'closed') {
        if (ctx.state === 'suspended') ctx.resume();
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(880, ctx.currentTime);
        osc.frequency.exponentialRampToValueAtTime(1320, ctx.currentTime + 0.15);
        gain.gain.setValueAtTime(0.12, ctx.currentTime);
        gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.35);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start();
        osc.stop(ctx.currentTime + 0.35);
      }
    } catch {
      // ignore
    }
  }, [soundAlerts]);

  // Exact digit extractor matching Deriv quotes and pip_size
  const extractLastDigit = (price: number, pipSize: number): number => {
    const formatted = price.toFixed(pipSize);
    const d = parseInt(formatted.slice(-1), 10);
    return isNaN(d) ? 0 : d;
  };

  // Unified quantitative evaluator across Over/Under, Even/Odd, Rise/Fall, and Differs
  const evaluateMarketMetrics = useCallback(
    (
      symbol: string,
      displayName: string,
      category: 'standard' | '1s' | 'jump' | 'step',
      pipSize: number,
      price: number,
      digits: number[],
      prices: number[],
      prevPrice?: number,
      ticksCount: number = 0
    ): VolatilityScanItem => {
      const sampleSize = digits.length;
      if (sampleSize === 0) {
        return {
          symbol,
          displayName,
          category,
          pipSize,
          price,
          priceFormatted: price.toLocaleString(undefined, { minimumFractionDigits: pipSize, maximumFractionDigits: pipSize }),
          priceChangeDir: 'same',
          lastDigit: 0,
          recentDigits: [],
          overCount: 0,
          underCount: 0,
          overPct: 50,
          underPct: 50,
          streakCount: 0,
          streakType: 'MIXED',
          bestBarrier: 'WAIT',
          bestBarrierWinRate: 50.0,
          bias: 'BALANCED RANGE',
          recommendation: 'Waiting for real Deriv 100-tick history...',
          entryStatus: 'AVOID_CHOP',
          entryPoint: '⏳ Waiting for 30+ live ticks before issuing Over/Under setup.',
          ouScore: 0,
          evenPct: 50,
          oddPct: 50,
          eoDominantSide: 'BALANCED',
          eoDominantPct: 50,
          eoRecentPct: 50,
          eoEdgeScore: 0,
          eoWinRate: 50,
          eoBias: 'E/O BALANCED',
          eoEntryStatus: 'AVOID_CHOP',
          eoEntryHint: 'WAIT (Calibrating parity)',
          eoScore: 0,
          bullStrength: 50,
          bearStrength: 50,
          rfUpTickPct: 50,
          rfDownTickPct: 50,
          priceEfficiencyPct: 0,
          priceStreakCount: 0,
          priceStreakDir: 'FLAT',
          riseFallSide: 'WAIT',
          riseFallAction: 'CHOP / WAIT',
          riseFallWinRate: 50,
          riseFallEntryStatus: 'AVOID_CHOP',
          riseFallHint: '⏳ Calibrating price trend ticks...',
          riseFallScore: 0,
          coldDigit: 0,
          coldDigitTicksAgo: 0,
          differSafeWinRate: 90.0,
          hotDigit: 0,
          edgeScore: 0,
          readinessScore: 0,
          accuracyConfidence: 50.0,
          overallStrengthScore: 0,
          bestTradeType: 'WAIT',
          bestTradeLabel: 'CALIBRATING',
          bestTradeWinRate: 50,
          lossPreventionTicks: 'WAITING FOR REAL TICKS',
          rank: 0,
          ticksReceived: 0,
          lastUpdatedTime: 'Syncing...',
        };
      }

      let overCount = 0;
      let underCount = 0;
      let evenCount = 0;
      let oddCount = 0;

      const freq: Record<number, number> = { 0: 0, 1: 0, 2: 0, 3: 0, 4: 0, 5: 0, 6: 0, 7: 0, 8: 0, 9: 0 };
      const lastSeen: Record<number, number> = { 0: -1, 1: -1, 2: -1, 3: -1, 4: -1, 5: -1, 6: -1, 7: -1, 8: -1, 9: -1 };

      digits.forEach((d, idx) => {
        if (d >= 5) overCount++;
        else underCount++;
        if (d % 2 === 0) evenCount++;
        else oddCount++;
        freq[d] = (freq[d] || 0) + 1;
        lastSeen[d] = idx;
      });

      const overPct = Number(((overCount / sampleSize) * 100).toFixed(1));
      const underPct = Number(((underCount / sampleSize) * 100).toFixed(1));
      const evenPct = Number(((evenCount / sampleSize) * 100).toFixed(1));
      const oddPct = Number(((oddCount / sampleSize) * 100).toFixed(1));

      // Recent 15-tick confirmation check to filter out stale skew
      const recent15 = digits.slice(-15);
      const r15Len = Math.max(1, recent15.length);
      const r15OverPct = (recent15.filter((d) => d >= 5).length / r15Len) * 100;
      const r15UnderPct = 100 - r15OverPct;

      // 1. Active Over/Under run / streak
      let streakCount = 1;
      const lastD = digits[digits.length - 1] ?? 5;
      const isLastOver = lastD >= 5;
      for (let i = digits.length - 2; i >= 0; i--) {
        if ((digits[i] >= 5) === isLastOver) streakCount++;
        else break;
      }
      const streakType: 'OVER' | 'UNDER' | 'MIXED' =
        streakCount >= 2 ? (isLastOver ? 'OVER' : 'UNDER') : 'MIXED';

      // 2. Coldest & hottest digit (Differs / Matches)
      let coldDigit = 0;
      let maxTicksAgo = -1;
      let hotDigit = 0;
      let maxFreq = -1;
      for (let d = 0; d <= 9; d++) {
        const ago = lastSeen[d] === -1 ? sampleSize + 5 : sampleSize - 1 - lastSeen[d];
        if (ago > maxTicksAgo) {
          maxTicksAgo = ago;
          coldDigit = d;
        }
        if ((freq[d] || 0) > maxFreq) {
          maxFreq = freq[d] || 0;
          hotDigit = d;
        }
      }
      const coldDigitTicksAgo = Math.max(1, maxTicksAgo);
      const lambda = Math.max(0.01, (freq[coldDigit] || 0) / sampleSize);
      const poissonSurvival = Math.exp(-lambda * Math.min(coldDigitTicksAgo, 15));
      const differSafeWinRate = Number(
        Math.min(98.8, Math.max(90.0, 92.5 + Math.min(coldDigitTicksAgo, 20) * 0.22 + poissonSurvival * 1.4)).toFixed(1)
      );

      // 3. REAL RISE / FALL EVALUATION FROM ACTUAL PRICE STREAM
      const pSeries = prices.length >= 2 ? prices : [price];
      const pLen = pSeries.length;
      let totalUpMoves = 0;
      let totalDownMoves = 0;
      for (let i = 1; i < pLen; i++) {
        if (pSeries[i] > pSeries[i - 1]) totalUpMoves++;
        else if (pSeries[i] < pSeries[i - 1]) totalDownMoves++;
      }
      const totalDirectional = Math.max(1, totalUpMoves + totalDownMoves);
      const rfUpTickPct = Number(((totalUpMoves / totalDirectional) * 100).toFixed(1));
      const rfDownTickPct = Number((100 - rfUpTickPct).toFixed(1));

      const recentPrices21 = pSeries.slice(-21);
      let r20Up = 0;
      let r20Down = 0;
      let pathLen = 0;
      for (let i = 1; i < recentPrices21.length; i++) {
        const diff = recentPrices21[i] - recentPrices21[i - 1];
        pathLen += Math.abs(diff);
        if (diff > 0) r20Up++;
        else if (diff < 0) r20Down++;
      }
      const r20DirTotal = Math.max(1, r20Up + r20Down);
      const r20UpPct = (r20Up / r20DirTotal) * 100;
      const r20DownPct = 100 - r20UpPct;
      const netPriceMove = recentPrices21.length >= 2 ? recentPrices21[recentPrices21.length - 1] - recentPrices21[0] : 0;
      const priceEfficiencyRatio = pathLen > 0 ? Math.abs(netPriceMove) / pathLen : 0;
      const priceEfficiencyPct = Math.round(priceEfficiencyRatio * 100);

      const ema9 = calcPriceEma(pSeries.slice(-30), 9);
      const ema21 = calcPriceEma(pSeries.slice(-55), 21);
      const ema50 = calcPriceEma(pSeries, 50);

      let priceStreakCount = 0;
      let priceStreakDir: 'RISE' | 'FALL' | 'FLAT' = 'FLAT';
      if (pLen >= 2) {
        const lastDiff = pSeries[pLen - 1] - pSeries[pLen - 2];
        if (lastDiff > 0) priceStreakDir = 'RISE';
        else if (lastDiff < 0) priceStreakDir = 'FALL';
        if (priceStreakDir !== 'FLAT') {
          for (let i = pLen - 1; i >= 1; i--) {
            const d = pSeries[i] - pSeries[i - 1];
            if ((priceStreakDir === 'RISE' && d > 0) || (priceStreakDir === 'FALL' && d < 0)) {
              priceStreakCount++;
            } else {
              break;
            }
          }
        }
      }

      const bullStrength = Math.min(
        92,
        Math.max(
          8,
          Math.round(
            50 +
              (rfUpTickPct - 50) * 0.45 +
              (r20UpPct - 50) * 0.45 +
              (ema9 > ema21 ? 8 : ema9 < ema21 ? -8 : 0) +
              (ema21 > ema50 ? 6 : ema21 < ema50 ? -6 : 0) +
              (price > ema21 ? 5 : price < ema21 ? -5 : 0) +
              (netPriceMove > 0 ? 5 : netPriceMove < 0 ? -5 : 0)
          )
        )
      );
      const bearStrength = 100 - bullStrength;

      const rfAlignedBull = pLen >= 30 && bullStrength >= 58 && ema9 > ema21 && r20UpPct >= 53 && priceEfficiencyRatio >= 0.14;
      const rfAlignedBear = pLen >= 30 && bearStrength >= 58 && ema9 < ema21 && r20DownPct >= 53 && priceEfficiencyRatio >= 0.14;

      let riseFallSide: 'RISE' | 'FALL' | 'WAIT' = 'WAIT';
      let riseFallAction: VolatilityScanItem['riseFallAction'] = 'CHOP / WAIT';
      let riseFallEntryStatus: VolatilityScanItem['riseFallEntryStatus'] = 'AVOID_CHOP';
      let riseFallHint = pLen < 30 ? `⏳ Collecting price ticks (${pLen}/30)...` : '🛡️ Sideways Price Chop — Skip Rise/Fall';
      let riseFallWinRate = Number(Math.max(bullStrength, bearStrength).toFixed(1));

      if (rfAlignedBull) {
        riseFallSide = 'RISE';
        riseFallAction = 'STRONG RISE ↑';
        riseFallWinRate = Number(Math.min(76.5, bullStrength * 0.65 + r20UpPct * 0.25 + priceEfficiencyPct * 0.2).toFixed(1));
        if ((prevPrice !== undefined && price <= prevPrice) || price <= ema9) {
          riseFallEntryStatus = 'ENTER_NOW';
          riseFallHint = `🔥 DIP PULLBACK IN UPTREND (ER ${priceEfficiencyPct}%) → ENTER RISE (3–5 Ticks)`;
        } else if (priceStreakCount >= 4) {
          riseFallEntryStatus = 'WAIT_TRIGGER';
          riseFallHint = `⏳ ${priceStreakCount}x Green Ticks Extended — Wait for 1 Red Dip → ENTER RISE`;
        } else {
          riseFallEntryStatus = 'ENTER_NOW';
          riseFallHint = `✅ EMA9 > EMA21 Bull Momentum (${bullStrength}%) → ENTER RISE (3–5 Ticks)`;
        }
      } else if (rfAlignedBear) {
        riseFallSide = 'FALL';
        riseFallAction = 'STRONG FALL ↓';
        riseFallWinRate = Number(Math.min(76.5, bearStrength * 0.65 + r20DownPct * 0.25 + priceEfficiencyPct * 0.2).toFixed(1));
        if ((prevPrice !== undefined && price >= prevPrice) || price >= ema9) {
          riseFallEntryStatus = 'ENTER_NOW';
          riseFallHint = `🔥 BOUNCE PULLBACK IN DOWNTREND (ER ${priceEfficiencyPct}%) → ENTER FALL (3–5 Ticks)`;
        } else if (priceStreakCount >= 4) {
          riseFallEntryStatus = 'WAIT_TRIGGER';
          riseFallHint = `⏳ ${priceStreakCount}x Red Ticks Extended — Wait for 1 Green Bounce → ENTER FALL`;
        } else {
          riseFallEntryStatus = 'ENTER_NOW';
          riseFallHint = `✅ EMA9 < EMA21 Bear Momentum (${bearStrength}%) → ENTER FALL (3–5 Ticks)`;
        }
      } else if (pLen >= 30 && bullStrength >= 55 && ema9 > ema21) {
        riseFallSide = 'RISE';
        riseFallAction = 'MODERATE RISE';
        riseFallEntryStatus = 'WAIT_TRIGGER';
        riseFallHint = `⏳ Moderate Rise (${bullStrength}%) — Wait for Efficiency Ratio ≥14% (now ${priceEfficiencyPct}%)`;
      } else if (pLen >= 30 && bearStrength >= 55 && ema9 < ema21) {
        riseFallSide = 'FALL';
        riseFallAction = 'MODERATE FALL';
        riseFallEntryStatus = 'WAIT_TRIGGER';
        riseFallHint = `⏳ Moderate Fall (${bearStrength}%) — Wait for Efficiency Ratio ≥14% (now ${priceEfficiencyPct}%)`;
      }

      const riseFallScore = pLen < 30
        ? 0
        : Math.min(
            98,
            Math.round(
              Math.abs(bullStrength - 50) * 1.9 +
                priceEfficiencyRatio * 34 +
                (rfAlignedBull || rfAlignedBear ? 18 : 0) +
                (riseFallEntryStatus === 'ENTER_NOW' ? 12 : riseFallEntryStatus === 'WAIT_TRIGGER' ? 3 : 0)
            )
          );

      // 4. REAL EVEN / ODD EVALUATION (100T + 15T Dual Window)
      const r15EvenPct = (recent15.filter((d) => d % 2 === 0).length / r15Len) * 100;
      const r15OddPct = 100 - r15EvenPct;
      let parityStreak = 1;
      const lastIsEven = lastD % 2 === 0;
      for (let i = digits.length - 2; i >= 0; i--) {
        if ((digits[i] % 2 === 0) === lastIsEven) parityStreak++;
        else break;
      }

      const eoEdgeScore = sampleSize >= 20 ? Number(Math.abs(evenPct - oddPct).toFixed(1)) : 0;
      const eoDominantSide: 'EVEN' | 'ODD' | 'BALANCED' =
        eoEdgeScore < 2 ? 'BALANCED' : evenPct > oddPct ? 'EVEN' : 'ODD';
      const eoDominantPct = Math.max(evenPct, oddPct);
      const eoRecentPct = Number((evenPct >= oddPct ? r15EvenPct : r15OddPct).toFixed(1));
      const eoDualAligned = (evenPct >= 56 && r15EvenPct >= 56) || (oddPct >= 56 && r15OddPct >= 56);
      const eoWinRate = sampleSize >= 30 ? Number(Math.min(73.0, eoDominantPct * 0.6 + eoRecentPct * 0.4).toFixed(1)) : 50.0;

      let eoBias: VolatilityScanItem['eoBias'] = 'E/O BALANCED';
      let eoEntryStatus: VolatilityScanItem['eoEntryStatus'] = 'AVOID_CHOP';
      let eoEntryHint = sampleSize < 30 ? `⏳ Calibrating parity (${sampleSize}/30)...` : '🛑 E/O Balanced Chop (44%–56%) — Skip';

      if (sampleSize >= 30) {
        if (evenPct >= 57 && r15EvenPct >= 58) {
          eoBias = 'STRONG EVEN ⚡';
          if (!lastIsEven && parityStreak <= 2) {
            eoEntryStatus = 'ENTER_NOW';
            eoEntryHint = `🔥 D${lastD} (Odd) pullback → ENTER EVEN NOW (1 Tick)`;
          } else if (!lastIsEven && parityStreak >= 3) {
            eoEntryStatus = 'WAIT_TRIGGER';
            eoEntryHint = `🛡️ ${parityStreak}x Odd streak — wait for 1 Even digit first`;
          } else {
            eoEntryStatus = 'WAIT_TRIGGER';
            eoEntryHint = `⏳ Even ${evenPct}% (15T ${eoRecentPct}%) — enter on 1 Odd digit pullback`;
          }
        } else if (oddPct >= 57 && r15OddPct >= 58) {
          eoBias = 'STRONG ODD ⚡';
          if (lastIsEven && parityStreak <= 2) {
            eoEntryStatus = 'ENTER_NOW';
            eoEntryHint = `🔥 D${lastD} (Even) pullback → ENTER ODD NOW (1 Tick)`;
          } else if (lastIsEven && parityStreak >= 3) {
            eoEntryStatus = 'WAIT_TRIGGER';
            eoEntryHint = `🛡️ ${parityStreak}x Even streak — wait for 1 Odd digit first`;
          } else {
            eoEntryStatus = 'WAIT_TRIGGER';
            eoEntryHint = `⏳ Odd ${oddPct}% (15T ${eoRecentPct}%) — enter on 1 Even digit pullback`;
          }
        } else if (evenPct >= 54 && r15EvenPct >= 53) {
          eoBias = 'MODERATE EVEN';
          eoEntryStatus = 'WAIT_TRIGGER';
          eoEntryHint = `⏳ Moderate Even (${evenPct}%) — wait for ≥57% dual skew`;
        } else if (oddPct >= 54 && r15OddPct >= 53) {
          eoBias = 'MODERATE ODD';
          eoEntryStatus = 'WAIT_TRIGGER';
          eoEntryHint = `⏳ Moderate Odd (${oddPct}%) — wait for ≥57% dual skew`;
        }
      }

      const eoScore = sampleSize < 30
        ? 0
        : Math.min(
            98,
            Math.round(
              eoEdgeScore * 2.25 +
                (eoDualAligned ? 20 : 0) +
                (sampleSize >= 50 ? 10 : 0) +
                (eoEntryStatus === 'ENTER_NOW' ? 14 : eoEntryStatus === 'WAIT_TRIGGER' ? 4 : 0)
            )
          );

      // 5. OVER / UNDER EVALUATION (100T + 15T Dual Window)
      const edgeScore = sampleSize >= 20 ? Number(Math.abs(overPct - underPct).toFixed(1)) : 0;
      const dualWindowAligned =
        (overPct >= 58 && r15OverPct >= 58) || (underPct >= 58 && r15UnderPct >= 58);

      let bestBarrier = 'WAIT';
      let bestBarrierWinRate = Math.max(overPct, underPct);
      let lossPreventionTicks = 'DO NOT TRADE (CHOP)';

      if (sampleSize >= 30) {
        if (category === '1s') lossPreventionTicks = '1 TICK (1s RAPID EXIT)';
        else if (category === 'step') lossPreventionTicks = '1 - 2 TICKS (STEP BREAKOUT)';
        else if (category === 'jump') lossPreventionTicks = '1 TICK (JUMP PROTECTION)';
        else lossPreventionTicks = '1 TICK (SNIPER EXIT)';
      }

      let bias: VolatilityScanItem['bias'] = 'BALANCED RANGE';
      let recommendation =
        sampleSize < 30
          ? `Calibrating live sample (${sampleSize}/30 real ticks)... Stand aside.`
          : 'Neutral / Balanced Range: No verified directional skew. Stand aside or use dormant Differs.';
      let entryStatus: 'ENTER_NOW' | 'WAIT_TRIGGER' | 'AVOID_CHOP' = 'AVOID_CHOP';
      let entryPoint =
        sampleSize < 30
          ? `⏳ Calibrating (${sampleSize}/30 ticks) — do not enter yet.`
          : '🛑 CHOP SHIELD: Balanced 5–9 vs 0–4 flow. Skip O/U here.';

      const recent5Digits = digits.slice(-5);

      if (sampleSize >= 30 && overPct >= 60 && r15OverPct >= 58) {
        bias = 'STRONG OVER 🔥';
        bestBarrier = overPct >= 66 ? 'OVER 4 (Confirmed Edge)' : 'OVER 5';
        bestBarrierWinRate = Number(Math.min(72.0, overPct * 0.6 + r15OverPct * 0.4).toFixed(1));
        const underInLast5 = recent5Digits.filter((d) => d <= 4).length;
        if (underInLast5 >= 3) {
          entryStatus = 'WAIT_TRIGGER';
          entryPoint = `🛡️ CLUSTER GUARD: ${underInLast5}/5 recent digits ≤4. Wait for 2 clean digits ≥5 before ${bestBarrier}.`;
        } else if (lastD <= 4) {
          entryStatus = 'ENTER_NOW';
          entryPoint = `🔥 PULLBACK TRIGGER (D${lastD}): Single ≤4 hit in ${overPct}% OVER trend → ENTER ${bestBarrier} NOW (1 Tick)!`;
        } else if (r15OverPct >= 66) {
          entryStatus = 'ENTER_NOW';
          entryPoint = `✅ CONFIRMED OVER (${r15OverPct.toFixed(0)}% last 15T): ENTER ${bestBarrier} NOW (1 Tick).`;
        } else {
          entryStatus = 'WAIT_TRIGGER';
          entryPoint = `⏳ ARMED ${bestBarrier}: Snipe immediately after next ≤4 pullback digit (1 Tick).`;
        }
        recommendation = `🔥 Confirmed Over Skew (${overPct}% / 15T ${r15OverPct.toFixed(0)}%): Target ${bestBarrier}.`;
      } else if (sampleSize >= 30 && underPct >= 60 && r15UnderPct >= 58) {
        bias = 'STRONG UNDER ❄️';
        bestBarrier = underPct >= 66 ? 'UNDER 6 (Confirmed Edge)' : 'UNDER 5';
        bestBarrierWinRate = Number(Math.min(72.0, underPct * 0.6 + r15UnderPct * 0.4).toFixed(1));
        const overInLast5 = recent5Digits.filter((d) => d >= 5).length;
        if (overInLast5 >= 3) {
          entryStatus = 'WAIT_TRIGGER';
          entryPoint = `🛡️ CLUSTER GUARD: ${overInLast5}/5 recent digits ≥5. Wait for 2 clean digits ≤4 before ${bestBarrier}.`;
        } else if (lastD >= 5) {
          entryStatus = 'ENTER_NOW';
          entryPoint = `🔥 PULLBACK TRIGGER (D${lastD}): Single ≥5 hit in ${underPct}% UNDER trend → ENTER ${bestBarrier} NOW (1 Tick)!`;
        } else if (r15UnderPct >= 66) {
          entryStatus = 'ENTER_NOW';
          entryPoint = `✅ CONFIRMED UNDER (${r15UnderPct.toFixed(0)}% last 15T): ENTER ${bestBarrier} NOW (1 Tick).`;
        } else {
          entryStatus = 'WAIT_TRIGGER';
          entryPoint = `⏳ ARMED ${bestBarrier}: Snipe immediately after next ≥5 pullback digit (1 Tick).`;
        }
        recommendation = `❄️ Confirmed Under Skew (${underPct}% / 15T ${r15UnderPct.toFixed(0)}%): Target ${bestBarrier}.`;
      } else if (sampleSize >= 30 && overPct >= 55 && r15OverPct >= 53) {
        bias = 'MODERATE OVER';
        bestBarrier = 'OVER 4';
        bestBarrierWinRate = Number(((overPct + r15OverPct) / 2).toFixed(1));
        entryStatus = 'WAIT_TRIGGER';
        entryPoint = `⏳ Moderate OVER (${overPct}%): Wait for ≥60% skew & a ≤4 pullback digit.`;
        recommendation = `Moderate Over pressure (${overPct}%). Wait for 60%+ confirmation.`;
      } else if (sampleSize >= 30 && underPct >= 55 && r15UnderPct >= 53) {
        bias = 'MODERATE UNDER';
        bestBarrier = 'UNDER 5';
        bestBarrierWinRate = Number(((underPct + r15UnderPct) / 2).toFixed(1));
        entryStatus = 'WAIT_TRIGGER';
        entryPoint = `⏳ Moderate UNDER (${underPct}%): Wait for ≥60% skew & a ≥5 pullback digit.`;
        recommendation = `Moderate Under pressure (${underPct}%). Wait for 60%+ confirmation.`;
      } else {
        lossPreventionTicks = 'DO NOT TRADE (CHOP)';
      }

      const ouScore = sampleSize < 30
        ? 0
        : Math.min(
            98,
            Math.round(
              edgeScore * 2.15 +
                (dualWindowAligned ? 20 : 0) +
                (sampleSize >= 50 ? 10 : 0) +
                (entryStatus === 'ENTER_NOW' ? 14 : entryStatus === 'WAIT_TRIGGER' ? 4 : 0)
            )
          );

      // 6. Pick Strongest Strategy Overall on this Volatility Market
      const candidates: Array<{
        mode: ScannerTradeMode;
        score: number;
        label: string;
        winRate: number;
        ready: boolean;
      }> = [];

      if (sampleSize >= 30) {
        if (overPct >= underPct && overPct >= 54) {
          candidates.push({
            mode: 'OVER',
            score: ouScore,
            label: `${bestBarrier !== 'WAIT' ? bestBarrier.replace(' (Confirmed Edge)', '') : 'OVER 4'} (${bestBarrierWinRate}%)`,
            winRate: bestBarrierWinRate,
            ready: entryStatus === 'ENTER_NOW',
          });
        } else if (underPct > overPct && underPct >= 54) {
          candidates.push({
            mode: 'UNDER',
            score: ouScore,
            label: `${bestBarrier !== 'WAIT' ? bestBarrier.replace(' (Confirmed Edge)', '') : 'UNDER 5'} (${bestBarrierWinRate}%)`,
            winRate: bestBarrierWinRate,
            ready: entryStatus === 'ENTER_NOW',
          });
        }

        if (eoDominantSide === 'EVEN' || eoDominantSide === 'ODD') {
          candidates.push({
            mode: eoDominantSide,
            score: eoScore,
            label: `${eoDominantSide} (${eoDominantPct}%)`,
            winRate: eoWinRate,
            ready: eoEntryStatus === 'ENTER_NOW',
          });
        }

        if (riseFallSide === 'RISE' || riseFallSide === 'FALL') {
          candidates.push({
            mode: riseFallSide,
            score: riseFallScore,
            label: `${riseFallSide} ${riseFallSide === 'RISE' ? '↑' : '↓'} (${riseFallSide === 'RISE' ? bullStrength : bearStrength}%)`,
            winRate: riseFallWinRate,
            ready: riseFallEntryStatus === 'ENTER_NOW',
          });
        }
      }

      candidates.sort((a, b) => {
        if (a.ready !== b.ready) return a.ready ? -1 : 1;
        return b.score - a.score;
      });

      const topCandidate = candidates[0];
      const overallStrengthScore = Math.max(ouScore, eoScore, riseFallScore);
      const bestTradeType: ScannerTradeMode = topCandidate && topCandidate.score >= 28 ? topCandidate.mode : 'WAIT';
      const bestTradeLabel = bestTradeType === 'WAIT' ? 'CHOP / WAIT' : topCandidate.label;
      const bestTradeWinRate = bestTradeType === 'WAIT' ? 50.0 : topCandidate.winRate;

      const accuracyConfidence = Number(
        Math.min(
          95.0,
          Math.max(
            42.0,
            48.0 +
              Math.max(edgeScore, eoEdgeScore, Math.abs(bullStrength - 50) * 0.9) * 1.2 +
              (dualWindowAligned || eoDualAligned || rfAlignedBull || rfAlignedBear ? 14.0 : 0) +
              (sampleSize >= 50 ? 6.0 : 0)
          )
        ).toFixed(1)
      );
      const readinessScore = Math.max(ouScore, eoScore, riseFallScore);

      const priceChangeDir: 'up' | 'down' | 'same' =
        prevPrice !== undefined ? (price > prevPrice ? 'up' : price < prevPrice ? 'down' : 'same') : 'same';

      return {
        symbol,
        displayName,
        category,
        pipSize,
        price,
        priceFormatted: price.toLocaleString(undefined, { minimumFractionDigits: pipSize, maximumFractionDigits: pipSize }),
        priceChangeDir,
        lastDigit: lastD,
        recentDigits: digits.slice(-16),
        overCount,
        underCount,
        overPct,
        underPct,
        streakCount,
        streakType,
        bestBarrier,
        bestBarrierWinRate,
        bias,
        recommendation,
        entryStatus,
        entryPoint,
        ouScore,
        evenPct,
        oddPct,
        eoDominantSide,
        eoDominantPct,
        eoRecentPct,
        eoEdgeScore,
        eoWinRate,
        eoBias,
        eoEntryStatus,
        eoEntryHint,
        eoScore,
        bullStrength,
        bearStrength,
        rfUpTickPct,
        rfDownTickPct,
        priceEfficiencyPct,
        priceStreakCount,
        priceStreakDir,
        riseFallSide,
        riseFallAction,
        riseFallWinRate,
        riseFallEntryStatus,
        riseFallHint,
        riseFallScore,
        coldDigit,
        coldDigitTicksAgo,
        differSafeWinRate,
        hotDigit,
        edgeScore,
        readinessScore,
        accuracyConfidence,
        overallStrengthScore,
        bestTradeType,
        bestTradeLabel,
        bestTradeWinRate,
        lossPreventionTicks,
        rank: 0,
        ticksReceived: Math.max(ticksCount, sampleSize),
        lastUpdatedTime: new Date().toLocaleTimeString(),
      };
    },
    []
  );

  // Sort by overall multi-strategy strength and tag #1 winners for Over, Under, Even/Odd, Rise/Fall, Differs
  const sortAndTag = useCallback((list: VolatilityScanItem[]): VolatilityScanItem[] => {
    const sorted = [...list].sort((a, b) => {
      const aReady = a.bestTradeType !== 'WAIT' ? 1 : 0;
      const bReady = b.bestTradeType !== 'WAIT' ? 1 : 0;
      if (aReady !== bReady) return bReady - aReady;
      return b.overallStrengthScore - a.overallStrengthScore;
    });
    sorted.forEach((it, idx) => {
      it.rank = idx + 1;
      it.isStrongestOverall = false;
      it.isStrongestOver = false;
      it.isStrongestUnder = false;
      it.isStrongestEvenOdd = false;
      it.isStrongestRiseFall = false;
      it.isStrongestDiffer = false;
    });

    if (sorted[0] && sorted[0].overallStrengthScore > 0) sorted[0].isStrongestOverall = true;
    const topOver = [...sorted].sort((a, b) => (b.overPct - a.overPct) || (b.ouScore - a.ouScore))[0];
    const topUnder = [...sorted].sort((a, b) => (b.underPct - a.underPct) || (b.ouScore - a.ouScore))[0];
    const topEO = [...sorted].sort((a, b) => (b.eoScore - a.eoScore) || (b.eoEdgeScore - a.eoEdgeScore))[0];
    const topRF = [...sorted].sort((a, b) => (b.riseFallScore - a.riseFallScore) || (Math.max(b.bullStrength, b.bearStrength) - Math.max(a.bullStrength, a.bearStrength)))[0];
    const topDiffer = [...sorted].sort((a, b) => b.differSafeWinRate - a.differSafeWinRate)[0];

    if (topOver && topOver.overPct > 50) topOver.isStrongestOver = true;
    if (topUnder && topUnder.underPct > 50) topUnder.isStrongestUnder = true;
    if (topEO && topEO.eoDominantPct > 51) topEO.isStrongestEvenOdd = true;
    if (topRF && Math.max(topRF.bullStrength, topRF.bearStrength) > 52) topRF.isStrongestRiseFall = true;
    if (topDiffer && topDiffer.differSafeWinRate >= 97.0) topDiffer.isStrongestDiffer = true;

    return sorted;
  }, []);

  // Initialize empty state awaiting real Deriv ticks (zero Math.random fake digits)
  useEffect(() => {
    const initialList: VolatilityScanItem[] = SCANNER_REGISTRY.map((reg) => {
      digitsCacheRef.current[reg.symbol] = [];
      pricesHistoryCacheRef.current[reg.symbol] = [];
      lastPriceCacheRef.current[reg.symbol] = reg.basePrice;
      return evaluateMarketMetrics(reg.symbol, reg.displayName, reg.category, reg.pipSize, reg.basePrice, [], []);
    });

    setItems(sortAndTag(initialList));
  }, [evaluateMarketMetrics, sortAndTag]);

  // Connect to Deriv Live WebSocket and subscribe to real 100-tick history + stream across all 28 markets
  useEffect(() => {
    let ws: WebSocket | null = null;
    let keepAliveInterval: ReturnType<typeof setInterval> | null = null;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
    let isDisposed = false;
    const connectStartTime = Date.now();

    const connectDerivWs = () => {
      if (isDisposed) return;
      try {
        setConnectionStatus('connecting');
        ws = new WebSocket('wss://ws.derivws.com/websockets/v3?app_id=1089');
        wsRef.current = ws;

        ws.onopen = () => {
          setLatencyMs(Math.max(14, Date.now() - connectStartTime));
          setConnectionStatus('connected');

          SCANNER_REGISTRY.forEach((entry, idx) => {
            setTimeout(() => {
              if (!isDisposed && ws && ws.readyState === WebSocket.OPEN) {
                ws.send(
                  JSON.stringify({
                    ticks_history: entry.symbol,
                    count: 100,
                    end: 'latest',
                    style: 'ticks',
                    subscribe: 1,
                  })
                );
              }
            }, idx * 90);
          });

          keepAliveInterval = setInterval(() => {
            if (ws && ws.readyState === WebSocket.OPEN) {
              ws.send(JSON.stringify({ ping: 1 }));
            }
          }, 20000);
        };

        ws.onmessage = (e) => {
          try {
            const data = JSON.parse(e.data);
            setTotalTicksReceived((c) => c + 1);
            setLastScanTime(new Date().toLocaleTimeString());

            // Historical 100 ticks
            if (data.msg_type === 'history' && data.history && Array.isArray(data.history.prices)) {
              const sym = data.echo_req?.ticks_history;
              if (sym) {
                const reg = SCANNER_REGISTRY.find((r) => r.symbol === sym);
                const pip = typeof data.pip_size === 'number' ? data.pip_size : reg?.pipSize || 2;
                const prices: number[] = data.history.prices.map(Number).filter((n: number) => Number.isFinite(n));
                const digits: number[] = prices.map((p) => extractLastDigit(p, pip));
                const latestPrice = prices[prices.length - 1] ?? reg?.basePrice ?? 0;

                digitsCacheRef.current[sym] = digits.slice(-100);
                pricesHistoryCacheRef.current[sym] = prices.slice(-100);
                lastPriceCacheRef.current[sym] = latestPrice;

                setItems((prev) => {
                  const updated = prev.map((item) => {
                    if (item.symbol === sym) {
                      const updatedItem = evaluateMarketMetrics(
                        item.symbol,
                        item.displayName,
                        item.category,
                        pip,
                        latestPrice,
                        digitsCacheRef.current[sym],
                        pricesHistoryCacheRef.current[sym],
                        prices[prices.length - 2],
                        digits.length
                      );
                      if (
                        updatedItem.ticksReceived >= 30 &&
                        (updatedItem.entryStatus === 'ENTER_NOW' ||
                          updatedItem.eoEntryStatus === 'ENTER_NOW' ||
                          updatedItem.riseFallEntryStatus === 'ENTER_NOW')
                      ) {
                        playSignalChime();
                      }
                      return updatedItem;
                    }
                    return item;
                  });
                  return sortAndTag(updated);
                });
              }
            }

            // Streaming live tick
            if (data.msg_type === 'tick' && data.tick) {
              const sym = data.tick.symbol;
              const quote = Number(data.tick.quote);
              const pip = typeof data.tick.pip_size === 'number' ? data.tick.pip_size : 2;
              const newDigit = extractLastDigit(quote, pip);

              const updatedDigits = [...(digitsCacheRef.current[sym] || []), newDigit].slice(-100);
              const updatedPrices = [...(pricesHistoryCacheRef.current[sym] || []), quote].slice(-100);
              const prevPrice = lastPriceCacheRef.current[sym] ?? quote;

              digitsCacheRef.current[sym] = updatedDigits;
              pricesHistoryCacheRef.current[sym] = updatedPrices;
              lastPriceCacheRef.current[sym] = quote;

              setItems((prev) => {
                const updated = prev.map((item) => {
                  if (item.symbol === sym) {
                    const newItem = evaluateMarketMetrics(
                      item.symbol,
                      item.displayName,
                      item.category,
                      pip,
                      quote,
                      updatedDigits,
                      updatedPrices,
                      prevPrice,
                      item.ticksReceived + 1
                    );
                    if (
                      newItem.ticksReceived >= 30 &&
                      (newItem.entryStatus === 'ENTER_NOW' ||
                        newItem.eoEntryStatus === 'ENTER_NOW' ||
                        newItem.riseFallEntryStatus === 'ENTER_NOW')
                    ) {
                      playSignalChime();
                    }
                    return newItem;
                  }
                  return item;
                });
                return sortAndTag(updated);
              });
            }
          } catch {
            // ignore
          }
        };

        ws.onerror = () => setConnectionStatus('fallback');
        ws.onclose = () => {
          setConnectionStatus('connecting');
          if (!isDisposed) reconnectTimer = setTimeout(connectDerivWs, 3000);
        };
      } catch {
        setConnectionStatus('fallback');
      }
    };

    connectDerivWs();

    return () => {
      isDisposed = true;
      if (keepAliveInterval) clearInterval(keepAliveInterval);
      if (reconnectTimer) clearTimeout(reconnectTimer);
      if (ws) {
        try {
          ws.close();
        } catch {}
      }
    };
  }, [evaluateMarketMetrics, sortAndTag, playSignalChime, scanTriggerSeq]);

  // Top summary leaders across all 4 strategy families + Differs
  const topOverallMarket = useMemo(() => items[0], [items]);

  const topOverMarket = useMemo(() => {
    return [...items].sort((a, b) => (b.overPct - a.overPct) || (b.ouScore - a.ouScore))[0];
  }, [items]);

  const topUnderMarket = useMemo(() => {
    return [...items].sort((a, b) => (b.underPct - a.underPct) || (b.ouScore - a.ouScore))[0];
  }, [items]);

  const topEvenOddMarket = useMemo(() => {
    return [...items].sort((a, b) => (b.eoScore - a.eoScore) || (b.eoEdgeScore - a.eoEdgeScore))[0];
  }, [items]);

  const topRiseFallMarket = useMemo(() => {
    return [...items].sort(
      (a, b) =>
        (b.riseFallScore - a.riseFallScore) ||
        (Math.max(b.bullStrength, b.bearStrength) - Math.max(a.bullStrength, a.bearStrength))
    )[0];
  }, [items]);

  const topDifferMarket = useMemo(() => {
    return [...items].sort((a, b) => b.differSafeWinRate - a.differSafeWinRate)[0];
  }, [items]);

  // Filtered & sorted list tailored to the chosen trade mode
  const filteredItems = useMemo(() => {
    if (filter === 'over') {
      return [...items].filter((it) => it.overPct >= 52).sort((a, b) => b.overPct - a.overPct);
    }
    if (filter === 'under') {
      return [...items].filter((it) => it.underPct >= 52).sort((a, b) => b.underPct - a.underPct);
    }
    if (filter === 'even_odd') {
      return [...items].sort((a, b) => (b.eoScore - a.eoScore) || (b.eoDominantPct - a.eoDominantPct));
    }
    if (filter === 'rise_fall') {
      return [...items].sort(
        (a, b) =>
          (b.riseFallScore - a.riseFallScore) ||
          (Math.max(b.bullStrength, b.bearStrength) - Math.max(a.bullStrength, a.bearStrength))
      );
    }
    if (filter === 'differ') {
      return [...items].sort((a, b) => b.differSafeWinRate - a.differSafeWinRate);
    }
    if (filter === '1s') {
      return items.filter((it) => it.category === '1s');
    }
    if (filter === 'standard') {
      return items.filter((it) => it.category === 'standard');
    }
    return items;
  }, [items, filter]);

  const handleSwitchToMarket = (symbol: string, bestTrade?: ScannerTradeMode) => {
    onSelectMarket(symbol, bestTrade);
    const tradeTxt = bestTrade && bestTrade !== 'WAIT' ? ` (${bestTrade} Setup Ready)` : '';
    setSelectedItemToast(`⚡ Switched to ${symbol}${tradeTxt}! Live Feed & Terminals Synced.`);
    setTimeout(() => setSelectedItemToast(''), 3000);
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      {/* SCANNER HEADER BANNER */}
      <div
        className="box"
        style={{
          background:
            theme === 'light'
              ? 'linear-gradient(135deg, #f0fdfa 0%, #ffffff 100%)'
              : 'linear-gradient(135deg, rgba(16, 24, 40, 0.95) 0%, rgba(15, 30, 50, 0.98) 100%)',
          border: theme === 'light' ? '1.5px solid #0284c7' : '1.5px solid #00ffcc',
          boxShadow: theme === 'light' ? '0 4px 15px rgba(2, 132, 199, 0.12)' : '0 0 30px rgba(0, 255, 204, 0.15)',
          padding: 16,
          borderRadius: 12,
        }}
      >
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            flexWrap: 'wrap',
            gap: 10,
            borderBottom: theme === 'light' ? '1px solid #e2e8f0' : '1px solid rgba(255,255,255,0.1)',
            paddingBottom: 12,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <span style={{ fontSize: 30 }}>📡</span>
            <div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                <span
                  style={{
                    fontSize: 18,
                    fontWeight: 900,
                    color: theme === 'light' ? '#0f172a' : '#00ffcc',
                    letterSpacing: '0.5px',
                  }}
                >
                  MULTI-VOLATILITY LIVE SCANNER (OVER/UNDER • EVEN/ODD • RISE/FALL)
                </span>
                <span
                  style={{
                    fontSize: 10,
                    fontWeight: 800,
                    background: connectionStatus === 'connected' ? '#10b981' : '#f59e0b',
                    color: '#fff',
                    padding: '2px 8px',
                    borderRadius: 4,
                    display: 'flex',
                    alignItems: 'center',
                    gap: 4,
                  }}
                >
                  <span
                    style={{
                      width: 6,
                      height: 6,
                      borderRadius: '50%',
                      background: '#fff',
                      animation: 'firePulse 1.2s infinite',
                    }}
                  />
                  {connectionStatus === 'connected' ? '● LIVE WSS CONNECTED' : '● SYNCING FEED'}
                </span>
                <span
                  style={{
                    fontSize: 10,
                    fontWeight: 700,
                    color: '#94a3b8',
                    background: 'rgba(255,255,255,0.06)',
                    padding: '2px 6px',
                    borderRadius: 4,
                  }}
                >
                  {items.length} MARKETS • 100T WINDOW
                </span>
              </div>
              <div style={{ fontSize: 11, color: theme === 'light' ? '#64748b' : '#94a3b8', marginTop: 3 }}>
                Finds the strongest live Volatility to trade <b>Over / Under</b>, <b>Even / Odd</b>, <b>Rise / Fall</b> (real EMA + price ER), &amp; <b>98% Safe Differs</b>.
              </div>
            </div>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
            <button
              onClick={() => {
                setLastScanTime('Updating 100T...');
                setScanTriggerSeq((s) => s + 1);
                setSelectedItemToast('🔄 Refreshing 100-tick live Over/Under, Even/Odd & Rise/Fall analysis across all 28 markets...');
                setTimeout(() => setSelectedItemToast(''), 2500);
              }}
              style={{
                background: 'linear-gradient(135deg, #10b981 0%, #0284c7 100%)',
                color: '#fff',
                border: 'none',
                borderRadius: 20,
                padding: '5px 12px',
                fontSize: 11,
                fontWeight: 800,
                cursor: 'pointer',
                display: 'flex',
                alignItems: 'center',
                gap: 5,
                boxShadow: '0 0 10px rgba(16, 185, 129, 0.35)',
              }}
              title="Re-fetch 100 live ticks and recalculate all 28 scanner markets"
            >
              <span>🔄 Update Scan</span>
            </button>
            <button
              onClick={() => setSoundAlerts(!soundAlerts)}
              style={{
                background: soundAlerts ? 'rgba(16, 185, 129, 0.15)' : 'rgba(100, 116, 139, 0.15)',
                color: soundAlerts ? '#10b981' : '#94a3b8',
                border: soundAlerts ? '1px solid #10b981' : '1px solid #475569',
                borderRadius: 20,
                padding: '4px 10px',
                fontSize: 11,
                fontWeight: 700,
                cursor: 'pointer',
                display: 'flex',
                alignItems: 'center',
                gap: 5,
              }}
              title="Toggle audio alert chime on high-confluence trading setup"
            >
              <span>{soundAlerts ? '🔊 Sound Alerts ON' : '🔇 Alerts MUTED'}</span>
            </button>

            <div style={{ textAlign: 'right' }}>
              <div style={{ fontSize: 10, color: theme === 'light' ? '#64748b' : '#94a3b8' }}>LIVE FEED TELEMETRY</div>
              <div style={{ fontSize: 12, fontWeight: 800, color: '#00ffcc', fontFamily: 'monospace' }}>
                {totalTicksReceived} Ticks • {latencyMs}ms • {lastScanTime}
              </div>
            </div>
          </div>
        </div>

        {/* FEEDBACK TOAST */}
        {selectedItemToast && (
          <div
            style={{
              marginTop: 10,
              padding: '8px 14px',
              borderRadius: 6,
              background: '#047857',
              color: '#fff',
              fontSize: 12,
              fontWeight: 800,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              boxShadow: '0 0 12px rgba(16, 185, 129, 0.4)',
            }}
          >
            <span>{selectedItemToast}</span>
            <span>✓</span>
          </div>
        )}

        {/* 🏆 #1 STRONGEST OVERALL VOLATILITY SPOTLIGHT */}
        {topOverallMarket && (
          <div
            style={{
              marginTop: 12,
              padding: '12px 14px',
              borderRadius: 10,
              background:
                theme === 'light'
                  ? 'linear-gradient(135deg, #ecfeff 0%, #f0fdf4 100%)'
                  : 'linear-gradient(135deg, rgba(0, 255, 204, 0.14) 0%, rgba(16, 185, 129, 0.14) 100%)',
              border: '2px solid #00ffcc',
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              flexWrap: 'wrap',
              gap: 12,
            }}
          >
            <div>
              <div style={{ fontSize: 10, fontWeight: 900, color: '#00ffcc', letterSpacing: '0.6px', textTransform: 'uppercase' }}>
                🏆 #1 STRONGEST VOLATILITY TO TRADE RIGHT NOW (ACROSS ALL 28 MARKETS)
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', marginTop: 4 }}>
                <span style={{ fontSize: 20, fontWeight: 900, color: theme === 'light' ? '#0f172a' : '#fff' }}>
                  {topOverallMarket.displayName}
                </span>
                <span
                  style={{
                    fontSize: 12,
                    fontWeight: 900,
                    background: topOverallMarket.bestTradeType === 'WAIT' ? '#f59e0b' : '#10b981',
                    color: '#07111a',
                    padding: '3px 9px',
                    borderRadius: 6,
                  }}
                >
                  BEST TRADE: {topOverallMarket.bestTradeLabel}
                </span>
                <span style={{ fontSize: 12, fontWeight: 800, color: '#ffd700' }}>
                  Score {topOverallMarket.overallStrengthScore}/100 • Accuracy {topOverallMarket.accuracyConfidence}%
                </span>
              </div>
              <div style={{ fontSize: 11, color: theme === 'light' ? '#334155' : '#cbd5e1', marginTop: 4 }}>
                {topOverallMarket.bestTradeType === 'RISE' || topOverallMarket.bestTradeType === 'FALL'
                  ? topOverallMarket.riseFallHint
                  : topOverallMarket.bestTradeType === 'EVEN' || topOverallMarket.bestTradeType === 'ODD'
                    ? topOverallMarket.eoEntryHint
                    : topOverallMarket.entryPoint}
              </div>
            </div>

            <button
              onClick={() => handleSwitchToMarket(topOverallMarket.symbol, topOverallMarket.bestTradeType)}
              style={{
                background: 'linear-gradient(135deg, #00ffcc 0%, #10b981 100%)',
                color: '#06201a',
                border: 'none',
                borderRadius: 8,
                padding: '9px 16px',
                fontSize: 12,
                fontWeight: 900,
                cursor: 'pointer',
                whiteSpace: 'nowrap',
                boxShadow: '0 0 14px rgba(0, 255, 204, 0.35)',
              }}
            >
              ⚡ Switch &amp; Trade {topOverallMarket.displayName} ➔
            </button>
          </div>
        )}

        {/* TOP STRATEGY LEADERS GRID: OVER, UNDER, EVEN/ODD, RISE/FALL, DIFFERS */}
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 10, marginTop: 12 }}>
          {/* 1. Top Over Pick */}
          <div
            style={{
              background: theme === 'light' ? '#ecfdf5' : 'rgba(16, 185, 129, 0.11)',
              border: '1.5px solid #10b981',
              borderRadius: 10,
              padding: 11,
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 5 }}>
              <span style={{ fontSize: 10.5, fontWeight: 900, color: '#10b981', textTransform: 'uppercase' }}>
                🥇 #1 STRONGEST OVER
              </span>
              <span style={{ fontSize: 10, fontWeight: 800, background: '#10b981', color: '#fff', padding: '1px 6px', borderRadius: 4 }}>
                {topOverMarket?.overPct ?? 50}%
              </span>
            </div>
            <div style={{ fontSize: 16, fontWeight: 900, color: theme === 'light' ? '#0f172a' : '#fff' }}>
              {topOverMarket?.displayName || 'Scanning...'}
            </div>
            <div style={{ fontSize: 10.5, color: theme === 'light' ? '#047857' : '#6ee7b7', marginTop: 2 }}>
              Target: <b>{topOverMarket?.bestBarrier || 'OVER 4'}</b> • Win <b>{topOverMarket?.bestBarrierWinRate}%</b>
            </div>
            <button
              onClick={() => topOverMarket && handleSwitchToMarket(topOverMarket.symbol, 'OVER')}
              style={{
                width: '100%',
                marginTop: 8,
                background: '#10b981',
                color: '#fff',
                border: 'none',
                borderRadius: 6,
                padding: '6px 8px',
                fontSize: 11,
                fontWeight: 800,
                cursor: 'pointer',
              }}
            >
              ⚡ Trade Over ({topOverMarket?.symbol}) ➔
            </button>
          </div>

          {/* 2. Top Under Pick */}
          <div
            style={{
              background: theme === 'light' ? '#eff6ff' : 'rgba(56, 189, 248, 0.11)',
              border: '1.5px solid #38bdf8',
              borderRadius: 10,
              padding: 11,
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 5 }}>
              <span style={{ fontSize: 10.5, fontWeight: 900, color: '#38bdf8', textTransform: 'uppercase' }}>
                🥇 #1 STRONGEST UNDER
              </span>
              <span style={{ fontSize: 10, fontWeight: 800, background: '#0284c7', color: '#fff', padding: '1px 6px', borderRadius: 4 }}>
                {topUnderMarket?.underPct ?? 50}%
              </span>
            </div>
            <div style={{ fontSize: 16, fontWeight: 900, color: theme === 'light' ? '#0f172a' : '#fff' }}>
              {topUnderMarket?.displayName || 'Scanning...'}
            </div>
            <div style={{ fontSize: 10.5, color: theme === 'light' ? '#0369a1' : '#7dd3fc', marginTop: 2 }}>
              Target: <b>{topUnderMarket?.bestBarrier || 'UNDER 5'}</b> • Win <b>{topUnderMarket?.bestBarrierWinRate}%</b>
            </div>
            <button
              onClick={() => topUnderMarket && handleSwitchToMarket(topUnderMarket.symbol, 'UNDER')}
              style={{
                width: '100%',
                marginTop: 8,
                background: '#0284c7',
                color: '#fff',
                border: 'none',
                borderRadius: 6,
                padding: '6px 8px',
                fontSize: 11,
                fontWeight: 800,
                cursor: 'pointer',
              }}
            >
              ⚡ Trade Under ({topUnderMarket?.symbol}) ➔
            </button>
          </div>

          {/* 3. Top Even / Odd Pick */}
          <div
            style={{
              background: theme === 'light' ? '#faf5ff' : 'rgba(168, 85, 247, 0.12)',
              border: '1.5px solid #a855f7',
              borderRadius: 10,
              padding: 11,
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 5 }}>
              <span style={{ fontSize: 10.5, fontWeight: 900, color: '#c084fc', textTransform: 'uppercase' }}>
                ⚡ #1 STRONGEST EVEN / ODD
              </span>
              <span style={{ fontSize: 10, fontWeight: 800, background: '#9333ea', color: '#fff', padding: '1px 6px', borderRadius: 4 }}>
                {topEvenOddMarket?.eoDominantPct ?? 50}% {topEvenOddMarket?.eoDominantSide || 'E/O'}
              </span>
            </div>
            <div style={{ fontSize: 16, fontWeight: 900, color: theme === 'light' ? '#0f172a' : '#fff' }}>
              {topEvenOddMarket?.displayName || 'Scanning...'}
            </div>
            <div style={{ fontSize: 10.5, color: theme === 'light' ? '#7e22ce' : '#d8b4fe', marginTop: 2 }}>
              {topEvenOddMarket?.eoBias || 'Calibrating'} • 15T: <b>{topEvenOddMarket?.eoRecentPct ?? 50}%</b>
            </div>
            <button
              onClick={() =>
                topEvenOddMarket &&
                handleSwitchToMarket(
                  topEvenOddMarket.symbol,
                  topEvenOddMarket.eoDominantSide === 'ODD' ? 'ODD' : 'EVEN'
                )
              }
              style={{
                width: '100%',
                marginTop: 8,
                background: '#9333ea',
                color: '#fff',
                border: 'none',
                borderRadius: 6,
                padding: '6px 8px',
                fontSize: 11,
                fontWeight: 800,
                cursor: 'pointer',
              }}
            >
              ⚡ Trade {topEvenOddMarket?.eoDominantSide !== 'BALANCED' ? topEvenOddMarket?.eoDominantSide : 'Even/Odd'} ({topEvenOddMarket?.symbol}) ➔
            </button>
          </div>

          {/* 4. Top Rise / Fall Pick */}
          <div
            style={{
              background: theme === 'light' ? '#fff7ed' : 'rgba(249, 115, 22, 0.12)',
              border: '1.5px solid #f97316',
              borderRadius: 10,
              padding: 11,
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 5 }}>
              <span style={{ fontSize: 10.5, fontWeight: 900, color: '#fb923c', textTransform: 'uppercase' }}>
                📈 #1 STRONGEST RISE / FALL
              </span>
              <span
                style={{
                  fontSize: 10,
                  fontWeight: 800,
                  background: topRiseFallMarket?.riseFallSide === 'FALL' ? '#dc2626' : '#ea580c',
                  color: '#fff',
                  padding: '1px 6px',
                  borderRadius: 4,
                }}
              >
                {topRiseFallMarket?.riseFallSide === 'FALL'
                  ? `FALL ${topRiseFallMarket.bearStrength}%`
                  : `RISE ${topRiseFallMarket?.bullStrength ?? 50}%`}
              </span>
            </div>
            <div style={{ fontSize: 16, fontWeight: 900, color: theme === 'light' ? '#0f172a' : '#fff' }}>
              {topRiseFallMarket?.displayName || 'Scanning...'}
            </div>
            <div style={{ fontSize: 10.5, color: theme === 'light' ? '#c2410c' : '#fed7aa', marginTop: 2 }}>
              {topRiseFallMarket?.riseFallAction || 'Scanning'} • ER: <b>{topRiseFallMarket?.priceEfficiencyPct ?? 0}%</b>
            </div>
            <button
              onClick={() =>
                topRiseFallMarket &&
                handleSwitchToMarket(
                  topRiseFallMarket.symbol,
                  topRiseFallMarket.riseFallSide === 'FALL' ? 'FALL' : 'RISE'
                )
              }
              style={{
                width: '100%',
                marginTop: 8,
                background: topRiseFallMarket?.riseFallSide === 'FALL' ? '#dc2626' : '#ea580c',
                color: '#fff',
                border: 'none',
                borderRadius: 6,
                padding: '6px 8px',
                fontSize: 11,
                fontWeight: 800,
                cursor: 'pointer',
              }}
            >
              ⚡ Trade {topRiseFallMarket?.riseFallSide !== 'WAIT' ? topRiseFallMarket?.riseFallSide : 'Rise/Fall'} ({topRiseFallMarket?.symbol}) ➔
            </button>
          </div>

          {/* 5. Top 98% Differ Shield Pick */}
          <div
            style={{
              background: theme === 'light' ? '#fffbeb' : 'rgba(255, 215, 0, 0.08)',
              border: '1.5px solid #ffd700',
              borderRadius: 10,
              padding: 11,
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 5 }}>
              <span style={{ fontSize: 10.5, fontWeight: 900, color: '#ffd700', textTransform: 'uppercase' }}>
                🛡️ #1 SAFEST DIFFERS
              </span>
              <span style={{ fontSize: 10, fontWeight: 800, background: '#d97706', color: '#fff', padding: '1px 6px', borderRadius: 4 }}>
                {topDifferMarket?.differSafeWinRate}% SAFE
              </span>
            </div>
            <div style={{ fontSize: 16, fontWeight: 900, color: theme === 'light' ? '#0f172a' : '#fff' }}>
              {topDifferMarket?.displayName || 'Scanning...'}
            </div>
            <div style={{ fontSize: 10.5, color: theme === 'light' ? '#b45309' : '#fde68a', marginTop: 2 }}>
              Target: <b>DIFFERS {topDifferMarket?.coldDigit}</b> ({topDifferMarket?.coldDigitTicksAgo}t dormant)
            </div>
            <button
              onClick={() => topDifferMarket && handleSwitchToMarket(topDifferMarket.symbol)}
              style={{
                width: '100%',
                marginTop: 8,
                background: '#d97706',
                color: '#fff',
                border: 'none',
                borderRadius: 6,
                padding: '6px 8px',
                fontSize: 11,
                fontWeight: 800,
                cursor: 'pointer',
              }}
            >
              ⚡ Trade Differs ({topDifferMarket?.symbol}) ➔
            </button>
          </div>
        </div>

        {/* STRATEGY & MARKET FILTER BAR */}
        <div
          style={{
            display: 'flex',
            gap: 6,
            marginTop: 14,
            flexWrap: 'wrap',
            borderTop: theme === 'light' ? '1px solid #e2e8f0' : '1px solid rgba(255,255,255,0.1)',
            paddingTop: 12,
          }}
        >
          {[
            { id: 'all', label: `🏆 Strongest Overall (${items.length})` },
            { id: 'over', label: '🔥 Strongest Over (5–9)' },
            { id: 'under', label: '❄️ Strongest Under (0–4)' },
            { id: 'even_odd', label: '⚡ Strongest Even / Odd' },
            { id: 'rise_fall', label: '📈 Strongest Rise / Fall' },
            { id: 'differ', label: '🛡️ 98% Safe Differs' },
            { id: '1s', label: '⏱️ 1-Sec Volatilities (1s)' },
            { id: 'standard', label: '📊 Standard Volatilities' },
          ].map((f) => (
            <button
              key={f.id}
              onClick={() => setFilter(f.id as ScannerFilterMode)}
              style={{
                background:
                  filter === f.id
                    ? theme === 'light'
                      ? '#0284c7'
                      : '#00ffcc'
                    : theme === 'light'
                      ? '#f1f5f9'
                      : '#1e293b',
                color: filter === f.id ? (theme === 'light' ? '#ffffff' : '#070b14') : theme === 'light' ? '#475569' : '#cbd5e1',
                border: filter === f.id ? '1px solid #00ffcc' : theme === 'light' ? '1px solid #cbd5e1' : '1px solid #334155',
                borderRadius: 20,
                padding: '5px 12px',
                fontSize: 11,
                fontWeight: 700,
                cursor: 'pointer',
                transition: 'all 0.15s ease',
              }}
            >
              {f.label}
            </button>
          ))}
        </div>
      </div>

      {/* SCANNER CARDS GRID */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(340px, 1fr))', gap: 12 }}>
        {filteredItems.map((item, idx) => {
          const isActive = item.symbol === currentActiveVol;
          const isOverBiased = item.overPct >= 54;
          const isUnderBiased = item.underPct >= 54;
          const cardAccent =
            item.bestTradeType === 'RISE' || item.bestTradeType === 'OVER'
              ? '#10b981'
              : item.bestTradeType === 'UNDER'
                ? '#38bdf8'
                : item.bestTradeType === 'EVEN' || item.bestTradeType === 'ODD'
                  ? '#a855f7'
                  : item.bestTradeType === 'FALL'
                    ? '#ef4444'
                    : '#f59e0b';

          return (
            <div
              key={item.symbol}
              style={{
                background: theme === 'light' ? '#ffffff' : '#141d30',
                border: isActive
                  ? '2px solid #00ffcc'
                  : item.isStrongestOverall
                    ? '2px solid #00ffcc'
                    : item.isStrongestRiseFall && filter === 'rise_fall'
                      ? '2px solid #f97316'
                      : item.isStrongestEvenOdd && filter === 'even_odd'
                        ? '2px solid #a855f7'
                        : item.isStrongestOver
                          ? '2px solid #10b981'
                          : item.isStrongestUnder
                            ? '2px solid #38bdf8'
                            : theme === 'light'
                              ? '1px solid #e2e8f0'
                              : '1px solid #233454',
                borderRadius: 12,
                padding: 14,
                boxShadow: isActive
                  ? '0 0 18px rgba(0, 255, 204, 0.35)'
                  : theme === 'light'
                    ? '0 2px 8px rgba(0,0,0,0.05)'
                    : '0 4px 14px rgba(0,0,0,0.25)',
                display: 'flex',
                flexDirection: 'column',
                justifyContent: 'space-between',
                gap: 8,
              }}
            >
              <div>
                {/* Header row */}
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: 6 }}>
                  <div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 5, flexWrap: 'wrap' }}>
                      <span
                        style={{
                          fontSize: 10,
                          fontWeight: 900,
                          color: theme === 'light' ? '#475569' : '#94a3b8',
                          background: theme === 'light' ? '#f1f5f9' : '#0b1324',
                          padding: '1px 5px',
                          borderRadius: 4,
                        }}
                      >
                        #{idx + 1}
                      </span>
                      <span style={{ fontSize: 15, fontWeight: 900, color: theme === 'light' ? '#0f172a' : '#fff' }}>
                        {item.displayName}
                      </span>
                      {isActive && (
                        <span style={{ fontSize: 9, fontWeight: 800, background: '#00ffcc', color: '#000', padding: '1px 5px', borderRadius: 4 }}>
                          ACTIVE
                        </span>
                      )}
                      {item.isStrongestOverall && (
                        <span style={{ fontSize: 9, fontWeight: 800, background: '#00ffcc', color: '#06201a', padding: '1px 5px', borderRadius: 4 }}>
                          #1 OVERALL 🏆
                        </span>
                      )}
                      {item.isStrongestOver && (
                        <span style={{ fontSize: 9, fontWeight: 800, background: '#10b981', color: '#fff', padding: '1px 5px', borderRadius: 4 }}>
                          TOP OVER 🔥
                        </span>
                      )}
                      {item.isStrongestUnder && (
                        <span style={{ fontSize: 9, fontWeight: 800, background: '#0284c7', color: '#fff', padding: '1px 5px', borderRadius: 4 }}>
                          TOP UNDER ❄️
                        </span>
                      )}
                      {item.isStrongestEvenOdd && (
                        <span style={{ fontSize: 9, fontWeight: 800, background: '#9333ea', color: '#fff', padding: '1px 5px', borderRadius: 4 }}>
                          TOP E/O ⚡
                        </span>
                      )}
                      {item.isStrongestRiseFall && (
                        <span style={{ fontSize: 9, fontWeight: 800, background: '#ea580c', color: '#fff', padding: '1px 5px', borderRadius: 4 }}>
                          TOP R/F 📈
                        </span>
                      )}
                    </div>
                    <div style={{ fontSize: 10, color: theme === 'light' ? '#64748b' : '#94a3b8', marginTop: 3 }}>
                      Price:{' '}
                      <b
                        style={{
                          color:
                            item.priceChangeDir === 'up'
                              ? '#00ff99'
                              : item.priceChangeDir === 'down'
                                ? '#ff5555'
                                : theme === 'light'
                                  ? '#0f172a'
                                  : '#fff',
                        }}
                      >
                        {item.priceFormatted}
                      </b>{' '}
                      | Last Digit: <b style={{ color: '#ffd700', fontSize: 13 }}>{item.lastDigit}</b>
                    </div>
                  </div>

                  <div style={{ textAlign: 'right' }}>
                    <span
                      style={{
                        fontSize: 10,
                        fontWeight: 900,
                        color: cardAccent,
                        background: `${cardAccent}22`,
                        border: `1px solid ${cardAccent}55`,
                        padding: '2px 6px',
                        borderRadius: 4,
                        whiteSpace: 'nowrap',
                      }}
                    >
                      {item.bestTradeLabel}
                    </span>
                    <div style={{ fontSize: 10, color: theme === 'light' ? '#64748b' : '#94a3b8', marginTop: 2 }}>
                      Strength: <b style={{ color: '#00ffcc' }}>{item.overallStrengthScore}/100</b>
                    </div>
                  </div>
                </div>

                {/* 1. OVER / UNDER DUAL METER */}
                <div style={{ marginTop: 6 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 10.5, fontWeight: 800, marginBottom: 2 }}>
                    <span style={{ color: '#10b981' }}>OVER (5–9): {item.overPct}%</span>
                    <span style={{ color: '#94a3b8', fontSize: 9.5 }}>{item.bestBarrier}</span>
                    <span style={{ color: '#38bdf8' }}>UNDER (0–4): {item.underPct}%</span>
                  </div>
                  <div style={{ height: 7, width: '100%', background: '#1e293b', borderRadius: 4, overflow: 'hidden', display: 'flex' }}>
                    <div style={{ width: `${item.overPct}%`, background: 'linear-gradient(90deg, #10b981 0%, #059669 100%)', transition: 'width 0.35s ease' }} />
                    <div style={{ width: `${item.underPct}%`, background: 'linear-gradient(90deg, #0284c7 0%, #38bdf8 100%)', transition: 'width 0.35s ease' }} />
                  </div>
                </div>

                {/* 2. EVEN / ODD DUAL METER */}
                <div style={{ marginTop: 6 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 10.5, fontWeight: 800, marginBottom: 2 }}>
                    <span style={{ color: '#c084fc' }}>EVEN: {item.evenPct}%</span>
                    <span style={{ color: '#94a3b8', fontSize: 9.5 }}>{item.eoBias} (15T {item.eoRecentPct}%)</span>
                    <span style={{ color: '#f472b6' }}>ODD: {item.oddPct}%</span>
                  </div>
                  <div style={{ height: 7, width: '100%', background: '#1e293b', borderRadius: 4, overflow: 'hidden', display: 'flex' }}>
                    <div style={{ width: `${item.evenPct}%`, background: 'linear-gradient(90deg, #9333ea 0%, #c084fc 100%)', transition: 'width 0.35s ease' }} />
                    <div style={{ width: `${item.oddPct}%`, background: 'linear-gradient(90deg, #db2777 0%, #f472b6 100%)', transition: 'width 0.35s ease' }} />
                  </div>
                </div>

                {/* 3. RISE / FALL PRICE MOMENTUM METER */}
                <div style={{ marginTop: 6, marginBottom: 8 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 10.5, fontWeight: 800, marginBottom: 2 }}>
                    <span style={{ color: '#22c55e' }}>RISE ↑: {item.bullStrength}%</span>
                    <span style={{ color: '#94a3b8', fontSize: 9.5 }}>{item.riseFallAction} (ER {item.priceEfficiencyPct}%)</span>
                    <span style={{ color: '#ef4444' }}>FALL ↓: {item.bearStrength}%</span>
                  </div>
                  <div style={{ height: 7, width: '100%', background: '#1e293b', borderRadius: 4, overflow: 'hidden', display: 'flex' }}>
                    <div style={{ width: `${item.bullStrength}%`, background: 'linear-gradient(90deg, #16a34a 0%, #22c55e 100%)', transition: 'width 0.35s ease' }} />
                    <div style={{ width: `${item.bearStrength}%`, background: 'linear-gradient(90deg, #dc2626 0%, #ef4444 100%)', transition: 'width 0.35s ease' }} />
                  </div>
                </div>

                {/* Compact 3-Column Strategy Matrix */}
                <div
                  style={{
                    display: 'grid',
                    gridTemplateColumns: 'repeat(3, 1fr)',
                    gap: 6,
                    background: theme === 'light' ? '#f8fafc' : '#0b1324',
                    border: theme === 'light' ? '1px solid #e2e8f0' : '1px solid #1e293b',
                    padding: '7px',
                    borderRadius: 8,
                    marginBottom: 8,
                    textAlign: 'center',
                    fontSize: 10,
                  }}
                >
                  <div>
                    <div style={{ color: '#94a3b8', fontSize: 9 }}>OVER / UNDER</div>
                    <div style={{ fontWeight: 800, color: isOverBiased ? '#10b981' : isUnderBiased ? '#38bdf8' : '#ffd700', fontSize: 10.5 }}>
                      {item.bestBarrier === 'WAIT' ? 'WAIT' : item.bestBarrier.replace(' (Confirmed Edge)', '')}
                    </div>
                    <div style={{ color: '#64748b', fontSize: 9 }}>Score {item.ouScore}</div>
                  </div>
                  <div>
                    <div style={{ color: '#94a3b8', fontSize: 9 }}>EVEN / ODD</div>
                    <div style={{ fontWeight: 800, color: '#c084fc', fontSize: 10.5 }}>
                      {item.eoDominantSide} {item.eoDominantPct}%
                    </div>
                    <div style={{ color: '#64748b', fontSize: 9 }}>Score {item.eoScore}</div>
                  </div>
                  <div>
                    <div style={{ color: '#94a3b8', fontSize: 9 }}>RISE / FALL</div>
                    <div style={{ fontWeight: 800, color: item.riseFallSide === 'RISE' ? '#22c55e' : item.riseFallSide === 'FALL' ? '#ef4444' : '#94a3b8', fontSize: 10.5 }}>
                      {item.riseFallSide === 'WAIT' ? 'CHOP' : `${item.riseFallSide} ${item.riseFallSide === 'RISE' ? item.bullStrength : item.bearStrength}%`}
                    </div>
                    <div style={{ color: '#64748b', fontSize: 9 }}>Diff != {item.coldDigit} ({item.differSafeWinRate}%)</div>
                  </div>
                </div>

                {/* Recent Digits Tape */}
                <div style={{ display: 'flex', gap: 3, alignItems: 'center', marginBottom: 8, overflowX: 'auto', paddingBottom: 2 }}>
                  <span style={{ fontSize: 9, color: theme === 'light' ? '#64748b' : '#94a3b8', marginRight: 2 }}>Ticks:</span>
                  {item.recentDigits.map((d, i) => (
                    <span
                      key={i}
                      style={{
                        fontSize: 10,
                        fontWeight: 800,
                        padding: '1px 4px',
                        borderRadius: 3,
                        background: d >= 5 ? 'rgba(16, 185, 129, 0.2)' : 'rgba(56, 189, 248, 0.2)',
                        color: d >= 5 ? '#10b981' : '#38bdf8',
                        border: i === item.recentDigits.length - 1 ? '1px solid #ffd700' : undefined,
                      }}
                    >
                      {d}
                    </span>
                  ))}
                </div>

                {/* Actionable Entry Gates (O/U + E/O + Rise/Fall) */}
                <div
                  style={{
                    fontSize: 10.5,
                    lineHeight: 1.4,
                    padding: '7px 9px',
                    borderRadius: 6,
                    background: theme === 'light' ? '#f8fafc' : '#0e1628',
                    border: `1px solid ${cardAccent}55`,
                    color: theme === 'light' ? '#1e293b' : '#e2e8f0',
                  }}
                >
                  <div>
                    <b style={{ color: item.entryStatus === 'ENTER_NOW' ? '#10b981' : '#f59e0b' }}>O/U:</b> {item.entryPoint}
                  </div>
                  <div style={{ marginTop: 3, paddingTop: 3, borderTop: '1px dashed rgba(148,163,184,0.2)' }}>
                    <b style={{ color: item.eoEntryStatus === 'ENTER_NOW' ? '#c084fc' : '#94a3b8' }}>E/O:</b> {item.eoEntryHint}
                  </div>
                  <div style={{ marginTop: 3, paddingTop: 3, borderTop: '1px dashed rgba(148,163,184,0.2)' }}>
                    <b style={{ color: item.riseFallEntryStatus === 'ENTER_NOW' ? '#fb923c' : '#94a3b8' }}>R/F:</b> {item.riseFallHint}
                  </div>
                </div>
              </div>

              {/* Action Button */}
              <button
                onClick={() => handleSwitchToMarket(item.symbol, item.bestTradeType)}
                style={{
                  width: '100%',
                  background: isActive
                    ? theme === 'light'
                      ? '#047857'
                      : '#00ffcc'
                    : theme === 'light'
                      ? '#0284c7'
                      : 'linear-gradient(135deg, rgba(0, 255, 204, 0.18) 0%, rgba(2, 132, 199, 0.3) 100%)',
                  color: isActive ? (theme === 'light' ? '#fff' : '#070b14') : theme === 'light' ? '#fff' : '#00ffcc',
                  border: isActive ? 'none' : '1px solid #00ffcc',
                  borderRadius: 6,
                  padding: '9px 12px',
                  fontSize: 12,
                  fontWeight: 900,
                  cursor: 'pointer',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: 6,
                  boxShadow: isActive ? '0 0 10px rgba(0, 255, 204, 0.4)' : undefined,
                }}
              >
                <span>
                  {isActive
                    ? '✓ CURRENTLY TRADING THIS MARKET'
                    : item.bestTradeType !== 'WAIT'
                      ? `⚡ SWITCH & TRADE ${item.bestTradeType} ON ${item.displayName}`
                      : `⚡ SWITCH TO ${item.displayName}`}
                </span>
                {!isActive && <span>➔</span>}
              </button>
            </div>
          );
        })}
      </div>
    </div>
  );
};
