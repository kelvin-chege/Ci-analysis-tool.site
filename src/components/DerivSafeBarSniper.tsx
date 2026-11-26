/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useEffect, useMemo, useRef, useState } from 'react';

export interface DerivSafeBarSniperProps {
  digits: number[];
  latestDigit: number | string;
  marketName: string;
  bullStrength: number;
  bearStrength: number;
  soundEnabled?: boolean;
  onConfirmedSignal?: (contractLabel: string, probability: number) => void;
}

export type SafeContractType = 'OVER 1' | 'OVER 2' | 'UNDER 8' | 'UNDER 7';

interface BarRankInfo {
  digit: number;
  count: number;
  pct: number;
  role: 'GREEN' | 'PURPLE' | 'AMBER' | 'RED' | 'NEUTRAL';
  roleLabel: string;
  color: string;
}

interface CandidateSetup {
  contract: SafeContractType;
  barrierDigit: number;
  winDigitsLabel: string;
  loseDigitsLabel: string;
  calculatedProb: number;
  markovProb: number;
  recent10WinPct: number;
  recent5LoseCount: number;
  isClusterDanger: boolean;
  checks: { label: string; passed: boolean; detail: string }[];
  passedCount: number;
  totalChecks: number;
  isPullbackTrigger: boolean;
  isConfirmed: boolean;
  entryTriggerTitle: string;
  entryPointRule: string;
  score: number;
}

