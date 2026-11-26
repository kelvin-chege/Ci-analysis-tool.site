import React, { useEffect, useMemo, useRef, useState } from 'react';

export interface MainLivePositionChartProps {
  marketSymbol: string;
  livePrices: number[];
  livePriceText: string;
  latestDigit: string | number;
  direction: string; // 'Rise' | 'Fall' | 'Wait'
  bullStrength: number;
  bearStrength: number;
  isFireEntry: boolean;
  recommendedTicks: string;
  accuracyScore: number;
  pipSize: number; // decimals count (e.g., 2, 3, 4)
  theme: 'dark' | 'light';
}

interface MicroCandle {
  index: number;
  tickCount: number;
  o: number;
  h: number;
  l: number;
  c: number;
}

interface LiveSignalRecord {
  id: string;
  market: string;
  side: 'LONG' | 'SHORT';
  entry: number;
  sl: number;
  tp1: number;
  tp2: number;
  status: 'ACTIVE' | 'HIT TP1 ✅' | 'HIT SL ❌';
  openedAt: number;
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

function formatPriceByDecimals(val: number, decimals: number): string {
  if (!Number.isFinite(val)) return '—';
  return val.toFixed(decimals);
}

export const MainLivePositionChart: React.FC<MainLivePositionChartProps> = ({
  marketSymbol,
  livePrices,
  livePriceText,
  latestDigit,
  direction,
  bullStrength,
  bearStrength,
  isFireEntry,
  recommendedTicks,
  accuracyScore,
  pipSize,
  theme,
}) => {
  const isLight = theme === 'light';
  const decimals = Math.max(1, Math.min(5, pipSize || 2));
  const pipStep = Math.pow(10, -decimals);

  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);
  const [showPositionBox, setShowPositionBox] = useState<boolean>(true);
  const [ticksPerCandle, setTicksPerCandle] = useState<6 | 8 | 12>(8);
  const [sessionSignals, setSessionSignals] = useState<LiveSignalRecord[]>([]);
  const lastTrackedMarketRef = useRef<string>(marketSymbol);
  const lastSignalKeyRef = useRef<string>('');

  // Reset signal ledger cleanly when market changes
  useEffect(() => {
    if (lastTrackedMarketRef.current !== marketSymbol) {
      lastTrackedMarketRef.current = marketSymbol;
      lastSignalKeyRef.current = '';
      setHoveredIdx(null);
      setSessionSignals([]);
    }
  }, [marketSymbol]);

  // Build genuine real-time OHLC candles directly from live WebSocket tick history
  const candles = useMemo<MicroCandle[]>(() => {
    if (!livePrices || livePrices.length < 4) return [];
    const slice = livePrices.slice(-240);
    const out: MicroCandle[] = [];
    for (let i = 0; i < slice.length; i += ticksPerCandle) {
      const chunk = slice.slice(i, i + ticksPerCandle);
      if (chunk.length === 0) continue;
      const o = chunk[0];
      const c = chunk[chunk.length - 1];
      let h = -Infinity;
      let l = Infinity;
      for (const p of chunk) {
        if (p > h) h = p;
        if (p < l) l = p;
      }
      out.push({
        index: out.length,
        tickCount: chunk.length,
        o,
        h,
        l,
        c,
      });
    }
    return out;
  }, [livePrices, ticksPerCandle]);

  const closes = useMemo(() => candles.map((c) => c.c), [candles]);
  const ema9Series = useMemo(() => calcEmaSeries(closes, 9), [closes]);
  const ema21Series = useMemo(() => calcEmaSeries(closes, 21), [closes]);

