import { create } from 'zustand';

export type MarqueeNoticeTone =
  | 'info'
  | 'update'
  | 'alert'
  | 'tip'
  | 'warning'
  | 'event'
  | 'custom';

export type MarqueeNoticeColor =
  | 'zinc'
  | 'emerald'
  | 'rose'
  | 'sky'
  | 'amber'
  | 'violet'
  | 'indigo';

export type MarqueeNoticeDirection = 'ltr' | 'rtl';

export interface MarqueeNotice {
  id: string;
  text: string;
  tone: MarqueeNoticeTone;
  modeLabel?: string;
  modeColor?: MarqueeNoticeColor;
  direction: MarqueeNoticeDirection;
  speed?: number;
  showCountdown?: boolean;
  active: boolean;
  createdAt: number;
  updatedAt?: number;
  expiresAt: number | null;
}

export const DEFAULT_MARQUEE_SPEED = 1;

export function sanitizeNoticeSpeed(raw: unknown): number {
  const num = typeof raw === 'number' ? raw : typeof raw === 'string' ? Number(raw) : NaN;
  if (!Number.isFinite(num) || num <= 0) return DEFAULT_MARQUEE_SPEED;
  return Math.min(2, Math.max(0.5, Math.round(num * 100) / 100));
}

export function computeMarqueeDurationSec(text: string, speed?: number): number {
  const safeSpeed = sanitizeNoticeSpeed(speed);
  const baseDuration = Math.min(34, Math.max(16, 14 + text.length * 0.14));
  return Math.round(Math.min(48, Math.max(4.0, baseDuration / (safeSpeed * 1.53))) * 10) / 10;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function stripDuplicateNoticePrefix(
  rawText: string,
  modeLabel?: string,
  tone?: MarqueeNoticeTone
): string {
  let clean = rawText.trim();
  const candidates = new Set<string>([
    'NOTICE',
    'NORMAL',
    'UPDATE',
    'ALERT',
    'TIP',
    'WARNING',
    'INFO',
    'CUSTOM',
  ]);
  if (modeLabel && modeLabel.trim()) {
    candidates.add(modeLabel.trim().toUpperCase());
  }
  if (tone && tone.trim()) {
    candidates.add(tone.trim().toUpperCase());
  }

  const pattern = new RegExp(
    `^(?:${Array.from(candidates).map(escapeRegExp).join('|')})\\s*(?::|—|–|-\\s+)\\s*`,
    'i'
  );

  for (let i = 0; i < 4; i++) {
    const next = clean.replace(pattern, '').trimStart();
    if (!next || next === clean) break;
    clean = next;
  }

  return clean;
}

const VALID_TONES = new Set<string>(['info', 'update', 'alert', 'tip', 'warning', 'event', 'custom']);
const VALID_COLORS = new Set<string>(['zinc', 'emerald', 'rose', 'sky', 'amber', 'violet', 'indigo']);

const DEFAULT_COLOR_BY_TONE: Record<MarqueeNoticeTone, MarqueeNoticeColor> = {
  info: 'zinc',
  update: 'emerald',
  alert: 'rose',
  tip: 'violet',
  warning: 'amber',
  event: 'sky',
  custom: 'indigo',
};

const DEFAULT_LABEL_BY_TONE: Record<MarqueeNoticeTone, string> = {
  info: 'NOTICE',
  update: 'UPDATE',
  alert: 'ALERT',
  tip: 'TIP',
  warning: 'WARNING',
  event: 'INFO',
  custom: 'CUSTOM',
};

export function resolveDesktopNoticeAppearance(notice: MarqueeNotice): {
  label: string;
  badgeClass: string;
  glassClass: string;
} {
  const color: MarqueeNoticeColor =
    notice.modeColor && VALID_COLORS.has(notice.modeColor)
      ? notice.modeColor
      : DEFAULT_COLOR_BY_TONE[notice.tone] || 'zinc';

  const label =
    (notice.modeLabel && notice.modeLabel.trim().toUpperCase()) ||
    DEFAULT_LABEL_BY_TONE[notice.tone] ||
    'NOTICE';

  const glassBase =
    'bg-transparent border-transparent shadow-none text-zinc-800 dark:text-zinc-200';

  const colorMap: Record<MarqueeNoticeColor, { badge: string; glass: string }> = {
    zinc: {
      badge: 'bg-zinc-900/[0.07] text-zinc-800 border-zinc-900/10 dark:bg-white/10 dark:text-zinc-200 dark:border-white/15',
      glass: glassBase,
    },
    emerald: {
      badge: 'bg-emerald-500/10 text-emerald-700 border-emerald-500/20 dark:bg-emerald-400/15 dark:text-emerald-300 dark:border-emerald-400/25',
      glass: glassBase,
    },
    rose: {
      badge: 'bg-rose-500/10 text-rose-700 border-rose-500/20 dark:bg-rose-400/15 dark:text-rose-300 dark:border-rose-400/25',
      glass: glassBase,
    },
    amber: {
      badge: 'bg-amber-500/10 text-amber-700 border-amber-500/20 dark:bg-amber-400/15 dark:text-amber-300 dark:border-amber-400/25',
      glass: glassBase,
    },
    sky: {
      badge: 'bg-sky-500/10 text-sky-700 border-sky-500/20 dark:bg-sky-400/15 dark:text-sky-300 dark:border-sky-400/25',
      glass: glassBase,
    },
    violet: {
      badge: 'bg-violet-500/10 text-violet-700 border-violet-500/20 dark:bg-violet-400/15 dark:text-violet-300 dark:border-violet-400/25',
      glass: glassBase,
    },
    indigo: {
      badge: 'bg-indigo-500/10 text-indigo-700 border-indigo-500/20 dark:bg-indigo-400/15 dark:text-indigo-300 dark:border-indigo-400/25',
      glass: glassBase,
    },
  };

  return {
    label,
    badgeClass: colorMap[color].badge,
    glassClass: colorMap[color].glass,
  };
}

let pulseTimer: ReturnType<typeof setTimeout> | null = null;

function sanitizeActiveNotices(list: unknown): MarqueeNotice[] {
  if (!Array.isArray(list)) return [];
  const now = Date.now();
  return list
    .filter((item): item is MarqueeNotice => {
      if (!item || typeof item !== 'object') return false;
      const candidate = item as MarqueeNotice;
      if (typeof candidate.text !== 'string' || !candidate.text.trim()) return false;
      if (candidate.active === false) return false;
      if (typeof candidate.expiresAt === 'number' && candidate.expiresAt <= now) return false;
      return true;
    })
    .map((item) => {
      const tone: MarqueeNoticeTone =
        typeof item.tone === 'string' && VALID_TONES.has(item.tone)
          ? (item.tone as MarqueeNoticeTone)
          : 'info';
      const modeLabel =
        typeof item.modeLabel === 'string' && item.modeLabel.trim()
          ? item.modeLabel.trim().toUpperCase().slice(0, 14)
          : DEFAULT_LABEL_BY_TONE[tone];
      const modeColor: MarqueeNoticeColor =
        typeof item.modeColor === 'string' && VALID_COLORS.has(item.modeColor)
          ? (item.modeColor as MarqueeNoticeColor)
          : DEFAULT_COLOR_BY_TONE[tone];
      const cleanText = stripDuplicateNoticePrefix(item.text, modeLabel, tone);
      const direction: MarqueeNoticeDirection = item.direction === 'rtl' ? 'rtl' : 'ltr';
      return {
        ...item,
        text: cleanText || item.text.trim(),
        tone,
        modeLabel,
        modeColor,
        direction,
        speed: sanitizeNoticeSpeed(item.speed),
        showCountdown: item.showCountdown === true,
        active: true,
        createdAt: Number(item.createdAt || now),
        updatedAt: Number(item.updatedAt || item.createdAt || now),
        expiresAt: typeof item.expiresAt === 'number' ? item.expiresAt : null,
      };
    })
    .sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0) || String(a.id).localeCompare(String(b.id)));
}

