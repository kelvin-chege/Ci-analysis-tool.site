export type ProColorMode =
  | 'auto'
  | 'emerald'
  | 'violet'
  | 'gold'
  | 'cyan'
  | 'crimson'
  | 'arctic';

export interface ProPalette {
  id: Exclude<ProColorMode, 'auto'>;
  name: string;
  badge: string;
  accent: string;
  accent2: string;
  accentRgb: string;
  bg: string;
  surface: string;
  card: string;
  border: string;
  text: string;
  muted: string;
  glow: string;
  btnText: string;
  isLight: boolean;
  gradientBar: string;
}

export const PRO_PALETTES: Record<Exclude<ProColorMode, 'auto'>, ProPalette> = {
  emerald: {
    id: 'emerald',
    name: 'Cyber Emerald Pro',
    badge: 'EMERALD',
    accent: '#00ffcc',
    accent2: '#10b981',
    accentRgb: '0, 255, 204',
    bg: '#0c0f18',
    surface: '#131928',
    card: '#1a2236',
    border: '#253552',
    text: '#f8fafc',
    muted: '#94a3b8',
    glow: 'rgba(0, 255, 204, 0.25)',
    btnText: '#050b12',
    isLight: false,
    gradientBar: 'linear-gradient(90deg, #00ffcc, #10b981, #06b6d4)',
  },
  violet: {
    id: 'violet',
    name: 'Royal Violet Pro',
    badge: 'VIOLET',
    accent: '#c084fc',
    accent2: '#ec4899',
    accentRgb: '192, 132, 252',
    bg: '#0b0718',
    surface: '#150e2b',
    card: '#20163f',
    border: '#3b2869',
    text: '#f8fafc',
    muted: '#b8a8d8',
    glow: 'rgba(192, 132, 252, 0.28)',
    btnText: '#090414',
    isLight: false,
    gradientBar: 'linear-gradient(90deg, #a855f7, #ec4899, #8b5cf6)',
  },
  gold: {
    id: 'gold',
    name: 'Institutional Gold Pro',
    badge: 'GOLD',
    accent: '#fbbf24',
    accent2: '#f97316',
    accentRgb: '251, 191, 36',
    bg: '#0e0b05',
    surface: '#19140b',
    card: '#241c10',
    border: '#443419',
    text: '#fefce8',
    muted: '#cbb88b',
    glow: 'rgba(251, 191, 36, 0.26)',
    btnText: '#140c02',
    isLight: false,
    gradientBar: 'linear-gradient(90deg, #f59e0b, #fbbf24, #f97316)',
  },
  cyan: {
    id: 'cyan',
    name: 'Quantum Sapphire Pro',
    badge: 'SAPPHIRE',
    accent: '#38bdf8',
    accent2: '#6366f1',
    accentRgb: '56, 189, 248',
    bg: '#07101d',
    surface: '#0f1b30',
    card: '#162744',
    border: '#243f6b',
    text: '#f0f9ff',
    muted: '#93b4d8',
    glow: 'rgba(56, 189, 248, 0.28)',
    btnText: '#040b14',
    isLight: false,
    gradientBar: 'linear-gradient(90deg, #38bdf8, #3b82f6, #6366f1)',
  },
  crimson: {
    id: 'crimson',
    name: 'Crimson Matrix Pro',
    badge: 'CRIMSON',
    accent: '#fb7185',
    accent2: '#f43f5e',
    accentRgb: '251, 113, 133',
    bg: '#12070b',
    surface: '#1e0e14',
    card: '#2c141d',
    border: '#502133',
    text: '#fff1f2',
    muted: '#d1a3b1',
    glow: 'rgba(251, 113, 133, 0.28)',
    btnText: '#1a040a',
    isLight: false,
    gradientBar: 'linear-gradient(90deg, #fb7185, #ef4444, #f97316)',
  },
  arctic: {
    id: 'arctic',
    name: 'Arctic Light Pro',
    badge: 'LIGHT',
    accent: '#0284c7',
    accent2: '#059669',
    accentRgb: '2, 132, 199',
    bg: '#f1f5f9',
    surface: '#ffffff',
    card: '#f8fafc',
    border: '#cbd5e1',
    text: '#0f172a',
    muted: '#475569',
    glow: 'rgba(2, 132, 199, 0.16)',
    btnText: '#ffffff',
    isLight: true,
    gradientBar: 'linear-gradient(90deg, #0284c7, #059669, #0ea5e9)',
  },
};

export const AUTO_CYCLE_SEQUENCE: Exclude<ProColorMode, 'auto' | 'arctic'>[] = [
  'emerald',
  'violet',
  'gold',
  'cyan',
  'crimson',
];

export function applyProPaletteToRoot(palette: ProPalette): void {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  root.style.setProperty('--pro-accent', palette.accent);
  root.style.setProperty('--pro-accent-2', palette.accent2);
  root.style.setProperty('--pro-accent-rgb', palette.accentRgb);
  root.style.setProperty('--pro-bg', palette.bg);
  root.style.setProperty('--pro-surface', palette.surface);
  root.style.setProperty('--pro-card', palette.card);
  root.style.setProperty('--pro-border', palette.border);
  root.style.setProperty('--pro-text', palette.text);
  root.style.setProperty('--pro-muted', palette.muted);
  root.style.setProperty('--pro-glow', palette.glow);
  root.style.setProperty('--pro-btn-text', palette.btnText);
  root.style.setProperty('--pro-gradient', palette.gradientBar);
}

export function formatRemainingDuration(remainingMs: number): string {
  const safe = Math.max(0, Math.floor(remainingMs / 1000));
  const hrs = Math.floor(safe / 3600);
  const mins = Math.floor((safe % 3600) / 60);
  const secs = safe % 60;
  return `${String(hrs).padStart(2, '0')}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}