  const analysis = useMemo(() => {
    if (candles.length < 4) return null;
    const last = candles[candles.length - 1];
    const currentPrice = last.c;
    const recentCandles = candles.slice(-14);
    const sup = Math.min(...recentCandles.map((c) => c.l));
    const res = Math.max(...recentCandles.map((c) => c.h));

    // Average True Range across visible micro-candles
    let trSum = 0;
    for (let i = 1; i < candles.length; i++) {
      const c = candles[i];
      const prevC = candles[i - 1].c;
      trSum += Math.max(c.h - c.l, Math.abs(c.h - prevC), Math.abs(c.l - prevC));
    }
    const avgTr = Math.max(pipStep * 6, trSum / Math.max(1, candles.length - 1));

    const isRise = direction === 'Rise';
    const isFall = direction === 'Fall';
    const confirmedSide: 'LONG' | 'SHORT' | null = isRise ? 'LONG' : isFall ? 'SHORT' : null;

    let entry = currentPrice;
    let sl = currentPrice - avgTr * 1.8;
    let tp1 = currentPrice + avgTr * 2.7;
    let tp2 = currentPrice + avgTr * 4.5;

    if (confirmedSide === 'LONG') {
      const structSl = Math.min(sup - avgTr * 0.4, last.l - avgTr * 0.6);
      const rawRisk = entry - structSl;
      const riskDist = Math.max(avgTr * 1.65, Math.min(avgTr * 3.0, rawRisk > 0 ? rawRisk : avgTr * 1.8));
      sl = entry - riskDist;
      tp1 = entry + riskDist * 1.5;
      tp2 = entry + riskDist * 2.5;
    } else if (confirmedSide === 'SHORT') {
      const structSl = Math.max(res + avgTr * 0.4, last.h + avgTr * 0.6);
      const rawRisk = structSl - entry;
      const riskDist = Math.max(avgTr * 1.65, Math.min(avgTr * 3.0, rawRisk > 0 ? rawRisk : avgTr * 1.8));
      sl = entry + riskDist;
      tp1 = entry - riskDist * 1.5;
      tp2 = entry - riskDist * 2.5;
    }

    const riskPts = Math.max(1, Math.round(Math.abs(entry - sl) / pipStep));
    const rewardPts = Math.max(2, Math.round(Math.abs(tp2 - entry) / pipStep));

    return {
      currentPrice,
      sup,
      res,
      avgTr,
      confirmedSide,
      entry,
      sl,
      tp1,
      tp2,
      riskPts,
      rewardPts,
      buyBreakout: res + avgTr * 0.15,
      sellBreakout: sup - avgTr * 0.15,
    };
  }, [candles, direction, pipStep]);

  // Live Real-Time Outcome Tracking against incoming live ticks (zero fake history)
  const latestLivePrice = livePrices.length > 0 ? livePrices[livePrices.length - 1] : 0;

  useEffect(() => {
    if (!analysis || latestLivePrice <= 0) return;

    // 1. Check any open ACTIVE signals against live tick price
    setSessionSignals((prev) => {
      let changed = false;
      const next = prev.map((sig) => {
        if (sig.status !== 'ACTIVE') return sig;
        if (sig.side === 'LONG') {
          if (latestLivePrice >= sig.tp1) {
            changed = true;
            return { ...sig, status: 'HIT TP1 ✅' as const };
          }
          if (latestLivePrice <= sig.sl) {
            changed = true;
            return { ...sig, status: 'HIT SL ❌' as const };
          }
        } else {
          if (latestLivePrice <= sig.tp1) {
            changed = true;
            return { ...sig, status: 'HIT TP1 ✅' as const };
          }
          if (latestLivePrice >= sig.sl) {
            changed = true;
            return { ...sig, status: 'HIT SL ❌' as const };
          }
        }
        return sig;
      });
      return changed ? next : prev;
    });
  }, [latestLivePrice, analysis]);