export const DerivSafeBarSniper: React.FC<DerivSafeBarSniperProps> = ({
  digits,
  latestDigit,
  marketName,
  bullStrength,
  bearStrength,
  soundEnabled = true,
  onConfirmedSignal,
}) => {
  const [lookbackWindow, setLookbackWindow] = useState<number>(50);
  const [focusMode, setFocusMode] = useState<'AUTO' | SafeContractType>('AUTO');
  const [countdownSec, setCountdownSec] = useState<number>(0);

  // Honest real-time self-verification against the next tick
  const [verifiedStats, setVerifiedStats] = useState<{
    wins: number;
    losses: number;
    lastResult: 'WIN ✅' | 'LOSS ❌' | null;
    lastDetail: string;
  }>({ wins: 0, losses: 0, lastResult: null, lastDetail: '' });

  const pendingTradeRef = useRef<{
    contract: SafeContractType;
    marketName: string;
    atSeq: number;
  } | null>(null);
  const lastAnnouncedKeyRef = useRef<string>('');
  const tickSeqRef = useRef<number>(0);
  const prevMarketRef = useRef<string>(marketName);
  const prevDigitsRef = useRef<number[]>(digits);
  const prevDigitsLenRef = useRef<number>(digits.length);

  // Reset pending signals & announcement gate when switching volatility market
  useEffect(() => {
    if (prevMarketRef.current !== marketName) {
      prevMarketRef.current = marketName;
      pendingTradeRef.current = null;
      lastAnnouncedKeyRef.current = '';
      prevDigitsLenRef.current = digits.length;
      prevDigitsRef.current = digits;
    }
  }, [marketName, digits]);

  // Grade any pending confirmed signal on the very next live tick that arrives (works at 1000-tick cap too)
  useEffect(() => {
    const isNewArrayRef = digits !== prevDigitsRef.current;
    const prevLen = prevDigitsLenRef.current;
    prevDigitsRef.current = digits;
    prevDigitsLenRef.current = digits.length;

    if (!digits.length) return;

    // Detect initial historical batch load vs live incremental tick
    const isInitialBatch = prevLen === 0 && digits.length >= 20;
    if (!isInitialBatch && isNewArrayRef) {
      if (digits.length > prevLen) {
        tickSeqRef.current += digits.length - prevLen;
      } else {
        // Ring-buffer shifted (e.g. capped at 1000 ticks)
        tickSeqRef.current += 1;
      }
    }

    const pending = pendingTradeRef.current;
    if (!pending) return;
    if (pending.marketName !== marketName) {
      pendingTradeRef.current = null;
      return;
    }

    if (tickSeqRef.current > pending.atSeq) {
      const outcomeDigit = digits[digits.length - 1];
      let won = false;
      if (pending.contract === 'OVER 1') won = outcomeDigit > 1;
      else if (pending.contract === 'OVER 2') won = outcomeDigit > 2;
      else if (pending.contract === 'UNDER 8') won = outcomeDigit < 8;
      else if (pending.contract === 'UNDER 7') won = outcomeDigit < 7;

      setVerifiedStats((prev) => ({
        wins: prev.wins + (won ? 1 : 0),
        losses: prev.losses + (won ? 0 : 1),
        lastResult: won ? 'WIN ✅' : 'LOSS ❌',
        lastDetail: `${pending.contract} settled at digit ${outcomeDigit}`,
      }));
      pendingTradeRef.current = null;
    }
  }, [digits, marketName]);

  const analysis = useMemo(() => {
    const activeNum =
      typeof latestDigit === 'number'
        ? latestDigit
        : latestDigit !== '-' && !isNaN(Number(latestDigit))
          ? Number(latestDigit)
          : null;

    const sample = digits.slice(-lookbackWindow);
    const total = sample.length;
    const hasEnoughData = total >= 25;

    const counts: Record<number, number> = { 0: 0, 1: 0, 2: 0, 3: 0, 4: 0, 5: 0, 6: 0, 7: 0, 8: 0, 9: 0 };
    sample.forEach((d) => {
      if (d >= 0 && d <= 9) counts[d] = (counts[d] || 0) + 1;
    });

    const raw = Array.from({ length: 10 }, (_, d) => ({
      digit: d,
      count: counts[d],
      pct: total > 0 ? (counts[d] / total) * 100 : 10,
    }));

    const sortedDesc = [...raw].sort((a, b) => (b.count !== a.count ? b.count - a.count : a.digit - b.digit));
    const greenDigit = sortedDesc[0].digit;
    const purpleDigit = sortedDesc[1].digit;
    const amberDigit = sortedDesc[sortedDesc.length - 2].digit;
    const redDigit = sortedDesc[sortedDesc.length - 1].digit;

    const bars: BarRankInfo[] = raw.map((item) => {
      if (item.digit === greenDigit) {
        return {
          ...item,
          role: 'GREEN',
          roleLabel: 'GREEN BAR (Highest)',
          color: '#10b981',
        };
      }
      if (item.digit === purpleDigit) {
        return {
          ...item,
          role: 'PURPLE',
          roleLabel: 'PURPLE BAR (2nd Highest)',
          color: '#6366f1',
        };
      }
      if (item.digit === amberDigit) {
        return {
          ...item,
          role: 'AMBER',
          roleLabel: 'AMBER BAR (2nd Lowest)',
          color: '#f59e0b',
        };
      }
      if (item.digit === redDigit) {
        return {
          ...item,
          role: 'RED',
          roleLabel: 'RED BAR (Lowest)',
          color: '#ef4444',
        };
      }
      return {
        ...item,
        role: 'NEUTRAL',
        roleLabel: 'NEUTRAL BAR',
        color: '#475569',
      };
    });

    const maxPct = Math.max(...bars.map((b) => b.pct), 14);

    // Markov conditional probability given current digit (across all collected digits)
    const currD = activeNum !== null ? activeNum : (sample[sample.length - 1] ?? 5);
    const transCounts = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
    let transTotal = 0;
    for (let i = 0; i < digits.length - 1; i++) {
      if (digits[i] === currD) {
        transCounts[digits[i + 1]]++;
        transTotal++;
      }
    }

    const markovProbOfSet = (predicate: (d: number) => boolean): number => {
      // Blend full-window empirical rate with Laplace-smoothed Markov transition
      let empWin = 0;
      sample.forEach((d) => {
        if (predicate(d)) empWin++;
      });
      const empRate = total > 0 ? empWin / total : 0.7;
      if (transTotal < 2) return Number((empRate * 100).toFixed(1));
      let transWin = 0;
      for (let d = 0; d <= 9; d++) {
        if (predicate(d)) transWin += transCounts[d];
      }
      // Laplace smooth toward empirical base rate
      const markovRate = (transWin + 2 * empRate) / (transTotal + 2);
      const blended = 0.55 * markovRate + 0.45 * empRate;
      return Number((blended * 100).toFixed(1));
    };

    const last10 = digits.slice(-10);
    const recent10Pct = (predicate: (d: number) => boolean): number => {
      if (!last10.length) return 0;
      const w = last10.filter(predicate).length;
      return Math.round((w / last10.length) * 100);
    };

    const last5 = digits.slice(-5);
    const last2 = digits.slice(-2);

    const freqSumPct = (targetDigits: number[]): number =>
      Number(
        targetDigits
          .reduce((sum, d) => sum + (bars[d]?.pct || 0), 0)
          .toFixed(1)
      );

    const buildEntryMeta = (
      contract: SafeContractType,
      winDigitsLabel: string,
      loseDigits: number[],
      isConfirmed: boolean,
      isPullbackTrigger: boolean,
      isClusterDanger: boolean,
      recent5LoseCount: number,
      passedCount: number,
      totalChecks: number,
      calcProb: number
    ) => {
      const loseDigitsLabel = loseDigits.join(', ');
      if (!hasEnoughData) {
        return {
          loseDigitsLabel,
          entryTriggerTitle: `⏳ CALIBRATING (${total}/25 TICKS)`,
          entryPointRule: `Wait for at least 25 live ticks before triggering ${contract}. Never guess early ticks.`,
        };
      }
      if (isClusterDanger) {
        return {
          loseDigitsLabel,
          entryTriggerTitle: '🛡️ LOSS-CLUSTER SHIELD — WAIT (DO NOT ENTER)',
          entryPointRule: `${recent5LoseCount} losing digits (${loseDigitsLabel}) printed in the last 5 ticks. Stand aside & wait for 2 clean winning digits (${winDigitsLabel}) so you avoid wipeout clusters.`,
        };
      }
      if (isConfirmed && isPullbackTrigger) {
        return {
          loseDigitsLabel,
          entryTriggerTitle: `🔥 PULLBACK TRIGGER HIT (D${currD}) — ENTER ${contract} NOW ✅`,
          entryPointRule: `Isolated pullback digit D${currD} just printed inside ${calcProb}% safe flow (no cluster). Immediately ENTER ${contract} (1 Tick) now!`,
        };
      }
      if (isConfirmed) {
        return {
          loseDigitsLabel,
          entryTriggerTitle: `✅ CONFIRMED ENTRY WINDOW — ENTER ${contract} (1 TICK)`,
          entryPointRule: `All ${passedCount}/${totalChecks} bars & Cluster Guard are GREEN (${calcProb}% prob). Enter ${contract} (1 Tick) now, or snipe right after digit ${loseDigitsLabel} appears.`,
        };
      }
      return {
        loseDigitsLabel,
        entryTriggerTitle: `⏳ STAND ASIDE — WAITING ENTRY GATE (${passedCount}/${totalChecks})`,
        entryPointRule: `Do NOT enter yet. Wait for all ${totalChecks} checks to pass ✅ and enter right after a clean digit ${loseDigitsLabel} pullback (with zero 5-tick cluster).`,
      };
    };

    // Build Candidate 1: OVER 1 (wins on 2..9)
    const buildOver1 = (): CandidateSetup => {
      const loseDigits = [0, 1];
      const losePct = freqSumPct(loseDigits);
      const winPct = Number((100 - losePct).toFixed(1));
      const mProb = markovProbOfSet((d) => d >= 2);
      const r10 = recent10Pct((d) => d >= 2);
      const recent5LoseCount = last5.filter((d) => loseDigits.includes(d)).length;
      const last2BothLose = last2.length === 2 && loseDigits.includes(last2[0]) && loseDigits.includes(last2[1]);
      const isClusterDanger = recent5LoseCount >= 2 || last2BothLose;

      const c1 = hasEnoughData && greenDigit >= 2 && purpleDigit >= 2;
      const c2 = hasEnoughData && (loseDigits.includes(redDigit) || loseDigits.includes(amberDigit));
      const c3 = hasEnoughData && losePct <= 16.5 && winPct >= 83.5;
      const c4 = hasEnoughData && mProb >= 84.0 && r10 >= 80;
      const c5 = bullStrength >= 45 || !loseDigits.includes(currD) || mProb >= 86;
      const c6 = hasEnoughData && !isClusterDanger;

      const checks = [
        {
          label: 'Green & Purple Bars Safe (>=2)',
          passed: c1,
          detail: `Green=D${greenDigit}, Purple=D${purpleDigit}`,
        },
        {
          label: 'Red/Amber Weak Bar in {0,1}',
          passed: c2,
          detail: `Red=D${redDigit}, Amber=D${amberDigit}`,
        },
        {
          label: 'Safe Zone Freq >= 83.5%',
          passed: c3,
          detail: `2-9=${winPct}% ({0,1}=${losePct}%)`,
        },
        {
          label: 'Markov & Last-10 Confirm',
          passed: c4,
          detail: `Markov ${mProb}% | Last10 ${r10}%`,
        },
        {
          label: 'Loss-Cluster Shield (5T)',
          passed: c6,
          detail: isClusterDanger ? `Blocked: ${recent5LoseCount} loses in 5T` : `Clean (${recent5LoseCount} lose in 5T)`,
        },
      ];
      const passedCount = checks.filter((c) => c.passed).length;
      const isPullbackTrigger = loseDigits.includes(currD) && !isClusterDanger;
      const isConfirmed = hasEnoughData && c1 && c2 && c3 && c4 && c5 && c6;
      const calcProb = Number(Math.min(97.5, Math.max(60, 0.5 * winPct + 0.5 * mProb)).toFixed(1));
      const meta = buildEntryMeta('OVER 1', 'Digits 2 – 9 Win', loseDigits, isConfirmed, isPullbackTrigger, isClusterDanger, recent5LoseCount, passedCount, checks.length, calcProb);

      return {
        contract: 'OVER 1',
        barrierDigit: 1,
        winDigitsLabel: 'Digits 2 – 9 Win',
        loseDigitsLabel: meta.loseDigitsLabel,
        calculatedProb: calcProb,
        markovProb: mProb,
        recent10WinPct: r10,
        recent5LoseCount,
        isClusterDanger,
        checks,
        passedCount,
        totalChecks: checks.length,
        isPullbackTrigger,
        isConfirmed,
        entryTriggerTitle: meta.entryTriggerTitle,
        entryPointRule: meta.entryPointRule,
        score: passedCount * 22 + calcProb * 0.25 + (isPullbackTrigger ? 4 : 0) - (isClusterDanger ? 40 : 0),
      };
    };

    // Build Candidate 2: OVER 2 (wins on 3..9)
    const buildOver2 = (): CandidateSetup => {
      const loseDigits = [0, 1, 2];
      const losePct = freqSumPct(loseDigits);
      const winPct = Number((100 - losePct).toFixed(1));
      const mProb = markovProbOfSet((d) => d >= 3);
      const r10 = recent10Pct((d) => d >= 3);
      const recent5LoseCount = last5.filter((d) => loseDigits.includes(d)).length;
      const last2BothLose = last2.length === 2 && loseDigits.includes(last2[0]) && loseDigits.includes(last2[1]);
      const isClusterDanger = recent5LoseCount >= 2 || last2BothLose;

      const c1 = hasEnoughData && greenDigit >= 3 && purpleDigit >= 3;
      const c2 = hasEnoughData && (loseDigits.includes(redDigit) || loseDigits.includes(amberDigit));
      const c3 = hasEnoughData && losePct <= 24.5 && winPct >= 75.5;
      const c4 = hasEnoughData && mProb >= 78.0 && r10 >= 80;
      const c5 = bullStrength >= 48;
      const c6 = hasEnoughData && !isClusterDanger;

      const checks = [
        {
          label: 'Green & Purple Bars Safe (>=3)',
          passed: c1,
          detail: `Green=D${greenDigit}, Purple=D${purpleDigit}`,
        },
        {
          label: 'Red/Amber Weak Bar in {0,1,2}',
          passed: c2,
          detail: `Red=D${redDigit}, Amber=D${amberDigit}`,
        },
        {
          label: 'Safe Zone Freq >= 75.5%',
          passed: c3,
          detail: `3-9=${winPct}% ({0-2}=${losePct}%)`,
        },
        {
          label: 'Markov & Last-10 + Bull Bar',
          passed: c4 && c5,
          detail: `Markov ${mProb}% | Last10 ${r10}% | Bull ${bullStrength}%`,
        },
        {
          label: 'Loss-Cluster Shield (5T)',
          passed: c6,
          detail: isClusterDanger ? `Blocked: ${recent5LoseCount} loses in 5T` : `Clean (${recent5LoseCount} lose in 5T)`,
        },
      ];
      const passedCount = checks.filter((c) => c.passed).length;
      const isPullbackTrigger = loseDigits.includes(currD) && !isClusterDanger;
      const isConfirmed = hasEnoughData && c1 && c2 && c3 && c4 && c5 && c6;
      const calcProb = Number(Math.min(95.0, Math.max(55, 0.5 * winPct + 0.5 * mProb)).toFixed(1));
      const meta = buildEntryMeta('OVER 2', 'Digits 3 – 9 Win', loseDigits, isConfirmed, isPullbackTrigger, isClusterDanger, recent5LoseCount, passedCount, checks.length, calcProb);

      return {
        contract: 'OVER 2',
        barrierDigit: 2,
        winDigitsLabel: 'Digits 3 – 9 Win',
        loseDigitsLabel: meta.loseDigitsLabel,
        calculatedProb: calcProb,
        markovProb: mProb,
        recent10WinPct: r10,
        recent5LoseCount,
        isClusterDanger,
        checks,
        passedCount,
        totalChecks: checks.length,
        isPullbackTrigger,
        isConfirmed,
        entryTriggerTitle: meta.entryTriggerTitle,
        entryPointRule: meta.entryPointRule,
        score: passedCount * 22 + calcProb * 0.22 + (isPullbackTrigger ? 4 : 0) - (isClusterDanger ? 40 : 0),
      };
    };

    // Build Candidate 3: UNDER 8 (wins on 0..7)
    const buildUnder8 = (): CandidateSetup => {
      const loseDigits = [8, 9];
      const losePct = freqSumPct(loseDigits);
      const winPct = Number((100 - losePct).toFixed(1));
      const mProb = markovProbOfSet((d) => d <= 7);
      const r10 = recent10Pct((d) => d <= 7);
      const recent5LoseCount = last5.filter((d) => loseDigits.includes(d)).length;
      const last2BothLose = last2.length === 2 && loseDigits.includes(last2[0]) && loseDigits.includes(last2[1]);
      const isClusterDanger = recent5LoseCount >= 2 || last2BothLose;

      const c1 = hasEnoughData && greenDigit <= 7 && purpleDigit <= 7;
      const c2 = hasEnoughData && (loseDigits.includes(redDigit) || loseDigits.includes(amberDigit));
      const c3 = hasEnoughData && losePct <= 16.5 && winPct >= 83.5;
      const c4 = hasEnoughData && mProb >= 84.0 && r10 >= 80;
      const c5 = bearStrength >= 45 || !loseDigits.includes(currD) || mProb >= 86;
      const c6 = hasEnoughData && !isClusterDanger;

      const checks = [
        {
          label: 'Green & Purple Bars Safe (<=7)',
          passed: c1,
          detail: `Green=D${greenDigit}, Purple=D${purpleDigit}`,
        },
        {
          label: 'Red/Amber Weak Bar in {8,9}',
          passed: c2,
          detail: `Red=D${redDigit}, Amber=D${amberDigit}`,
        },
        {
          label: 'Safe Zone Freq >= 83.5%',
          passed: c3,
          detail: `0-7=${winPct}% ({8,9}=${losePct}%)`,
        },
        {
          label: 'Markov & Last-10 Confirm',
          passed: c4,
          detail: `Markov ${mProb}% | Last10 ${r10}%`,
        },
        {
          label: 'Loss-Cluster Shield (5T)',
          passed: c6,
          detail: isClusterDanger ? `Blocked: ${recent5LoseCount} loses in 5T` : `Clean (${recent5LoseCount} lose in 5T)`,
        },
      ];
      const passedCount = checks.filter((c) => c.passed).length;
      const isPullbackTrigger = loseDigits.includes(currD) && !isClusterDanger;
      const isConfirmed = hasEnoughData && c1 && c2 && c3 && c4 && c5 && c6;
      const calcProb = Number(Math.min(97.5, Math.max(60, 0.5 * winPct + 0.5 * mProb)).toFixed(1));
      const meta = buildEntryMeta('UNDER 8', 'Digits 0 – 7 Win', loseDigits, isConfirmed, isPullbackTrigger, isClusterDanger, recent5LoseCount, passedCount, checks.length, calcProb);

      return {
        contract: 'UNDER 8',
        barrierDigit: 8,
        winDigitsLabel: 'Digits 0 – 7 Win',
        loseDigitsLabel: meta.loseDigitsLabel,
        calculatedProb: calcProb,
        markovProb: mProb,
        recent10WinPct: r10,
        recent5LoseCount,
        isClusterDanger,
        checks,
        passedCount,
        totalChecks: checks.length,
        isPullbackTrigger,
        isConfirmed,
        entryTriggerTitle: meta.entryTriggerTitle,
        entryPointRule: meta.entryPointRule,
        score: passedCount * 22 + calcProb * 0.25 + (isPullbackTrigger ? 4 : 0) - (isClusterDanger ? 40 : 0),
      };
    };

    // Build Candidate 4: UNDER 7 (wins on 0..6)
    const buildUnder7 = (): CandidateSetup => {
      const loseDigits = [7, 8, 9];
      const losePct = freqSumPct(loseDigits);
      const winPct = Number((100 - losePct).toFixed(1));
      const mProb = markovProbOfSet((d) => d <= 6);
      const r10 = recent10Pct((d) => d <= 6);
      const recent5LoseCount = last5.filter((d) => loseDigits.includes(d)).length;
      const last2BothLose = last2.length === 2 && loseDigits.includes(last2[0]) && loseDigits.includes(last2[1]);
      const isClusterDanger = recent5LoseCount >= 2 || last2BothLose;

      const c1 = hasEnoughData && greenDigit <= 6 && purpleDigit <= 6;
      const c2 = hasEnoughData && (loseDigits.includes(redDigit) || loseDigits.includes(amberDigit));
      const c3 = hasEnoughData && losePct <= 24.5 && winPct >= 75.5;
      const c4 = hasEnoughData && mProb >= 78.0 && r10 >= 80;
      const c5 = bearStrength >= 48;
      const c6 = hasEnoughData && !isClusterDanger;

      const checks = [
        {
          label: 'Green & Purple Bars Safe (<=6)',
          passed: c1,
          detail: `Green=D${greenDigit}, Purple=D${purpleDigit}`,
        },
        {
          label: 'Red/Amber Weak Bar in {7,8,9}',
          passed: c2,
          detail: `Red=D${redDigit}, Amber=D${amberDigit}`,
        },
        {
          label: 'Safe Zone Freq >= 75.5%',
          passed: c3,
          detail: `0-6=${winPct}% ({7-9}=${losePct}%)`,
        },
        {
          label: 'Markov & Last-10 + Bear Bar',
          passed: c4 && c5,
          detail: `Markov ${mProb}% | Last10 ${r10}% | Bear ${bearStrength}%`,
        },
        {
          label: 'Loss-Cluster Shield (5T)',
          passed: c6,
          detail: isClusterDanger ? `Blocked: ${recent5LoseCount} loses in 5T` : `Clean (${recent5LoseCount} lose in 5T)`,
        },
      ];
      const passedCount = checks.filter((c) => c.passed).length;
      const isPullbackTrigger = loseDigits.includes(currD) && !isClusterDanger;
      const isConfirmed = hasEnoughData && c1 && c2 && c3 && c4 && c5 && c6;
      const calcProb = Number(Math.min(95.0, Math.max(55, 0.5 * winPct + 0.5 * mProb)).toFixed(1));
      const meta = buildEntryMeta('UNDER 7', 'Digits 0 – 6 Win', loseDigits, isConfirmed, isPullbackTrigger, isClusterDanger, recent5LoseCount, passedCount, checks.length, calcProb);

      return {
        contract: 'UNDER 7',
        barrierDigit: 7,
        winDigitsLabel: 'Digits 0 – 6 Win',
        loseDigitsLabel: meta.loseDigitsLabel,
        calculatedProb: calcProb,
        markovProb: mProb,
        recent10WinPct: r10,
        recent5LoseCount,
        isClusterDanger,
        checks,
        passedCount,
        totalChecks: checks.length,
        isPullbackTrigger,
        isConfirmed,
        entryTriggerTitle: meta.entryTriggerTitle,
        entryPointRule: meta.entryPointRule,
        score: passedCount * 22 + calcProb * 0.22 + (isPullbackTrigger ? 4 : 0) - (isClusterDanger ? 40 : 0),
      };
    };

    const candidates: CandidateSetup[] = [buildOver1(), buildOver2(), buildUnder8(), buildUnder7()];

    let selected: CandidateSetup;
    if (focusMode !== 'AUTO') {
      selected = candidates.find((c) => c.contract === focusMode) || candidates[0];
    } else {
      const confirmedOnes = candidates.filter((c) => c.isConfirmed).sort((a, b) => b.score - a.score);
      if (confirmedOnes.length > 0) {
        selected = confirmedOnes[0];
      } else {
        selected = [...candidates].sort((a, b) => b.score - a.score)[0];
      }
    }

    return {
      bars,
      maxPct,
      total,
      hasEnoughData,
      greenDigit,
      purpleDigit,
      amberDigit,
      redDigit,
      activeNum,
      candidates,
      selected,
    };
  }, [digits, latestDigit, lookbackWindow, focusMode, bullStrength, bearStrength]);

  // Trigger audio + countdown + live grade queueing when a brand new CONFIRMED signal appears
  useEffect(() => {
    const sel = analysis.selected;
    if (!sel.isConfirmed) {
      setCountdownSec(0);
      lastAnnouncedKeyRef.current = '';
      return;
    }

    if (!pendingTradeRef.current) {
      pendingTradeRef.current = {
        contract: sel.contract,
        marketName,
        atSeq: tickSeqRef.current,
      };
    }

    if (lastAnnouncedKeyRef.current !== `${marketName}_${sel.contract}`) {
      lastAnnouncedKeyRef.current = `${marketName}_${sel.contract}`;
      setCountdownSec(6);
      if (soundEnabled && onConfirmedSignal) {
        onConfirmedSignal(sel.contract, sel.calculatedProb);
      }
    }
  }, [analysis.selected.isConfirmed, analysis.selected.contract, analysis.selected.calculatedProb, digits, marketName, soundEnabled, onConfirmedSignal]);

  // Tick down the 6-second execution window timer
  useEffect(() => {
    if (countdownSec <= 0) return;
    const t = setInterval(() => {
      setCountdownSec((s) => (s > 0 ? s - 1 : 0));
    }, 1000);
    return () => clearInterval(t);
  }, [countdownSec]);

  const { selected, bars, maxPct, hasEnoughData, total } = analysis;
  const totalGraded = verifiedStats.wins + verifiedStats.losses;
  const liveWinRate = totalGraded > 0 ? ((verifiedStats.wins / totalGraded) * 100).toFixed(1) : '—';

  return (
    <div
      className="box"
      style={{
        background: 'linear-gradient(160deg, #0b1120 0%, #0f172a 60%, #111827 100%)',
        border: selected.isConfirmed ? '2px solid #10b981' : '1.5px solid #f59e0b',
        boxShadow: selected.isConfirmed
          ? '0 0 28px rgba(16, 185, 129, 0.28)'
          : '0 0 18px rgba(245, 158, 11, 0.14)',
        borderRadius: 14,
        padding: '16px',
        marginBottom: 14,
      }}
    >
      {/* HEADER */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10, marginBottom: 12 }}>
        <div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <span style={{ fontSize: 18 }}>🎯</span>
            <h3 style={{ margin: 0, color: '#00ffcc', fontSize: 15, fontWeight: 900, letterSpacing: '0.4px' }}>
              DERIV BAR-CONFIRMED EXECUTION ENGINE
            </h3>
            <span
              style={{
                fontSize: 10,
                background: 'rgba(16, 185, 129, 0.18)',
                color: '#34d399',
                border: '1px solid #10b981',
                padding: '2px 7px',
                borderRadius: 4,
                fontWeight: 800,
              }}
            >
              CONFIRM-FIRST • LOSS SHIELD 🛡️
            </span>
          </div>
          <div style={{ fontSize: 11, color: '#94a3b8', marginTop: 3 }}>
            Simple High-Probability Contracts Only: <b style={{ color: '#fff' }}>OVER 1 • OVER 2 • UNDER 8 • UNDER 7</b> | Market: <b style={{ color: '#00ffcc' }}>{marketName}</b> ({total} ticks analyzed)
          </div>
        </div>

        {/* Lookback & Mode Switcher */}
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
          <div style={{ display: 'flex', gap: 3, background: '#162033', padding: 3, borderRadius: 6, border: '1px solid #263550' }}>
            {[25, 50, 100].map((w) => (
              <button
                key={w}
                type="button"
                onClick={() => setLookbackWindow(w)}
                style={{
                  background: lookbackWindow === w ? '#00ffcc' : 'transparent',
                  color: lookbackWindow === w ? '#070b14' : '#94a3b8',
                  border: 'none',
                  borderRadius: 4,
                  padding: '3px 8px',
                  fontSize: 10,
                  fontWeight: 800,
                  cursor: 'pointer',
                }}
              >
                {w}T
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* CONTRACT SELECTOR PILLS (AUTO OR MANUAL CHECK) */}
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 12 }}>
        {(['AUTO', 'OVER 1', 'OVER 2', 'UNDER 8', 'UNDER 7'] as const).map((mode) => {
          const cand = mode === 'AUTO' ? null : analysis.candidates.find((c) => c.contract === mode);
          const isActive = focusMode === mode;
          return (
            <button
              key={mode}
              type="button"
              onClick={() => setFocusMode(mode)}
              style={{
                background: isActive
                  ? 'linear-gradient(135deg, #00ffcc 0%, #0284c7 100%)'
                  : cand?.isConfirmed
                    ? 'rgba(16, 185, 129, 0.16)'
                    : '#162033',
                color: isActive ? '#070b14' : cand?.isConfirmed ? '#34d399' : '#cbd5e1',
                border: isActive
                  ? '1px solid #00ffcc'
                  : cand?.isConfirmed
                    ? '1px solid #10b981'
                    : '1px solid #263550',
                borderRadius: 6,
                padding: '5px 10px',
                fontSize: 11,
                fontWeight: 800,
                cursor: 'pointer',
                display: 'flex',
                alignItems: 'center',
                gap: 5,
              }}
            >
              <span>{mode === 'AUTO' ? '🤖 AUTO BEST SAFE' : mode}</span>
              {cand && (
                <span style={{ fontSize: 10, opacity: 0.9 }}>
                  {cand.isConfirmed ? `✅ ${cand.calculatedProb}%` : `${cand.passedCount}/${cand.totalChecks}`}
                </span>
              )}
            </button>
          );
        })}
      </div>

      {/* 🚨 CONFIRM-FIRST EXECUTION VERDICT BANNER */}
      <div
        style={{
          background: selected.isConfirmed
            ? 'linear-gradient(135deg, rgba(16, 185, 129, 0.25) 0%, rgba(5, 150, 105, 0.15) 100%)'
            : 'linear-gradient(135deg, rgba(245, 158, 11, 0.16) 0%, rgba(180, 83, 9, 0.12) 100%)',
          border: `2px solid ${selected.isConfirmed ? '#10b981' : '#f59e0b'}`,
          borderRadius: 12,
          padding: '14px 16px',
          marginBottom: 14,
        }}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 12 }}>
          <div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <span
                style={{
                  background: selected.isConfirmed ? '#10b981' : '#f59e0b',
                  color: '#070b14',
                  fontSize: 11,
                  fontWeight: 900,
                  padding: '3px 9px',
                  borderRadius: 5,
                }}
              >
                {!hasEnoughData
                  ? `⏳ COLLECTING DATA (${total}/25 TICKS)`
                  : selected.isConfirmed
                    ? selected.isPullbackTrigger
                      ? '🔥 PULLBACK CONFIRMED • EXECUTE NOW!'
                      : '✅ ALL BARS CONFIRMED • EXECUTE NOW!'
                    : '🛑 WAIT — DO NOT TRADE YET'}
              </span>

              {selected.isConfirmed && (
                <span style={{ fontSize: 12, fontWeight: 900, color: '#fde047' }}>
                  ⏱️ TIMING WINDOW: NEXT 1–2 TICKS {countdownSec > 0 ? `(${countdownSec}s)` : ''}
                </span>
              )}
            </div>

            <div style={{ marginTop: 8, display: 'flex', alignItems: 'baseline', gap: 12, flexWrap: 'wrap' }}>
              <span
                style={{
                  fontSize: 28,
                  fontWeight: 900,
                  color: selected.isConfirmed ? '#34d399' : '#fcd34d',
                  letterSpacing: '0.5px',
                }}
              >
                {selected.isConfirmed ? `ENTER ${selected.contract}` : `WATCHING: ${selected.contract}`}
              </span>
              <span style={{ fontSize: 12, color: '#cbd5e1', fontWeight: 700 }}>
                ({selected.winDigitsLabel} • 1–2 Ticks Duration)
              </span>
            </div>

            <div
              style={{
                marginTop: 8,
                padding: '9px 12px',
                borderRadius: 8,
                background: selected.isConfirmed
                  ? 'rgba(16, 185, 129, 0.16)'
                  : selected.isClusterDanger
                    ? 'rgba(239, 68, 68, 0.16)'
                    : 'rgba(245, 158, 11, 0.14)',
                border: `1px solid ${
                  selected.isConfirmed
                    ? 'rgba(16, 185, 129, 0.55)'
                    : selected.isClusterDanger
                      ? 'rgba(239, 68, 68, 0.55)'
                      : 'rgba(245, 158, 11, 0.5)'
                }`,
              }}
            >
              <div
                style={{
                  fontSize: 11,
                  fontWeight: 900,
                  color: selected.isConfirmed ? '#34d399' : selected.isClusterDanger ? '#fca5a5' : '#fde047',
                }}
              >
                🎯 ENTRY POINT RULE: {selected.entryTriggerTitle}
              </div>
              <div style={{ fontSize: 11, color: '#e2e8f0', marginTop: 3, lineHeight: 1.4 }}>
                {selected.entryPointRule}
              </div>
            </div>
          </div>

          {/* RIGHT KPI SCORE */}
          <div style={{ textAlign: 'right', minWidth: 135 }}>
            <div style={{ fontSize: 10, color: '#94a3b8', fontWeight: 700 }}>CALCULATED WIN PROB</div>
            <div
              style={{
                fontSize: 28,
                fontWeight: 900,
                color: selected.calculatedProb >= 85 ? '#34d399' : '#fbbf24',
                lineHeight: 1.05,
              }}
            >
              {selected.calculatedProb}%
            </div>
            <div style={{ fontSize: 10, color: '#00ffcc', fontWeight: 700, marginTop: 2 }}>
              Markov: {selected.markovProb}% • Last10: {selected.recent10WinPct}%
            </div>
          </div>
        </div>

        {/* 4 CONFIRMATION CHECKLIST BOXES */}
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(175px, 1fr))', gap: 8, marginTop: 12 }}>
          {selected.checks.map((chk, i) => (
            <div
              key={i}
              style={{
                background: chk.passed ? 'rgba(16, 185, 129, 0.14)' : 'rgba(239, 68, 68, 0.14)',
                border: `1px solid ${chk.passed ? 'rgba(16, 185, 129, 0.5)' : 'rgba(239, 68, 68, 0.45)'}`,
                borderRadius: 8,
                padding: '7px 10px',
              }}
            >
              <div style={{ fontSize: 11, fontWeight: 800, color: chk.passed ? '#34d399' : '#fca5a5' }}>
                {chk.passed ? '✅' : '⏳'} {chk.label}
              </div>
              <div style={{ fontSize: 10, color: '#cbd5e1', marginTop: 2 }}>{chk.detail}</div>
            </div>
          ))}
        </div>
      </div>

      {/* 📊 VISUAL COLOR BAR HISTOGRAM (GREEN, PURPLE, AMBER, RED & NEUTRAL BARS) */}
      <div style={{ background: '#070b14', border: '1px solid #1e293b', borderRadius: 10, padding: '12px 14px', marginBottom: 12 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8, marginBottom: 10 }}>
          <span style={{ fontSize: 12, fontWeight: 800, color: '#e2e8f0' }}>
            📊 LIVE DIGIT COLOR BARS (0–9) — LAST {lookbackWindow} TICKS
          </span>
          <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', fontSize: 10, fontWeight: 700 }}>
            <span style={{ color: '#10b981' }}>■ Green = Most (D{analysis.greenDigit})</span>
            <span style={{ color: '#818cf8' }}>■ Purple = 2nd Most (D{analysis.purpleDigit})</span>
            <span style={{ color: '#f59e0b' }}>■ Amber = 2nd Least (D{analysis.amberDigit})</span>
            <span style={{ color: '#ef4444' }}>■ Red = Least (D{analysis.redDigit})</span>
          </div>
        </div>

        {/* VERTICAL BARS */}
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(10, 1fr)', gap: 6, alignItems: 'end', height: 115, paddingTop: 12 }}>
          {bars.map((bar) => {
            const heightPct = Math.max(14, Math.round((bar.pct / maxPct) * 100));
            const isLiveTick = analysis.activeNum === bar.digit;
            return (
              <div
                key={bar.digit}
                title={`Digit ${bar.digit}: ${bar.pct.toFixed(1)}% (${bar.count} times) — ${bar.roleLabel}`}
                style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', height: '100%', justifyContent: 'flex-end' }}
              >
                <span style={{ fontSize: 9, color: bar.role === 'NEUTRAL' ? '#94a3b8' : bar.color, fontWeight: 800, marginBottom: 3 }}>
                  {bar.pct.toFixed(0)}%
                </span>
                <div
                  style={{
                    width: '100%',
                    maxWidth: 32,
                    height: `${heightPct}%`,
                    background: bar.color,
                    borderRadius: '5px 5px 2px 2px',
                    border: isLiveTick ? '2px solid #ffd700' : '1px solid rgba(255,255,255,0.1)',
                    boxShadow: isLiveTick ? '0 0 12px rgba(255, 215, 0, 0.8)' : undefined,
                    transition: 'height 0.25s ease, background 0.25s ease',
                  }}
                />
                <span
                  style={{
                    marginTop: 5,
                    fontSize: 12,
                    fontWeight: 900,
                    color: isLiveTick ? '#070b14' : '#f1f5f9',
                    background: isLiveTick ? '#ffd700' : 'transparent',
                    borderRadius: 4,
                    padding: '0 5px',
                  }}
                >
                  {bar.digit}
                </span>
              </div>
            );
          })}
        </div>

        {/* GREEN BULL BAR vs RED BEAR BAR ALIGNMENT */}
        <div style={{ marginTop: 12, paddingTop: 10, borderTop: '1px solid #1e293b' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11, fontWeight: 800, marginBottom: 4 }}>
            <span style={{ color: '#10b981' }}>🟢 GREEN BAR POWER (BULL / OVER): {bullStrength}%</span>
            <span style={{ color: '#ef4444' }}>🔴 RED BAR POWER (BEAR / UNDER): {bearStrength}%</span>
          </div>
          <div style={{ height: 10, background: '#1e293b', borderRadius: 6, overflow: 'hidden', display: 'flex' }}>
            <div style={{ width: `${bullStrength}%`, background: '#10b981', transition: 'width 0.35s ease' }} />
            <div style={{ width: `${bearStrength}%`, background: '#ef4444', transition: 'width 0.35s ease' }} />
          </div>
        </div>
      </div>

      {/* LIVE SELF-VERIFIED ACCURACY FOOTER */}
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          flexWrap: 'wrap',
          gap: 8,
          background: 'rgba(0,0,0,0.3)',
          padding: '8px 12px',
          borderRadius: 8,
          fontSize: 11,
        }}
      >
        <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap', alignItems: 'center' }}>
          <span style={{ color: '#94a3b8', fontWeight: 700 }}>
            📊 Live Verified Track Record (Confirmed Signals Only):
          </span>
          <span style={{ color: '#34d399', fontWeight: 800 }}>Wins: {verifiedStats.wins}</span>
          <span style={{ color: '#f87171', fontWeight: 800 }}>Losses: {verifiedStats.losses}</span>
          <span style={{ color: '#ffd700', fontWeight: 900 }}>
            Accuracy: {liveWinRate}{liveWinRate !== '—' ? '%' : ''}
          </span>
          {verifiedStats.lastResult && (
            <span style={{ color: '#cbd5e1', fontSize: 10 }}>
              Last: <b>{verifiedStats.lastResult}</b> ({verifiedStats.lastDetail})
            </span>
          )}
        </div>
        {totalGraded > 0 && (
          <button
            type="button"
            onClick={() => setVerifiedStats({ wins: 0, losses: 0, lastResult: null, lastDetail: '' })}
            style={{
              background: '#1e293b',
              color: '#94a3b8',
              border: '1px solid #334155',
              borderRadius: 4,
              padding: '2px 8px',
              fontSize: 10,
              cursor: 'pointer',
            }}
          >
            Reset Log
          </button>
        )}
      </div>
    </div>
  );
};
