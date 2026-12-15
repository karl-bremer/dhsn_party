import { QUESTION_TYPES, type QuestionType } from '../content/types.ts';

export interface GameSettings {
  /** Zündzeit des verdeckten Timers: zufällig zwischen min und max. */
  fuseMinMs: number;
  fuseMaxMs: number;
  /** Mindestzeit, die ein Spieler beim Übernehmen bekommt. */
  minTurnMs: number;
  startHearts: number;
  /** Platzer pro Frage, danach Nachlauf. 0 = unbegrenzt. */
  explosionsPerQuestion: number;
  /** Anzeigedauer der Auflösung. */
  revealMs: number;
  /** Ausgewählte Themenpakete. Leer = alle. */
  packs: string[];
  types: QuestionType[];
}

export const DEFAULT_SETTINGS: GameSettings = {
  fuseMinMs: 12_000,
  fuseMaxMs: 30_000,
  minTurnMs: 8_000,
  startHearts: 3,
  explosionsPerQuestion: 1,
  revealMs: 8_000,
  packs: [],
  types: [...QUESTION_TYPES],
};

const LIMITS = {
  fuseMinMs: [3_000, 120_000],
  fuseMaxMs: [3_000, 180_000],
  minTurnMs: [2_000, 60_000],
  startHearts: [1, 10],
  explosionsPerQuestion: [0, 20],
  revealMs: [2_000, 120_000],
} as const;

/** Übernimmt gültige Werte aus einer Eingabe und begrenzt sie auf sinnvolle Bereiche. */
export function sanitizeSettings(input: unknown, base: GameSettings, knownPacks: Set<string>): GameSettings {
  const out: GameSettings = { ...base, packs: [...base.packs], types: [...base.types] };
  if (!input || typeof input !== 'object') return out;
  const i = input as Record<string, unknown>;
  for (const key of Object.keys(LIMITS) as (keyof typeof LIMITS)[]) {
    const v = i[key];
    if (typeof v === 'number' && Number.isFinite(v)) {
      const [lo, hi] = LIMITS[key];
      out[key] = Math.round(Math.min(hi, Math.max(lo, v)));
    }
  }
  if (out.fuseMaxMs < out.fuseMinMs) out.fuseMaxMs = out.fuseMinMs;
  if (Array.isArray(i.packs)) out.packs = i.packs.filter((p): p is string => typeof p === 'string' && knownPacks.has(p));
  if (Array.isArray(i.types)) {
    const t = i.types.filter((x): x is QuestionType => QUESTION_TYPES.includes(x as QuestionType));
    if (t.length) out.types = t;
  }
  return out;
}