interface MarqueeNoticeState {
  notices: MarqueeNotice[];
  noticePulse: boolean;
  setNotices: (list: unknown, isLivePush?: boolean) => void;
  pruneExpired: () => void;
}

export const useMarqueeNoticeStore = create<MarqueeNoticeState>((set, get) => ({
  notices: [],
  noticePulse: false,

  setNotices: (list: unknown, isLivePush = false) => {
    const clean = sanitizeActiveNotices(list);
    const prevSig = get()
      .notices.map((n) => `${n.id}:${n.updatedAt || n.createdAt}:${n.text}:${n.expiresAt ?? ''}`)
      .join('|');
    const nextSig = clean
      .map((n) => `${n.id}:${n.updatedAt || n.createdAt}:${n.text}:${n.expiresAt ?? ''}`)
      .join('|');
    const hasChanges = clean.length > 0 && nextSig !== prevSig;

    set({ notices: clean });

    if (clean.length === 0) {
      if (pulseTimer) {
        clearTimeout(pulseTimer);
        pulseTimer = null;
      }
      if (get().noticePulse) {
        set({ noticePulse: false });
      }
      return;
    }

    if (isLivePush && hasChanges) {
      if (pulseTimer) clearTimeout(pulseTimer);
      set({ noticePulse: true });
      pulseTimer = setTimeout(() => {
        set({ noticePulse: false });
        pulseTimer = null;
      }, 2600);
    }
  },

  pruneExpired: () => {
    const clean = sanitizeActiveNotices(get().notices);
    if (clean.length !== get().notices.length) {
      set({ notices: clean });
    }
  },
}));
