import { findMatches, type MatchOptions } from '../content/match.ts';
import type { Answer, Question, QuestionType } from '../content/types.ts';

export type InputResult = 'correct' | 'duplicate' | 'wrong' | 'out_of_order' | 'accepted_by_host';

export interface NamedAnswer {
  answerId: string;
  by: string;
  /** 0-basierte Position, an der die Antwort in dieser Frage genannt wurde. */
  position: number;
}

/** Laufender Zustand einer Frage. */
export interface QuestionState {
  named: Map<string, NamedAnswer>;
  /** Antwort-IDs in der Reihenfolge, in der sie genannt wurden. */
  order: string[];
  /** Vom Host angenommene, zusätzliche Antworten (nur für dieses Spiel). */
  extras: Answer[];
}

export interface Evaluation {
  result: Exclude<InputResult, 'accepted_by_host'>;
  answer?: Answer;
}

/**
 * Ein Fragetyp kapselt Prüfung, Fortschritt und Rundenende.
 * Neue Typen implementieren dieses Interface und werden in QUESTION_TYPE_HANDLERS eingetragen.
 */
export interface QuestionTypeHandler {
  evaluate(q: Question, s: QuestionState, input: string, opts: MatchOptions): Evaluation;
  isComplete(q: Question, s: QuestionState): boolean;
  /** Liefert die Antwort, als die eine vom Host angenommene Eingabe zählt. */
  acceptAs(q: Question, s: QuestionState, raw: string, normalized: string): Answer;
}

export function newQuestionState(): QuestionState {
  return { named: new Map(), order: [], extras: [] };
}

const setHandler: QuestionTypeHandler = {
  evaluate(q, s, input, opts) {
    const matches = findMatches(input, [...q.answers, ...s.extras], opts);
    if (!matches.length) return { result: 'wrong' };
    // Bei gleichem Abstand eine noch nicht genannte Antwort bevorzugen.
    const best = matches.reduce((a, b) => {
      if (b.distance < a.distance) return b;
      if (b.distance === a.distance && s.named.has(a.answer.id) && !s.named.has(b.answer.id)) return b;
      return a;
    });
    return { result: s.named.has(best.answer.id) ? 'duplicate' : 'correct', answer: best.answer };
  },
  isComplete(q, s) {
    return q.answers.every((a) => a.optional || s.named.has(a.id));
  },
  acceptAs(_q, s, raw, normalized) {
    const answer: Answer = { id: `host:${normalized}`, label: raw.trim(), aliases: [], difficulty: 3, optional: true };
    s.extras.push(answer);
    return answer;
  },
};

const orderedHandler: QuestionTypeHandler = {
  evaluate(q, s, input, opts) {
    const next = q.answers[s.order.length];
    if (next && findMatches(input, [next], opts).length) return { result: 'correct', answer: next };
    const matches = findMatches(input, q.answers, opts);
    if (!matches.length) return { result: 'wrong' };
    const best = matches[0].answer;
    return { result: s.named.has(best.id) ? 'duplicate' : 'out_of_order', answer: best };
  },
  isComplete(q, s) {
    return s.order.length >= q.answers.length;
  },
  acceptAs(q, s) {
    return q.answers[s.order.length];
  },
};

export const QUESTION_TYPE_HANDLERS: Record<QuestionType, QuestionTypeHandler> = {
  set: setHandler,
  ordered: orderedHandler,
};
