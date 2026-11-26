import React, { useMemo, useState, useEffect } from 'react';

interface AccumulatorsLiveTrackerProps {
  theme: 'dark' | 'light';
  selectedVol: string;
  livePrices: number[];
  livePriceStr: string;
  accuTrend: string;
  accuGrowth: string;
  accuSignal: string;
}

type GrowthRatePct = 1 | 2 | 3 | 4 | 5;

const GROWTH_RATE_CONFIG: Record<GrowthRatePct, { mult: number; label: string; riskNote: string }> = {
  1: { mult: 2.35, label: '1% Safe', riskNote: 'Widest Knock-Out Range — Highest Survival' },
  2: { mult: 1.85, label: '2% Balanced', riskNote: 'Balanced Range — Steady Compounding' },
  3: { mult: 1.45, label: '3% Active', riskNote: 'Medium Range — Needs Calm Consolidation' },
  4: { mult: 1.12, label: '4% Fast', riskNote: 'Tight Range — Enter Only During Compression' },
  5: { mult: 0.85, label: '5% Turbo', riskNote: 'Ultra-Tight Range — Micro-Scalp Only' },
};

export const AccumulatorsLiveTracker: React.FC<AccumulatorsLiveTrackerProps> = ({
  theme,
  selectedVol,
  livePrices,
  livePriceStr,
  accuTrend,
  accuGrowth,
  accuSignal,
}) => {
  const [growthRate, setGrowthRate] = useState<GrowthRatePct>(2);
  const [lockedCenter, setLockedCenter] = useState<number | null>(null);

  // Reset locked center if market changes
  useEffect(() => {
    setLockedCenter(null);
  }, [selectedVol]);

  const isDark = theme === 'dark';

  const metrics = useMemo(() => {
    const windowPrices = livePrices.slice(-36);
    if (windowPrices.length < 4) {
      return {
        hasData: false,
        prices: windowPrices,
        centerPrice: windowPrices[windowPrices.length - 1] || 0,
        upperBarrier: 0,
        lowerBarrier: 0,
        latestPrice: windowPrices[windowPrices.length - 1] || 0,
        corridorPct: 0,
        safetyConfidence: 0,
        safeStreak: 0,
        maxSafeWindow: 0,
        verdict: 'LOADING LIVE TICKS...',
        statusColor: '#94a3b8',
        volatilityRatio: 1,
        pointsAttr: '',
        areaPathAttr: '',
        upperY: 22,
        lowerY: 138,
        centerY: 80,
        safeTopY: 42,
        safeBotY: 118,
        headX: 540,
        headY: 80,
        lastDelta: 0,
      };
    }

    const latestPrice = windowPrices[windowPrices.length - 1];
    const prevPrice = windowPrices[windowPrices.length - 2] ?? latestPrice;
    const lastDelta = latestPrice - prevPrice;

    // Estimate recent tick step volatility (std / mean abs step)
    const steps: number[] = [];
    for (let i = 1; i < windowPrices.length; i++) {
      steps.push(Math.abs(windowPrices[i] - windowPrices[i - 1]));
    }
    const avgStep = Math.max(
      steps.reduce((a, b) => a + b, 0) / Math.max(1, steps.length),
      Math.abs(latestPrice) * 0.00001,
      1e-6
    );
    const recentSteps = steps.slice(-6);
    const recentAvgStep = recentSteps.reduce((a, b) => a + b, 0) / Math.max(1, recentSteps.length);
    const volatilityRatio = recentAvgStep / avgStep;

    // Rolling adaptive center (5-tick anchor) or user-locked entry center
    const rollingBaseSlice = windowPrices.slice(-12, -2);
    const rollingCenter =
      rollingBaseSlice.length > 0
        ? rollingBaseSlice.reduce((a, b) => a + b, 0) / rollingBaseSlice.length
        : latestPrice;
    const centerPrice = lockedCenter ?? rollingCenter;

    // Dynamic barrier radius calibrated to asset tick step & Deriv growth rate
    const cfg = GROWTH_RATE_CONFIG[growthRate];
    const barrierRadius = Math.max(avgStep * cfg.mult * 2.1, Math.abs(centerPrice) * 0.00002);
    const upperBarrier = centerPrice + barrierRadius;
    const lowerBarrier = centerPrice - barrierRadius;

    // How close is current price to the knock-out boundary (0% = dead center, 100% = barrier touch)
    const distFromCenter = Math.abs(latestPrice - centerPrice);
    const corridorPct = Math.min(125, Math.round((distFromCenter / barrierRadius) * 100));

    // Count how many of the last 20 ticks remained safely inside the barriers
    const last20 = windowPrices.slice(-20);
    let insideCount = 0;
    let safeStreak = 0;
    for (let i = last20.length - 1; i >= 0; i--) {
      if (last20[i] <= upperBarrier && last20[i] >= lowerBarrier) {
        insideCount++;
        if (safeStreak === last20.length - 1 - i) {
          safeStreak++;
        }
      }
    }

    const insideRatio = insideCount / Math.max(1, last20.length);
    const compressionBonus = volatilityRatio <= 0.95 ? 12 : volatilityRatio <= 1.15 ? 4 : -14;
    const positionScore = Math.max(0, 100 - corridorPct * 0.65);
    const rawConf = positionScore * 0.5 + insideRatio * 100 * 0.4 + compressionBonus;
    const safetyConfidence = Math.min(97.5, Math.max(25.0, Math.round(rawConf * 10) / 10));

    let verdict = '✅ SAFE TO ACCUMULATE — LINE CENTERED IN CORRIDOR';
    let statusColor = '#10b981';

    if (corridorPct >= 82 || volatilityRatio > 1.45) {
      verdict = '🔴 WAIT — MOVING LINE TOO CLOSE TO KNOCK-OUT BARRIER';
      statusColor = '#ef4444';
    } else if (corridorPct >= 56 || safetyConfidence < 68) {
      verdict = '⚠️ CAUTION — DRIFTING TOWARD BARRIER EDGE';
      statusColor = '#f59e0b';
    }

    // Map prices & barriers onto 560x160 SVG coordinate space
    const svgW = 560;
    const svgH = 160;
    const padY = 16;
    const plotMin = Math.min(lowerBarrier, ...windowPrices) - barrierRadius * 0.12;
    const plotMax = Math.max(upperBarrier, ...windowPrices) + barrierRadius * 0.12;
    const span = Math.max(plotMax - plotMin, 1e-8);

    const toY = (val: number) =>
      padY + ((plotMax - val) / span) * (svgH - padY * 2);

    const pts = windowPrices.map((val, idx) => {
      const x = 14 + (idx / Math.max(1, windowPrices.length - 1)) * (svgW - 34);
      const y = toY(val);
      return { x, y };
    });

    const pointsAttr = pts.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ');
    const lastPt = pts[pts.length - 1];
    const firstPt = pts[0];
    const areaPathAttr =
      pts.length > 1
        ? `M ${firstPt.x.toFixed(1)},${svgH - padY} ` +
          pts.map((p) => `L ${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ') +
          ` L ${lastPt.x.toFixed(1)},${svgH - padY} Z`
        : '';

    return {
      hasData: true,
      prices: windowPrices,
      centerPrice,
      upperBarrier,
      lowerBarrier,
      latestPrice,
      corridorPct,
      safetyConfidence,
      safeStreak,
      maxSafeWindow: last20.length,
      verdict,
      statusColor,
      volatilityRatio,
      pointsAttr,
      areaPathAttr,
      upperY: toY(upperBarrier),
      lowerY: toY(lowerBarrier),
      centerY: toY(centerPrice),
      safeTopY: toY(centerPrice + barrierRadius * 0.55),
      safeBotY: toY(centerPrice - barrierRadius * 0.55),
      headX: lastPt.x,
      headY: lastPt.y,
      lastDelta,
    };
  }, [livePrices, growthRate, lockedCenter]);

  const cardBg = isDark ? '#0b1220' : '#f8fafc';
  const borderCol = isDark ? '#1e293b' : '#cbd5e1';
  const mutedText = isDark ? '#94a3b8' : '#475569';
  const strongText = isDark ? '#f8fafc' : '#0f172a';

  return (
    <div style={{ marginTop: 12 }}>
      {/* Growth Rate & Entry Anchor Controls */}
      <div
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          justifyContent: 'space-between',
          alignItems: 'center',
          gap: 8,
          marginBottom: 10,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
          <span style={{ fontSize: 11, fontWeight: 700, color: mutedText }}>GROWTH RATE:</span>
          {([1, 2, 3, 4, 5] as GrowthRatePct[]).map((rate) => {
            const active = growthRate === rate;
            return (
              <button
                key={rate}
                type="button"
                onClick={() => setGrowthRate(rate)}
                style={{
                  padding: '4px 10px',
                  borderRadius: 6,
                  fontSize: 11,
                  fontWeight: 800,
                  cursor: 'pointer',
                  border: active ? '1px solid #10b981' : `1px solid ${borderCol}`,
                  background: active ? 'rgba(16, 185, 129, 0.18)' : cardBg,
                  color: active ? '#10b981' : mutedText,
                }}
              >
                {rate}%
              </button>
            );
          })}
        </div>

        <button
          type="button"
          onClick={() =>
            setLockedCenter((prev) =>
              prev !== null ? null : metrics.latestPrice || null
            )
          }
          style={{
            padding: '5px 11px',
            borderRadius: 6,
            fontSize: 11,
            fontWeight: 700,
            cursor: 'pointer',
            border: lockedCenter !== null ? '1px solid #38bdf8' : `1px solid ${borderCol}`,
            background: lockedCenter !== null ? 'rgba(56, 189, 248, 0.18)' : cardBg,
            color: lockedCenter !== null ? '#38bdf8' : strongText,
          }}
        >
          {lockedCenter !== null ? '📌 Entry Center Locked (Reset)' : '📍 Lock Entry Barrier Here'}
        </button>
      </div>

      {/* Live Moving Line & Barrier Range Chart */}
      <div
        style={{
          background: isDark ? '#060b14' : '#ffffff',
          border: `1.5px solid ${metrics.statusColor}55`,
          borderRadius: 10,
          padding: '10px 12px',
          position: 'relative',
          overflow: 'hidden',
        }}
      >
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            marginBottom: 6,
            flexWrap: 'wrap',
            gap: 6,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <span
              style={{
                width: 9,
                height: 9,
                borderRadius: '50%',
                background: metrics.statusColor,
                boxShadow: `0 0 10px ${metrics.statusColor}`,
                display: 'inline-block',
              }}
            />
            <span style={{ fontSize: 12, fontWeight: 800, color: strongText }}>
              LIVE MOVING LINE • {selectedVol} ({GROWTH_RATE_CONFIG[growthRate].label})
            </span>
          </div>
          <span style={{ fontSize: 12, fontWeight: 800, color: metrics.statusColor }}>
            {livePriceStr} {metrics.lastDelta > 0 ? '▲' : metrics.lastDelta < 0 ? '▼' : '•'}
          </span>
        </div>

        <svg
          viewBox="0 0 560 160"
          style={{ width: '100%', height: 155, display: 'block' }}
          preserveAspectRatio="none"
        >
          <defs>
            <linearGradient id="accuLineFill" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor={metrics.statusColor} stopOpacity="0.28" />
              <stop offset="100%" stopColor={metrics.statusColor} stopOpacity="0.02" />
            </linearGradient>
          </defs>

          {/* Safe Inner Corridor Fill */}
          <rect
            x="10"
            y={Math.max(0, metrics.safeTopY)}
            width="540"
            height={Math.max(4, metrics.safeBotY - metrics.safeTopY)}
            fill="rgba(16, 185, 129, 0.09)"
            rx="4"
          />

          {/* Upper Knock-Out Barrier */}
          <line
            x1="10"
            y1={metrics.upperY}
            x2="550"
            y2={metrics.upperY}
            stroke="#ef4444"
            strokeWidth="1.5"
            strokeDasharray="6 4"
          />
          <text x="14" y={Math.max(11, metrics.upperY - 4)} fill="#f87171" fontSize="9.5" fontWeight="bold">
            UPPER KNOCK-OUT (+{growthRate}%): {metrics.upperBarrier ? metrics.upperBarrier.toFixed(4) : '--'}
          </text>

          {/* Center Baseline */}
          <line
            x1="10"
            y1={metrics.centerY}
            x2="550"
            y2={metrics.centerY}
            stroke={isDark ? '#475569' : '#94a3b8'}
            strokeWidth="1"
            strokeDasharray="3 3"
          />

          {/* Lower Knock-Out Barrier */}
          <line
            x1="10"
            y1={metrics.lowerY}
            x2="550"
            y2={metrics.lowerY}
            stroke="#ef4444"
            strokeWidth="1.5"
            strokeDasharray="6 4"
          />
          <text x="14" y={Math.min(156, metrics.lowerY + 11)} fill="#f87171" fontSize="9.5" fontWeight="bold">
            LOWER KNOCK-OUT (-{growthRate}%): {metrics.lowerBarrier ? metrics.lowerBarrier.toFixed(4) : '--'}
          </text>

          {/* Area Fill & Moving Price Line */}
          {metrics.hasData && metrics.areaPathAttr && (
            <path d={metrics.areaPathAttr} fill="url(#accuLineFill)" />
          )}
          {metrics.hasData && metrics.pointsAttr && (
            <polyline
              fill="none"
              stroke={metrics.statusColor}
              strokeWidth="2.8"
              strokeLinecap="round"
              strokeLinejoin="round"
              points={metrics.pointsAttr}
            />
          )}

          {/* Pulsing Live Head Indicator */}
          {metrics.hasData && (
            <g>
              <circle
                cx={metrics.headX}
                cy={metrics.headY}
                r="8"
                fill={metrics.statusColor}
                opacity="0.25"
              />
              <circle
                cx={metrics.headX}
                cy={metrics.headY}
                r="4.5"
                fill={metrics.statusColor}
                stroke="#ffffff"
                strokeWidth="1.5"
              />
            </g>
          )}
        </svg>

        {/* Confidence & Safety Telemetry Strip */}
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(3, minmax(0, 1fr))',
            gap: 8,
            marginTop: 8,
          }}
        >
          <div
            style={{
              background: cardBg,
              border: `1px solid ${borderCol}`,
              borderRadius: 8,
              padding: '7px 9px',
              textAlign: 'center',
            }}
          >
            <div style={{ fontSize: 10, color: mutedText, fontWeight: 700 }}>CONFIDENCE</div>
            <div style={{ fontSize: 15, fontWeight: 900, color: metrics.statusColor }}>
              {metrics.hasData ? `${metrics.safetyConfidence.toFixed(1)}%` : '--'}
            </div>
          </div>

          <div
            style={{
              background: cardBg,
              border: `1px solid ${borderCol}`,
              borderRadius: 8,
              padding: '7px 9px',
              textAlign: 'center',
            }}
          >
            <div style={{ fontSize: 10, color: mutedText, fontWeight: 700 }}>BARRIER PROXIMITY</div>
            <div style={{ fontSize: 15, fontWeight: 900, color: metrics.corridorPct >= 75 ? '#ef4444' : strongText }}>
              {metrics.hasData ? `${metrics.corridorPct}% Used` : '--'}
            </div>
          </div>

          <div
            style={{
              background: cardBg,
              border: `1px solid ${borderCol}`,
              borderRadius: 8,
              padding: '7px 9px',
              textAlign: 'center',
            }}
          >
            <div style={{ fontSize: 10, color: mutedText, fontWeight: 700 }}>SAFE TICKS STREAK</div>
            <div style={{ fontSize: 15, fontWeight: 900, color: '#38bdf8' }}>
              {metrics.hasData ? `${metrics.safeStreak}/${metrics.maxSafeWindow}` : '--'}
            </div>
          </div>
        </div>

        {/* Confidence Verdict */}
        <div
          style={{
            marginTop: 8,
            padding: '8px 10px',
            borderRadius: 8,
            background: `${metrics.statusColor}1a`,
            border: `1px solid ${metrics.statusColor}66`,
            color: metrics.statusColor,
            fontWeight: 800,
            fontSize: 12,
            textAlign: 'center',
          }}
        >
          {metrics.verdict} • {GROWTH_RATE_CONFIG[growthRate].riskNote}
        </div>
      </div>

      {/* Preserve synced summary fields cleanly */}
      <div className="match-grid" style={{ marginTop: 10 }}>
        <div className="stat-item">
          <div className="stat-label">Market Trend</div>
          <div id="accu_trend" className="stat-value">{accuTrend}</div>
        </div>
        <div className="stat-item">
          <div className="stat-label">Growth Delta (10t)</div>
          <div id="accu_growth" className="stat-value">{accuGrowth}</div>
        </div>
      </div>
      <div id="accu_signal" className="signal" style={{ textAlign: 'center' }}>
        {accuSignal}
      </div>
    </div>
  );
};
