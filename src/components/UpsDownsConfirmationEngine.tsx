import React, { useMemo, useState } from 'react';

interface UpsDownsConfirmationEngineProps {
  theme: 'dark' | 'light';
  selectedVol: string;
  livePrices: number[];
  udRatio: string;
  udBias: string;
  udSignal: string;
}

type UdDurationMode = 'auto' | '2t' | '5t';

interface DurationEvaluation {
  duration: '2t' | '5t';
  label: string;
  direction: 'UP' | 'DOWN' | 'NEUTRAL';
  confidence: number;
  confirmations: {
    name: string;
    passed: boolean;
    detail: string;
  }[];
  passedCount: number;
  status: 'CONFIRMED' | 'BUILDING' | 'WAIT';
}

function calcEma(series: number[], period: number): number {
  if (series.length === 0) return 0;
  const k = 2 / (period + 1);
  let ema = series[0];
  for (let i = 1; i < series.length; i++) {
    ema = series[i] * k + ema * (1 - k);
  }
  return ema;
}

export const UpsDownsConfirmationEngine: React.FC<UpsDownsConfirmationEngineProps> = ({
  theme,
  selectedVol,
  livePrices,
  udRatio,
  udBias,
  udSignal,
}) => {
  const [selectedMode, setSelectedMode] = useState<UdDurationMode>('auto');
  const isDark = theme === 'dark';

  const analysis = useMemo(() => {
    const windowPrices = livePrices.slice(-24);
    const dirs: ('up' | 'down' | 'flat')[] = [];
    for (let i = 1; i < windowPrices.length; i++) {
      const diff = windowPrices[i] - windowPrices[i - 1];
      dirs.push(diff > 0 ? 'up' : diff < 0 ? 'down' : 'flat');
    }

    const recent20Dirs = dirs.slice(-20);
    const ups20 = recent20Dirs.filter((d) => d === 'up').length;
    const downs20 = recent20Dirs.filter((d) => d === 'down').length;
    const totalDir20 = Math.max(1, ups20 + downs20);
    const dominanceDir: 'UP' | 'DOWN' | 'NEUTRAL' =
      ups20 > downs20 ? 'UP' : downs20 > ups20 ? 'DOWN' : 'NEUTRAL';
    const dominancePct = Math.round((Math.max(ups20, downs20) / totalDir20) * 100);

    const ema5 = calcEma(windowPrices, 5);
    const ema13 = calcEma(windowPrices, 13);
    const emaDir: 'UP' | 'DOWN' | 'NEUTRAL' =
      ema5 > ema13 ? 'UP' : ema5 < ema13 ? 'DOWN' : 'NEUTRAL';

    // Anti-whipsaw: count direction flips in last 8 ticks
    const last8 = dirs.slice(-8).filter((d) => d !== 'flat');
    let flips = 0;
    for (let i = 1; i < last8.length; i++) {
      if (last8[i] !== last8[i - 1]) flips++;
    }
    const lowChop = flips <= 3;

    // 2-TICK EVALUATION: Focuses on immediate 2-tick impulse + micro-alignment
    const last2 = dirs.slice(-2);
    const twoTickSlopeDir: 'UP' | 'DOWN' | 'NEUTRAL' =
      last2.length === 2 && last2[0] === 'up' && last2[1] === 'up'
        ? 'UP'
        : last2.length === 2 && last2[0] === 'down' && last2[1] === 'down'
        ? 'DOWN'
        : 'NEUTRAL';

    const dir2Target =
      twoTickSlopeDir !== 'NEUTRAL' ? twoTickSlopeDir : emaDir !== 'NEUTRAL' ? emaDir : dominanceDir;

    const c2Slope = twoTickSlopeDir !== 'NEUTRAL' && twoTickSlopeDir === dir2Target;
    const c2Ema = emaDir !== 'NEUTRAL' && emaDir === dir2Target;
    const c2Dominance = dominancePct >= 58 && dominanceDir === dir2Target;
    const c2AntiChop = lowChop || c2Slope;

    const pass2Count = [c2Slope, c2Ema, c2Dominance, c2AntiChop].filter(Boolean).length;
    const conf2 = Math.min(
      96.5,
      Math.max(
        48.0,
        Math.round(
          (48 +
            (c2Slope ? 18 : 0) +
            (c2Ema ? 14 : 0) +
            (c2Dominance ? Math.min(12, (dominancePct - 50) * 0.6) : 0) +
            (c2AntiChop ? 6 : 0)) *
            10
        ) / 10
      )
    );

    const eval2t: DurationEvaluation = {
      duration: '2t',
      label: '2 TICKS SNIPER',
      direction: dir2Target,
      confidence: conf2,
      passedCount: pass2Count,
      status: pass2Count === 4 && conf2 >= 82 ? 'CONFIRMED' : pass2Count >= 3 ? 'BUILDING' : 'WAIT',
      confirmations: [
        { name: '2-Tick Impulse', passed: c2Slope, detail: c2Slope ? `2/2 ticks ${dir2Target}` : 'Mixed last 2 ticks' },
        { name: 'EMA 5/13 Cross', passed: c2Ema, detail: c2Ema ? `Aligned ${emaDir}` : 'Flat/Cross' },
        { name: '20-Tick Bias ≥58%', passed: c2Dominance, detail: `${dominancePct}% ${dominanceDir}` },
        { name: 'Anti-Whipsaw', passed: c2AntiChop, detail: `${flips} flips / 8t` },
      ],
    };

    // 5-TICK EVALUATION: Focuses on sustained 5-tick trend structure & momentum continuation
    const last5 = dirs.slice(-5);
    const up5 = last5.filter((d) => d === 'up').length;
    const down5 = last5.filter((d) => d === 'down').length;
    const fiveTickDir: 'UP' | 'DOWN' | 'NEUTRAL' =
      up5 >= 4 ? 'UP' : down5 >= 4 ? 'DOWN' : emaDir !== 'NEUTRAL' ? emaDir : dominanceDir;

    const c5Window = (fiveTickDir === 'UP' && up5 >= 4) || (fiveTickDir === 'DOWN' && down5 >= 4);
    const c5Ema = emaDir !== 'NEUTRAL' && emaDir === fiveTickDir;
    const c5Dominance = dominancePct >= 62 && dominanceDir === fiveTickDir;
    const c5TrendHold =
      windowPrices.length >= 6 &&
      ((fiveTickDir === 'UP' && windowPrices[windowPrices.length - 1] > windowPrices[windowPrices.length - 6]) ||
        (fiveTickDir === 'DOWN' && windowPrices[windowPrices.length - 1] < windowPrices[windowPrices.length - 6]));

    const pass5Count = [c5Window, c5Ema, c5Dominance, c5TrendHold].filter(Boolean).length;
    const conf5 = Math.min(
      97.2,
      Math.max(
        48.0,
        Math.round(
          (48 +
            (c5Window ? 18 : 0) +
            (c5Ema ? 14 : 0) +
            (c5Dominance ? Math.min(12, (dominancePct - 50) * 0.6) : 0) +
            (c5TrendHold ? 7 : 0)) *
            10
        ) / 10
      )
    );

    const eval5t: DurationEvaluation = {
      duration: '5t',
      label: '5 TICKS TREND',
      direction: fiveTickDir,
      confidence: conf5,
      passedCount: pass5Count,
      status: pass5Count === 4 && conf5 >= 82 ? 'CONFIRMED' : pass5Count >= 3 ? 'BUILDING' : 'WAIT',
      confirmations: [
        { name: '5-Tick Flow (≥4/5)', passed: c5Window, detail: `${Math.max(up5, down5)}/5 ${fiveTickDir}` },
        { name: 'EMA 5/13 Trend', passed: c5Ema, detail: c5Ema ? `Holding ${emaDir}` : 'Weak spread' },
        { name: '20-Tick Bias ≥62%', passed: c5Dominance, detail: `${dominancePct}% ${dominanceDir}` },
        { name: '5-Tick Net Displacement', passed: c5TrendHold, detail: c5TrendHold ? 'Clean net move' : 'Flat net move' },
      ],
    };

    const bestEval =
      selectedMode === '2t'
        ? eval2t
        : selectedMode === '5t'
        ? eval5t
        : eval5t.passedCount > eval2t.passedCount ||
          (eval5t.passedCount === eval2t.passedCount && eval5t.confidence >= eval2t.confidence)
        ? eval5t
        : eval2t;

    return {
      hasData: windowPrices.length >= 6,
      recent20Dirs,
      eval2t,
      eval5t,
      bestEval,
    };
  }, [livePrices, selectedMode]);

  const cardBg = isDark ? '#0b1220' : '#f8fafc';
  const borderCol = isDark ? '#1e293b' : '#cbd5e1';
  const mutedText = isDark ? '#94a3b8' : '#475569';
  const strongText = isDark ? '#f8fafc' : '#0f172a';

  const getStatusColor = (ev: DurationEvaluation) =>
    ev.status === 'CONFIRMED' ? '#10b981' : ev.status === 'BUILDING' ? '#f59e0b' : '#ef4444';

  const activeColor = getStatusColor(analysis.bestEval);

  return (
    <div style={{ marginTop: 10 }}>
      {/* Mode Selector: Auto / 2 Ticks / 5 Ticks */}
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          flexWrap: 'wrap',
          gap: 8,
          marginBottom: 10,
        }}
      >
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
          {(
            [
              { id: 'auto', label: '🎯 Auto Best (2t / 5t)' },
              { id: '2t', label: '⚡ 2 Ticks Sniper' },
              { id: '5t', label: '🛡️ 5 Ticks Trend' },
            ] as { id: UdDurationMode; label: string }[]
          ).map((tab) => {
            const active = selectedMode === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setSelectedMode(tab.id)}
                style={{
                  padding: '5px 10px',
                  borderRadius: 6,
                  fontSize: 11,
                  fontWeight: 800,
                  cursor: 'pointer',
                  border: active ? '1px solid #38bdf8' : `1px solid ${borderCol}`,
                  background: active ? 'rgba(56, 189, 248, 0.18)' : cardBg,
                  color: active ? '#38bdf8' : mutedText,
                }}
              >
                {tab.label}
              </button>
            );
          })}
        </div>

        <span style={{ fontSize: 11, fontWeight: 700, color: mutedText }}>
          {selectedVol} • Live 20-Tick Confirmation
        </span>
      </div>

      {/* Live 20-Tick Direction Strip */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 4,
          flexWrap: 'wrap',
          padding: '8px 10px',
          background: isDark ? '#060b14' : '#ffffff',
          border: `1px solid ${borderCol}`,
          borderRadius: 8,
          marginBottom: 10,
        }}
      >
        <span style={{ fontSize: 10, fontWeight: 800, color: mutedText, marginRight: 4 }}>
          LAST 20 TICKS:
        </span>
        {analysis.recent20Dirs.length === 0 ? (
          <span style={{ fontSize: 11, color: mutedText }}>Waiting for live ticks...</span>
        ) : (
          analysis.recent20Dirs.map((dir, idx) => (
            <span
              key={idx}
              style={{
                width: 18,
                height: 18,
                borderRadius: 4,
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                fontSize: 10,
                fontWeight: 900,
                background:
                  dir === 'up'
                    ? 'rgba(16, 185, 129, 0.2)'
                    : dir === 'down'
                    ? 'rgba(239, 68, 68, 0.2)'
                    : 'rgba(148, 163, 184, 0.15)',
                color: dir === 'up' ? '#10b981' : dir === 'down' ? '#ef4444' : '#94a3b8',
                border:
                  idx === analysis.recent20Dirs.length - 1
                    ? '1.5px solid #38bdf8'
                    : '1px solid transparent',
              }}
              title={`Tick ${idx + 1}: ${dir.toUpperCase()}`}
            >
              {dir === 'up' ? '▲' : dir === 'down' ? '▼' : '•'}
            </span>
          ))
        )}
      </div>

      {/* Dual 2-Tick & 5-Tick Confirmation Cards */}
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))',
          gap: 10,
          marginBottom: 10,
        }}
      >
        {[analysis.eval2t, analysis.eval5t].map((ev) => {
          const cColor = getStatusColor(ev);
          const isBest = analysis.bestEval.duration === ev.duration;
          return (
            <div
              key={ev.duration}
              style={{
                background: cardBg,
                border: `1.5px solid ${isBest ? cColor : borderCol}`,
                borderRadius: 10,
                padding: '10px 12px',
              }}
            >
              <div
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  marginBottom: 6,
                }}
              >
                <span style={{ fontSize: 12, fontWeight: 900, color: strongText }}>
                  {ev.label} {isBest ? '★' : ''}
                </span>
                <span
                  style={{
                    fontSize: 11,
                    fontWeight: 900,
                    color: cColor,
                    background: `${cColor}1f`,
                    padding: '2px 8px',
                    borderRadius: 6,
                  }}
                >
                  {ev.passedCount}/4 • {ev.confidence.toFixed(1)}%
                </span>
              </div>

              {/* 4 Confirmation Bars */}
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 4, marginBottom: 8 }}>
                {ev.confirmations.map((c, idx) => (
                  <div
                    key={idx}
                    style={{
                      height: 6,
                      borderRadius: 3,
                      background: c.passed ? '#10b981' : isDark ? '#1e293b' : '#cbd5e1',
                    }}
                  />
                ))}
              </div>

              <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                {ev.confirmations.map((c, idx) => (
                  <div
                    key={idx}
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      fontSize: 10.5,
                      color: c.passed ? (isDark ? '#d1fae5' : '#065f46') : mutedText,
                    }}
                  >
                    <span>{c.passed ? '✅' : '⏳'} {c.name}</span>
                    <span style={{ fontWeight: 700 }}>{c.detail}</span>
                  </div>
                ))}
              </div>

              <div
                style={{
                  marginTop: 8,
                  paddingTop: 6,
                  borderTop: `1px solid ${borderCol}`,
                  fontSize: 11,
                  fontWeight: 900,
                  color: cColor,
                  textAlign: 'center',
                }}
              >
                {ev.status === 'CONFIRMED'
                  ? `🚀 CONFIRMED ${ev.duration === '2t' ? '2 TICKS' : '5 TICKS'} ${ev.direction} ${ev.direction === 'UP' ? '↑' : '↓'}`
                  : ev.status === 'BUILDING'
                  ? `⚡ BUILDING ${ev.direction} (${ev.passedCount}/4)`
                  : '🔴 WAIT — NO CLEAR CONFIRMATION'}
              </div>
            </div>
          );
        })}
      </div>

      {/* Master Confirmed Entry Banner */}
      <div
        style={{
          padding: '10px 12px',
          borderRadius: 8,
          background: `${activeColor}1a`,
          border: `1.5px solid ${activeColor}`,
          color: activeColor,
          fontWeight: 900,
          fontSize: 12.5,
          textAlign: 'center',
          marginBottom: 10,
        }}
      >
        {!analysis.hasData
          ? '⏳ COLLECTING LIVE TICKS FOR 2-TICK & 5-TICK CONFIRMATION...'
          : analysis.bestEval.status === 'CONFIRMED'
          ? `✅ 4/4 CONFIRMATION READY: TRADE ${
              analysis.bestEval.duration === '2t' ? '2 TICKS' : '5 TICKS'
            } ${analysis.bestEval.direction} ${
              analysis.bestEval.direction === 'UP' ? '↑' : '↓'
            } (${analysis.bestEval.confidence.toFixed(1)}% CONFIDENCE)`
          : `⚠️ ${analysis.bestEval.passedCount}/4 GATES PASSED (${
              analysis.bestEval.duration === '2t' ? '2 TICKS' : '5 TICKS'
            } ${analysis.bestEval.direction}) — WAIT FOR 4/4 GREEN CONFIRMATION BEFORE ENTERING`}
      </div>

      {/* Preserve existing summary stats */}
      <div className="match-grid">
        <div className="stat-item">
          <div className="stat-label">Tick Ratio</div>
          <div id="ud_ratio" className="stat-value">{udRatio}</div>
        </div>
        <div className="stat-item">
          <div className="stat-label">Trend Bias</div>
          <div id="ud_bias" className="stat-value">{udBias}</div>
        </div>
      </div>
      <div id="ud_signal" className="signal" style={{ textAlign: 'center' }}>
        {udSignal}
      </div>
    </div>
  );
};