  useEffect(() => {
    if (!analysis || !analysis.confirmedSide || candles.length < 6) return;
    const key = `${marketSymbol}:${analysis.confirmedSide}:${candles.length}`;
    if (lastSignalKeyRef.current === key) return;

    setSessionSignals((prev) => {
      const hasSameActive = prev.some((s) => s.status === 'ACTIVE' && s.side === analysis.confirmedSide);
      if (hasSameActive) return prev;
      lastSignalKeyRef.current = key;
      const rec: LiveSignalRecord = {
        id: `${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        market: marketSymbol,
        side: analysis.confirmedSide!,
        entry: analysis.entry,
        sl: analysis.sl,
        tp1: analysis.tp1,
        tp2: analysis.tp2,
        status: 'ACTIVE',
        openedAt: Date.now(),
      };
      return [rec, ...prev].slice(0, 8);
    });
  }, [analysis, marketSymbol, candles.length]);

  const activeTrackedSignal = useMemo(
    () => sessionSignals.find((s) => s.status === 'ACTIVE') || null,
    [sessionSignals]
  );

  // Use locked active tracked position levels while ACTIVE so the chart doesn't drift SL/TP tick-by-tick
  const chartPosition = useMemo(() => {
    if (!analysis) return null;
    if (activeTrackedSignal && analysis.confirmedSide === activeTrackedSignal.side) {
      return {
        side: activeTrackedSignal.side,
        entry: activeTrackedSignal.entry,
        sl: activeTrackedSignal.sl,
        tp1: activeTrackedSignal.tp1,
        tp2: activeTrackedSignal.tp2,
        isConfirmed: true,
      };
    }
    if (analysis.confirmedSide) {
      return {
        side: analysis.confirmedSide,
        entry: analysis.entry,
        sl: analysis.sl,
        tp1: analysis.tp1,
        tp2: analysis.tp2,
        isConfirmed: true,
      };
    }
    return null;
  }, [analysis, activeTrackedSignal]);

  const bounds = useMemo(() => {
    if (candles.length === 0) return { minP: 0, maxP: 1, span: 1 };
    let minP = Infinity;
    let maxP = -Infinity;
    for (const c of candles) {
      if (c.l < minP) minP = c.l;
      if (c.h > maxP) maxP = c.h;
    }
    const baseSpan = Math.max(maxP - minP, pipStep * 10);
    if (analysis) {
      minP = Math.min(minP, analysis.sup);
      maxP = Math.max(maxP, analysis.res);
    }
    if (showPositionBox && chartPosition) {
      for (const lv of [chartPosition.entry, chartPosition.sl, chartPosition.tp1, chartPosition.tp2]) {
        if (Math.abs(lv - chartPosition.entry) <= baseSpan * 2.5) {
          minP = Math.min(minP, lv);
          maxP = Math.max(maxP, lv);
        }
      }
    }
    const pad = Math.max((maxP - minP) * 0.1, pipStep * 2);
    minP -= pad;
    maxP += pad;
    return { minP, maxP, span: Math.max(maxP - minP, 1e-9) };
  }, [candles, analysis, showPositionBox, chartPosition, pipStep]);

  const bgMain = isLight ? '#ffffff' : '#090e1a';
  const borderCol = isLight ? '#cbd5e1' : '#1e2c48';
  const subBg = isLight ? '#f8fafc' : '#101829';
  const textPrimary = isLight ? '#0f172a' : '#f1f5f9';
  const textMuted = isLight ? '#475569' : '#94a3b8';

  const activeIdx = hoveredIdx !== null && hoveredIdx < candles.length ? hoveredIdx : Math.max(0, candles.length - 1);
  const inspected = candles[activeIdx];

  const winsCount = sessionSignals.filter((s) => s.status === 'HIT TP1 ✅').length;
  const lossCount = sessionSignals.filter((s) => s.status === 'HIT SL ❌').length;
  const finishedCount = winsCount + lossCount;

  const livePnLPips = useMemo(() => {
    if (!chartPosition || latestLivePrice <= 0) return 0;
    const diff = latestLivePrice - chartPosition.entry;
    return Math.round((diff / pipStep) * (chartPosition.side === 'LONG' ? 1 : -1));
  }, [chartPosition, latestLivePrice, pipStep]);

  return (
    <div
      style={{
        background: bgMain,
        border: `1px solid ${borderCol}`,
        borderRadius: 10,
        overflow: 'hidden',
        display: 'flex',
        flexDirection: 'column',
      }}
    >
      {/* TOP BAR */}
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          flexWrap: 'wrap',
          gap: 8,
          padding: '8px 12px',
          background: isLight ? '#f1f5f9' : '#0d1424',
          borderBottom: `1px solid ${borderCol}`,
          fontSize: 11,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <span style={{ color: isLight ? '#0284c7' : '#00ffcc', fontWeight: 900 }}>
            {marketSymbol} LIVE OHLC ({candles.length} REAL CANDLES)
          </span>
          <span
            style={{
              background: chartPosition
                ? chartPosition.side === 'LONG'
                  ? 'rgba(16, 185, 129, 0.16)'
                  : 'rgba(239, 68, 68, 0.16)'
                : 'rgba(245, 158, 11, 0.16)',
              color: chartPosition ? (chartPosition.side === 'LONG' ? '#10b981' : '#ef4444') : '#f59e0b',
              border: `1px solid ${chartPosition ? (chartPosition.side === 'LONG' ? '#10b981' : '#ef4444') : '#f59e0b'}`,
              padding: '2px 8px',
              borderRadius: 4,
              fontWeight: 900,
              whiteSpace: 'nowrap',
            }}
          >
            {chartPosition
              ? `${chartPosition.side === 'LONG' ? '▲ LONG POSITION' : '▼ SHORT POSITION'} • ${accuracyScore}%`
              : `⚖️ WAIT (CHOP SHIELD • ${bullStrength}%↑ / ${bearStrength}%↓)`}
          </span>
          <span style={{ color: textMuted, fontVariantNumeric: 'tabular-nums' }}>
            Spot: <b style={{ color: textPrimary }}>{livePriceText}</b> • D:<b style={{ color: '#00ffcc' }}>{latestDigit}</b>
          </span>
          {isFireEntry && (
            <span style={{ color: '#fbbf24', fontWeight: 800 }}>
              🔥 {recommendedTicks}
            </span>
          )}
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 3 }}>
            <span style={{ color: textMuted, fontSize: 10 }}>Candle:</span>
            {([6, 8, 12] as const).map((t) => (
              <button
                key={t}
                type="button"
                onClick={() => setTicksPerCandle(t)}
                style={{
                  background: ticksPerCandle === t ? (isLight ? '#0284c7' : '#00ffcc') : subBg,
                  color: ticksPerCandle === t ? (isLight ? '#fff' : '#070b14') : textMuted,
                  border: `1px solid ${borderCol}`,
                  borderRadius: 4,
                  padding: '2px 6px',
                  fontSize: 10,
                  fontWeight: 800,
                  cursor: 'pointer',
                  margin: 0,
                }}
              >
                {t}T
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={() => setShowPositionBox((v) => !v)}
            style={{
              background: showPositionBox ? 'rgba(16, 185, 129, 0.16)' : subBg,
              color: showPositionBox ? '#10b981' : textMuted,
              border: `1px solid ${showPositionBox ? '#10b981' : borderCol}`,
              borderRadius: 4,
              padding: '3px 8px',
              fontSize: 10.5,
              fontWeight: 800,
              cursor: 'pointer',
              margin: 0,
            }}
          >
            {showPositionBox ? '📐 Position ON' : '📐 Position OFF'}
          </button>
        </div>
      </div>

      {/* INSPECTED BAR OHLC READOUT */}
      {inspected && (
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            flexWrap: 'wrap',
            gap: 8,
            padding: '4px 12px',
            background: subBg,
            borderBottom: `1px solid ${borderCol}`,
            fontSize: 10.5,
            fontVariantNumeric: 'tabular-nums',
            color: textMuted,
          }}
        >
          <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
            <span>
              Bar <b style={{ color: textPrimary }}>#{activeIdx + 1}</b> ({inspected.tickCount}T)
            </span>
            <span>
              O <b style={{ color: textPrimary }}>{formatPriceByDecimals(inspected.o, decimals)}</b>
            </span>
            <span>
              H <b style={{ color: textPrimary }}>{formatPriceByDecimals(inspected.h, decimals)}</b>
            </span>
            <span>
              L <b style={{ color: textPrimary }}>{formatPriceByDecimals(inspected.l, decimals)}</b>
            </span>
            <span>
              C{' '}
              <b style={{ color: inspected.c >= inspected.o ? '#10b981' : '#ef4444' }}>
                {formatPriceByDecimals(inspected.c, decimals)}
              </b>
            </span>
          </div>
          {finishedCount > 0 ? (
            <div style={{ color: textPrimary, fontWeight: 700 }}>
              Session Accuracy: <b style={{ color: '#10b981' }}>{winsCount}W</b> /{' '}
              <b style={{ color: '#ef4444' }}>{lossCount}L</b> (
              {Math.round((winsCount / finishedCount) * 100)}%)
            </div>
          ) : (
            <div style={{ color: textMuted }}>
              {chartPosition
                ? `Live P&L: ${livePnLPips >= 0 ? `+${livePnLPips}` : livePnLPips} pts`
                : 'Waiting for clean EMA + Efficiency alignment'}
            </div>
          )}
        </div>
      )}

      {/* MAIN REAL-TIME CANDLESTICK + LAST-CANDLE LONG/SHORT POSITION SVG CHART */}
      <div style={{ position: 'relative', width: '100%', height: 325, background: bgMain }}>
        {candles.length >= 4 && analysis ? (
          (() => {
            const svgW = 860;
            const svgH = 325;
            const padTop = 18;
            const padBot = 24;
            const padLeft = 10;
            const rightAxisW = 82;
            const forwardProjW = 185;
            const plotRight = svgW - rightAxisW;
            const candlesRight = plotRight - forwardProjW;
            const plotH = svgH - padTop - padBot;

            const toY = (price: number) =>
              Math.max(padTop, Math.min(svgH - padBot, padTop + ((bounds.maxP - price) / bounds.span) * plotH));

            const n = candles.length;
            const stepX = (candlesRight - padLeft) / Math.max(n, 12);
            const candleW = Math.max(4, Math.min(16, stepX * 0.68));
            const lastX = padLeft + (n - 0.5) * stepX;

            const ema9Pts = ema9Series
              .map((v, i) => `${(padLeft + (i + 0.5) * stepX).toFixed(1)},${toY(v).toFixed(1)}`)
              .join(' ');
            const ema21Pts = ema21Series
              .map((v, i) => `${(padLeft + (i + 0.5) * stepX).toFixed(1)},${toY(v).toFixed(1)}`)
              .join(' ');

            const yTicks = [0, 0.25, 0.5, 0.75, 1].map((r) => bounds.maxP - r * bounds.span);
            const liveSpotY = toY(analysis.currentPrice);

            return (
              <svg
                viewBox={`0 0 ${svgW} ${svgH}`}
                preserveAspectRatio="none"
                style={{ width: '100%', height: '100%', display: 'block', cursor: 'crosshair' }}
                onMouseLeave={() => setHoveredIdx(null)}
              >
                <defs>
                  <marker id="mainPosArrowUp" markerWidth="7" markerHeight="7" refX="5" refY="3.5" orient="auto">
                    <polygon points="0 0, 7 3.5, 0 7" fill="#34d399" />
                  </marker>
                  <marker id="mainPosArrowDown" markerWidth="7" markerHeight="7" refX="5" refY="3.5" orient="auto">
                    <polygon points="0 0, 7 3.5, 0 7" fill="#fb7185" />
                  </marker>
                </defs>

                {/* Horizontal Grid & Right Y-Axis Price Scale */}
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
                        {formatPriceByDecimals(lv, decimals)}
                      </text>
                    </g>
                  );
                })}

                {/* Right Price Axis Divider */}
                <line x1={plotRight} x2={plotRight} y1={0} y2={svgH} stroke={borderCol} strokeWidth="1" />

                {/* Support & Resistance Lines */}
                <line
                  x1={padLeft}
                  x2={plotRight}
                  y1={toY(analysis.res)}
                  y2={toY(analysis.res)}
                  stroke="#ef4444"
                  strokeWidth="1"
                  strokeDasharray="4 4"
                  opacity="0.55"
                />
                <line
                  x1={padLeft}
                  x2={plotRight}
                  y1={toY(analysis.sup)}
                  y2={toY(analysis.sup)}
                  stroke="#10b981"
                  strokeWidth="1"
                  strokeDasharray="4 4"
                  opacity="0.55"
                />

                {/* Real EMA 21 & EMA 9 Lines */}
                {ema21Series.length >= 2 && (
                  <polyline fill="none" stroke="#f59e0b" strokeWidth="1.5" points={ema21Pts} opacity="0.85" />
                )}
                {ema9Series.length >= 2 && (
                  <polyline fill="none" stroke="#38bdf8" strokeWidth="1.6" points={ema9Pts} opacity="0.95" />
                )}

                {/* Real Live Candlesticks */}
                {candles.map((c, idx) => {
                  const cx = padLeft + (idx + 0.5) * stepX;
                  const isBull = c.c >= c.o;
                  const color = isBull ? '#10b981' : '#ef4444';
                  const yH = toY(c.h);
                  const yL = toY(c.l);
                  const yO = toY(c.o);
                  const yC = toY(c.c);
                  const topBody = Math.min(yO, yC);
                  const hBody = Math.max(2, Math.abs(yC - yO));
                  const isLast = idx === n - 1;
                  const isHovered = idx === activeIdx;

                  return (
                    <g key={idx} onMouseEnter={() => setHoveredIdx(idx)}>
                      <rect
                        x={cx - stepX / 2}
                        y={padTop}
                        width={stepX}
                        height={plotH}
                        fill={
                          isLast
                            ? 'rgba(0, 255, 204, 0.08)'
                            : isHovered
                              ? 'rgba(56, 189, 248, 0.08)'
                              : 'transparent'
                        }
                      />
                      <line x1={cx} x2={cx} y1={yH} y2={yL} stroke={color} strokeWidth={isLast ? '2' : '1.3'} />
                      <rect
                        x={cx - candleW / 2}
                        y={topBody}
                        width={candleW}
                        height={hBody}
                        rx="1"
                        fill={color}
                        stroke={isLast ? '#00ffcc' : 'none'}
                        strokeWidth={isLast ? '1.3' : '0'}
                      />
                    </g>
                  );
                })}

                {/* LONG / SHORT POSITION BOX ANCHORED DIRECTLY ON THE LAST APPEARING LIVE CANDLE */}
                {showPositionBox && chartPosition ? (() => {
                  const posX = lastX;
                  const posW = Math.max(115, plotRight - posX - 6);
                  const yE = toY(chartPosition.entry);
                  const yS = toY(chartPosition.sl);
                  const yT1 = toY(chartPosition.tp1);
                  const yT2 = toY(chartPosition.tp2);
                  const isLong = chartPosition.side === 'LONG';
                  const tpTop = Math.min(yE, yT2);
                  const tpH = Math.max(16, Math.abs(yE - yT2));
                  const slTop = Math.min(yE, yS);
                  const slH = Math.max(12, Math.abs(yS - yE));

                  return (
                    <g>
                      {/* Last Candle Vertical Anchor */}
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

                      {/* Green Profit Target Zone */}
                      <rect
                        x={posX}
                        y={tpTop}
                        width={posW}
                        height={tpH}
                        fill="rgba(16, 185, 129, 0.22)"
                        stroke="#10b981"
                        strokeWidth="1.2"
                      />
                      {/* Red Stop Loss Protection Zone */}
                      <rect
                        x={posX}
                        y={slTop}
                        width={posW}
                        height={slH}
                        fill="rgba(239, 68, 68, 0.24)"
                        stroke="#ef4444"
                        strokeWidth="1.2"
                      />

                      {/* TP1 (1:1.5) Dashed Target Line */}
                      <line
                        x1={posX}
                        x2={posX + posW}
                        y1={yT1}
                        y2={yT1}
                        stroke="#6ee7b7"
                        strokeWidth="1"
                        strokeDasharray="4 3"
                      />

                      {/* Predicted Market Trajectory Arrow showing direction ahead */}
                      <path
                        d={`M ${posX + 4} ${yE} Q ${posX + posW * 0.45} ${(yE + yT1) / 2} ${posX + posW - 14} ${yT2 + (isLong ? 6 : -6)}`}
                        fill="none"
                        stroke={isLong ? '#34d399' : '#fb7185'}
                        strokeWidth="2.4"
                        strokeDasharray="5 3"
                        markerEnd={isLong ? 'url(#mainPosArrowUp)' : 'url(#mainPosArrowDown)'}
                      />

                      {/* Entry Line & Pin right on Last Live Candle */}
                      <line x1={posX} x2={posX + posW} y1={yE} y2={yE} stroke="#00ffcc" strokeWidth="2.2" />
                      <circle
                        cx={posX}
                        cy={yE}
                        r="5"
                        fill={isLong ? '#10b981' : '#ef4444'}
                        stroke="#ffffff"
                        strokeWidth="1.6"
                      />

                      {/* Right Axis & In-Box Price Badges */}
                      <rect x={plotRight + 2} y={yT2 - 9} width={rightAxisW - 4} height="17" rx="3" fill="#065f46" />
                      <text x={plotRight + 6} y={yT2 + 3} fill="#a7f3d0" fontSize="9.5" fontWeight="800">
                        {formatPriceByDecimals(chartPosition.tp2, decimals)}
                      </text>

                      <rect x={plotRight + 2} y={yS - 9} width={rightAxisW - 4} height="17" rx="3" fill="#991b1b" />
                      <text x={plotRight + 6} y={yS + 3} fill="#fecaca" fontSize="9.5" fontWeight="800">
                        {formatPriceByDecimals(chartPosition.sl, decimals)}
                      </text>

                      <text x={posX + 8} y={isLong ? yT2 + 13 : yT2 - 5} fill="#6ee7b7" fontSize="10" fontWeight="900">
                        TP2 (1:2.5) {formatPriceByDecimals(chartPosition.tp2, decimals)}
                      </text>
                      <text x={posX + 8} y={isLong ? yT1 + 12 : yT1 - 4} fill="#a7f3d0" fontSize="9.5" fontWeight="800">
                        TP1 (1:1.5) {formatPriceByDecimals(chartPosition.tp1, decimals)}
                      </text>
                      <text x={posX + 10} y={yE - 6} fill="#00ffcc" fontSize="11" fontWeight="900">
                        {isLong ? '▲ LONG ENTRY' : '▼ SHORT ENTRY'} {formatPriceByDecimals(chartPosition.entry, decimals)} ({livePnLPips >= 0 ? `+${livePnLPips}` : livePnLPips}p)
                      </text>
                      <text x={posX + 8} y={isLong ? yS - 4 : yS + 12} fill="#fca5a5" fontSize="10" fontWeight="900">
                        SL (PROTECTED) {formatPriceByDecimals(chartPosition.sl, decimals)}
                      </text>
                    </g>
                  );
                })() : (
                  /* WAIT / CHOP SHIELD BREAKOUT TRIGGERS ON LAST CANDLE */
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
                    <rect
                      x={lastX + 6}
                      y={Math.min(toY(analysis.res), toY(analysis.sup))}
                      width={Math.max(100, plotRight - lastX - 12)}
                      height={Math.max(24, Math.abs(toY(analysis.sup) - toY(analysis.res)))}
                      fill="rgba(245, 158, 11, 0.08)"
                      stroke="#f59e0b"
                      strokeWidth="1"
                      strokeDasharray="4 3"
                    />
                    <text x={lastX + 10} y={toY(analysis.res) - 5} fill="#10b981" fontSize="10" fontWeight="800">
                      BUY BREAKOUT &gt; {formatPriceByDecimals(analysis.res, decimals)}
                    </text>
                    <text x={lastX + 10} y={toY(analysis.sup) + 12} fill="#ef4444" fontSize="10" fontWeight="800">
                      SELL BREAKDOWN &lt; {formatPriceByDecimals(analysis.sup, decimals)}
                    </text>
                    <text x={lastX + 10} y={liveSpotY - 6} fill="#fbbf24" fontSize="10.5" fontWeight="900">
                      ⚖️ WAIT — CHOP SHIELD ACTIVE
                    </text>
                  </g>
                )}

                {/* Live Spot Price Badge on Right Y-Axis */}
                <line
                  x1={padLeft}
                  x2={plotRight}
                  y1={liveSpotY}
                  y2={liveSpotY}
                  stroke="#00ffcc"
                  strokeWidth="0.9"
                  strokeDasharray="2 3"
                  opacity="0.75"
                />
                <rect
                  x={plotRight + 2}
                  y={liveSpotY - 9}
                  width={rightAxisW - 4}
                  height="18"
                  rx="3"
                  fill="#0284c7"
                />
                <text
                  x={plotRight + 6}
                  y={liveSpotY + 3.5}
                  fill="#ffffff"
                  fontSize="10"
                  fontWeight="900"
                  style={{ fontVariantNumeric: 'tabular-nums' }}
                >
                  {formatPriceByDecimals(analysis.currentPrice, decimals)}
                </text>
              </svg>
            );
          })()
        ) : (
          <div
            style={{
              height: '100%',
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              justifyContent: 'center',
              gap: 6,
              color: textMuted,
              fontSize: 12,
            }}
          >
            <div style={{ color: '#00ffcc', fontWeight: 800 }}>
              Connecting to live Deriv tick history for {marketSymbol}...
            </div>
            <div>Building real-time candlesticks ({livePrices.length}/32 ticks buffered)</div>
          </div>
        )}
      </div>

      {/* LEGEND + HONEST SIGNAL HISTORY */}
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          flexWrap: 'wrap',
          gap: 8,
          padding: '6px 12px',
          background: subBg,
          borderTop: `1px solid ${borderCol}`,
          fontSize: 10.5,
          color: textMuted,
        }}
      >
        <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap', alignItems: 'center' }}>
          <span><b style={{ color: '#38bdf8' }}>━</b> EMA 9</span>
          <span><b style={{ color: '#f59e0b' }}>━</b> EMA 21</span>
          <span><b style={{ color: '#10b981' }}>┄</b> Support</span>
          <span><b style={{ color: '#ef4444' }}>┄</b> Resistance</span>
        </div>
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
          {sessionSignals.slice(0, 3).map((s) => (
            <span
              key={s.id}
              style={{
                padding: '1px 6px',
                borderRadius: 4,
                fontSize: 10,
                fontWeight: 700,
                background:
                  s.status === 'HIT TP1 ✅'
                    ? 'rgba(16,185,129,0.16)'
                    : s.status === 'HIT SL ❌'
                      ? 'rgba(239,68,68,0.16)'
                      : 'rgba(56,189,248,0.16)',
                color:
                  s.status === 'HIT TP1 ✅'
                    ? '#10b981'
                    : s.status === 'HIT SL ❌'
                      ? '#ef4444'
                      : '#38bdf8',
              }}
            >
              {s.side} @ {formatPriceByDecimals(s.entry, decimals)} • {s.status}
            </span>
          ))}
        </div>
      </div>
    </div>
  );
};
