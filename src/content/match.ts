import type { Answer } from './types.ts';
import { levenshtein, normalize } from './normalize.ts';

export interface MatchOptions {
  /** Bis zu dieser Länge (normalisiert) zählen nur exakte Treffer. */
  exactUpTo: number;
  /** Ab dieser Länge sind 2 Tippfehler erlaubt, darunter 1. */
  twoErrorsFrom: number;
}

export const DEFAULT_MATCH_OPTIONS: MatchOptions = { exactUpTo: 5, twoErrorsFrom: 12 };

export function allowedErrors(length: number, opts: MatchOptions): number {
  if (length <= opts.exactUpTo) return 0;
  if (length >= opts.twoErrorsFrom) return 2;
  return 1;
}

export interface MatchCandidate {
  answer: Answer;
  distance: number;
}

/** Alle normalisierten Formen einer Antwort (Label und Aliase). */
export function answerForms(answer: Answer): string[] {
  const forms = new Set<string>();
  for (const f of [answer.label, ...answer.aliases]) {
    const n = normalize(f);
    if (n) forms.add(n);
  }
  return [...forms];
}

/** Abstand der Eingabe zur Antwort, oder null, wenn sie nicht passt. */
export function matchDistance(input: string, answer: Answer, opts: MatchOptions): number | null {
  let best: number | null = null;
  for (const form of answerForms(answer)) {
    const allowed = allowedErrors(Math.min(form.length, input.length), opts);
    const d = levenshtein(input, form, allowed);
    if (d <= allowed && (best === null || d < best)) best = d;
  }
  return best;
}

/** Alle passenden Antworten, sortiert nach Abstand (beste zuerst). */
export function findMatches(input: string, answers: Answer[], opts: MatchOptions): MatchCandidate[] {
  const result: MatchCandidate[] = [];
  for (const answer of answers) {
    const d = matchDistance(input, answer, opts);
    if (d !== null) result.push({ answer, distance: d });
  }
  return result.sort((a, b) => a.distance - b.distance);
}
