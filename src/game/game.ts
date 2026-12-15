import { normalize } from '../content/normalize.ts';
import type { MatchOptions } from '../content/match.ts';
import type { Answer, Question, QuestionType } from '../content/types.ts';
import { QUESTION_TYPE_HANDLERS, newQuestionState, type InputResult, type QuestionState } from './questionTypes.ts';
import type { GameSettings } from './settings.ts';

export interface Clock {
  now(): number;
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

export const realClock: Clock = {
  now: () => Date.now(),
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (h) => clearTimeout(h as NodeJS.Timeout),
};

export type Phase = 'question' | 'reveal' | 'paused' | 'ended';
export type QuestionEndReason = 'complete' | 'explosions' | 'game_end';

export interface GamePlayer {
  name: string;
  hearts: number;
  alive: boolean;
  /** Hat das Spiel verlassen (zählt wie ausgeschieden). */
  left: boolean;
}

export type GameEvent =
  | { type: 'question_start'; question: Question; number: number; startPlayer: string }
  | {
      type: 'input';
      question: Question;
      player: string;
      raw: string;
      normalized: string;
      result: InputResult;
      answerId?: string;
      /** Position der Antwort in der Frage (nur bei correct/accepted). */
      position?: number;
      msSinceTurnStart: number;
      inTail: boolean;
    }
  | { type: 'accepted'; question: Question; player: string; raw: string; normalized: string; answerId: string; stepAnswerId?: string }
  | { type: 'pass'; from: string; to: string }
  | { type: 'explode'; question: Question; player: string; heartsAfter: number; eliminated: boolean; inTail: boolean }
  | { type: 'tail_start'; pending: string[] }
  | { type: 'question_end'; question: Question; reason: QuestionEndReason; named: string[]; missing: string[]; durationMs: number }
  | { type: 'pause_changed'; requested: boolean }
  | { type: 'paused' }
  | { type: 'resumed' }
  | { type: 'game_end'; winner: string | null };

export interface GameOptions {
  players: string[];
  questions: Question[];
  settings: GameSettings;
  match: MatchOptions;
  clock?: Clock;
  rng?: () => number;
  onEvent?: (e: GameEvent) => void;
}

export interface RevealAnswer {
  label: string;
  aliases: string[];
  optional: boolean;
  /** Vom Host im Spiel angenommen. */
  extra: boolean;
  by?: string;
  position?: number;
}

export interface GameView {
  phase: Phase;
  number: number;
  players: { name: string; hearts: number; alive: boolean; left: boolean }[];
  holder: string | null;
  pauseRequested: boolean;
  explosions: number;
  explosionsLimit: number;
  /** Spieler, die im Nachlauf noch drankommen (null = kein Nachlauf). */
  tailPending: string[] | null;
  question: {
    id: string;
    pack: string;
    type: QuestionType;
    prompt: string;
    /** Bisher genannte Antworten, in Reihenfolge. */
    named: { label: string; by: string }[];
    requiredTotal: number;
    requiredNamed: number;
    total: number;
  } | null;
  /** Zuletzt abgelehnte Eingabe des aktuellen Halters ("Zählt doch" möglich). */
  rejected: { player: string; raw: string; result: InputResult } | null;
  reveal: {
    reason: QuestionEndReason;
    answers: RevealAnswer[];
    explanation?: string;
    source?: string;
  } | null;
  winner: string | null;
}

/**
 * Spiellogik einer Partie. Kennt kein Netzwerk und keine Datenbank:
 * Eingaben kommen über Methoden, alles Weitere geht als GameEvent hinaus.
 */
export class Game {
  readonly settings: GameSettings;
  readonly players: GamePlayer[];
  private readonly clock: Clock;
  private readonly rng: () => number;
  private readonly onEvent: (e: GameEvent) => void;
  private readonly match: MatchOptions;

  private readonly pool: Question[];
  private poolIndex = 0;

  phase: Phase = 'question';
  number = 0;
  private holder = 0;
  private lastHolder = -1;
  private question: Question | null = null;
  private qs: QuestionState = newQuestionState();
  private questionStartedAt = 0;
  private turnStartedAt = 0;
  private fuseAt = 0;
  private fuseTimer: unknown = null;
  private revealTimer: unknown = null;
  private explosions = 0;
  private tailPending: Set<string> | null = null;
  private rejected: { player: string; raw: string; normalized: string; result: InputResult } | null = null;
  private pauseRequested = false;
  private endReason: QuestionEndReason | null = null;
  winner: string | null = null;

  constructor(opts: GameOptions) {
    if (opts.players.length < 2) throw new Error('Mindestens 2 Spieler nötig.');
    if (!opts.questions.length) throw new Error('Keine Fragen ausgewählt.');
    this.settings = opts.settings;
    this.clock = opts.clock ?? realClock;
    this.rng = opts.rng ?? Math.random;
    this.onEvent = opts.onEvent ?? (() => {});
    this.match = opts.match;
    this.players = opts.players.map((name) => ({ name, hearts: opts.settings.startHearts, alive: true, left: false }));
    this.pool = [...opts.questions];
    this.shuffle(this.pool);
  }

  start(): void {
    this.startQuestion();
  }

  /** Stoppt alle Timer (z. B. wenn der Raum aufgelöst wird). */
  destroy(): void {
    this.clearTimers();
  }

  get holderName(): string | null {
    return this.phase === 'question' ? this.players[this.holder].name : null;
  }

  // ---------------------------------------------------------------- Aktionen

  /** Eingabe eines Spielers. Liefert null, wenn der Spieler gerade nicht dran ist. */
  submit(name: string, raw: string): InputResult | null {
    if (this.phase !== 'question' || !this.question) return null;
    const p = this.players[this.holder];
    if (p.name !== name) return null;
    const text = raw.trim().slice(0, 100);
    const normalized = normalize(text);
    if (!normalized) return null;

    const handler = QUESTION_TYPE_HANDLERS[this.question.type];
    const { result, answer } = handler.evaluate(this.question, this.qs, normalized, this.match);
    const position = result === 'correct' ? this.qs.order.length : undefined;
    this.emit({
      type: 'input',
      question: this.question,
      player: name,
      raw: text,
      normalized,
      result,
      answerId: answer?.id,
      position,
      msSinceTurnStart: this.clock.now() - this.turnStartedAt,
      inTail: this.tailPending !== null,
    });

    if (result === 'correct' && answer) {
      this.markNamed(answer, name);
      this.finishTurn();
    } else if (result === 'wrong' || result === 'out_of_order') {
      this.rejected = { player: name, raw: text, normalized, result };
    }
    return result;
  }

  /** Host nimmt die zuletzt abgelehnte Eingabe des aktuellen Halters an ("Zählt doch"). */
  acceptRejected(): boolean {
    if (this.phase !== 'question' || !this.question || !this.rejected) return false;
    const p = this.players[this.holder];
    if (this.rejected.player !== p.name) return false;
    const { raw, normalized } = this.rejected;
    const handler = QUESTION_TYPE_HANDLERS[this.question.type];
    const answer = handler.acceptAs(this.question, this.qs, raw, normalized);
    const position = this.qs.order.length;
    this.emit({
      type: 'accepted',
      question: this.question,
      player: p.name,
      raw,
      normalized,
      answerId: answer.id,
      stepAnswerId: this.question.type === 'ordered' ? answer.id : undefined,
    });
    this.emit({
      type: 'input',
      question: this.question,
      player: p.name,
      raw,
      normalized,
      result: 'accepted_by_host',
      answerId: answer.id,
      position,
      msSinceTurnStart: this.clock.now() - this.turnStartedAt,
      inTail: this.tailPending !== null,
    });
    this.markNamed(answer, p.name);
    this.finishTurn();
    return true;
  }

  /** Spieler verlässt das Spiel endgültig. */
  leave(name: string): void {
    const idx = this.players.findIndex((p) => p.name === name);
    if (idx < 0 || this.phase === 'ended') return;
    const p = this.players[idx];
    if (!p.alive) return;
    p.alive = false;
    p.left = true;
    this.tailPending?.delete(name);
    if (this.aliveCount() <= 1) return this.endGame();
    if (this.phase !== 'question') return;
    if (idx === this.holder) {
      this.lastHolder = idx;
      if (this.tailPending && this.tailPending.size === 0) return this.endQuestion('explosions');
      this.passTo(this.nextAlive(idx));
    } else if (this.tailPending && this.tailPending.size === 0) {
      this.endQuestion('explosions');
    }
  }

  /** Host: "Pause nach dieser Runde" an/aus. */
  setPauseRequested(on: boolean): void {
    if (this.phase === 'ended') return;
    this.pauseRequested = on;
    this.emit({ type: 'pause_changed', requested: on });
  }

  /** Host: nach einer Pause weiterspielen. */
  resume(): void {
    if (this.phase !== 'paused') return;
    this.emit({ type: 'resumed' });
    this.startQuestion();
  }

  // ---------------------------------------------------------------- Ablauf

  private startQuestion(): void {
    this.clearTimers();
    this.question = this.drawQuestion();
    this.qs = newQuestionState();
    this.explosions = 0;
    this.tailPending = null;
    this.rejected = null;
    this.endReason = null;
    this.number++;
    this.phase = 'question';
    this.holder = this.lastHolder < 0 ? this.firstAlive() : this.nextAlive(this.lastHolder);
    this.questionStartedAt = this.clock.now();
    this.turnStartedAt = this.questionStartedAt;
    this.setFuse(this.randomFuse());
    this.emit({ type: 'question_start', question: this.question, number: this.number, startPlayer: this.players[this.holder].name });
  }

  private markNamed(answer: Answer, by: string): void {
    this.qs.named.set(answer.id, { answerId: answer.id, by, position: this.qs.order.length });
    this.qs.order.push(answer.id);
  }

  /** Der Halter hat seinen Zug erfolgreich beendet. */
  private finishTurn(): void {
    const q = this.question!;
    this.lastHolder = this.holder;
    if (QUESTION_TYPE_HANDLERS[q.type].isComplete(q, this.qs)) return this.endQuestion('complete');
    if (this.tailPending) {
      this.tailPending.delete(this.players[this.holder].name);
      if (this.tailPending.size === 0) return this.endQuestion('explosions');
    }
    this.passTo(this.nextAlive(this.holder));
  }

  /** Weitergeben mit Restzeit (mindestens minTurnMs). */
  private passTo(next: number): void {
    const from = this.players[this.holder].name;
    const remaining = this.fuseAt - this.clock.now();
    this.holder = next;
    this.turnStartedAt = this.clock.now();
    this.rejected = null;
    this.setFuse(Math.max(remaining, this.settings.minTurnMs));
    this.emit({ type: 'pass', from, to: this.players[next].name });
  }

  private explode(): void {
    if (this.phase !== 'question') return;
    this.fuseTimer = null;
    const q = this.question!;
    const p = this.players[this.holder];
    const inTail = this.tailPending !== null;
    p.hearts = Math.max(0, p.hearts - 1);
    if (p.hearts === 0) p.alive = false;
    this.explosions++;
    this.lastHolder = this.holder;
    this.emit({ type: 'explode', question: q, player: p.name, heartsAfter: p.hearts, eliminated: !p.alive, inTail });

    if (this.aliveCount() <= 1) return this.endGame();

    if (this.tailPending) {
      this.tailPending.delete(p.name);
    } else if (this.settings.explosionsPerQuestion > 0 && this.explosions >= this.settings.explosionsPerQuestion) {
      this.tailPending = new Set(this.players.filter((x) => x.alive && x.name !== p.name).map((x) => x.name));
      this.emit({ type: 'tail_start', pending: [...this.tailPending] });
    }
    if (this.tailPending && this.tailPending.size === 0) return this.endQuestion('explosions');

    const from = p.name;
    this.holder = this.nextAlive(this.holder);
    this.turnStartedAt = this.clock.now();
    this.rejected = null;
    this.setFuse(this.randomFuse());
    this.emit({ type: 'pass', from, to: this.players[this.holder].name });
  }

  private endQuestion(reason: QuestionEndReason): void {
    this.clearTimers();
    this.phase = 'reveal';
    this.endReason = reason;
    this.rejected = null;
    this.emitQuestionEnd(reason);
    this.revealTimer = this.clock.setTimeout(() => this.afterReveal(), this.settings.revealMs);
  }

  private afterReveal(): void {
    this.revealTimer = null;
    if (this.phase !== 'reveal') return;
    if (this.pauseRequested) {
      this.pauseRequested = false;
      this.phase = 'paused';
      this.emit({ type: 'paused' });
      return;
    }
    this.startQuestion();
  }

  private endGame(): void {
    const wasQuestion = this.phase === 'question';
    this.clearTimers();
    if (wasQuestion && this.question) {
      this.endReason = 'game_end';
      this.emitQuestionEnd('game_end');
    }
    this.phase = 'ended';
    this.rejected = null;
    const alive = this.players.filter((p) => p.alive);
    this.winner = alive.length === 1 ? alive[0].name : null;
    this.emit({ type: 'game_end', winner: this.winner });
  }

  private emitQuestionEnd(reason: QuestionEndReason): void {
    const q = this.question!;
    this.emit({
      type: 'question_end',
      question: q,
      reason,
      named: [...this.qs.order],
      missing: q.answers.filter((a) => !this.qs.named.has(a.id)).map((a) => a.id),
      durationMs: this.clock.now() - this.questionStartedAt,
    });
  }

  // ---------------------------------------------------------------- Hilfen

  private setFuse(ms: number): void {
    if (this.fuseTimer !== null) this.clock.clearTimeout(this.fuseTimer);
    this.fuseAt = this.clock.now() + ms;
    this.fuseTimer = this.clock.setTimeout(() => this.explode(), ms);
  }

  private clearTimers(): void {
    if (this.fuseTimer !== null) this.clock.clearTimeout(this.fuseTimer);
    if (this.revealTimer !== null) this.clock.clearTimeout(this.revealTimer);
    this.fuseTimer = null;
    this.revealTimer = null;
  }

  private randomFuse(): number {
    const { fuseMinMs: lo, fuseMaxMs: hi } = this.settings;
    return Math.round(lo + this.rng() * Math.max(0, hi - lo));
  }

  private drawQuestion(): Question {
    if (this.poolIndex >= this.pool.length) {
      const last = this.pool[this.pool.length - 1];
      this.shuffle(this.pool);
      // Nach dem Neumischen nicht direkt dieselbe Frage wiederholen.
      if (this.pool.length > 1 && this.pool[0] === last) [this.pool[0], this.pool[1]] = [this.pool[1], this.pool[0]];
      this.poolIndex = 0;
    }
    return this.pool[this.poolIndex++];
  }

  private shuffle<T>(arr: T[]): void {
    for (let i = arr.length - 1; i > 0; i--) {
      const j = Math.floor(this.rng() * (i + 1));
      [arr[i], arr[j]] = [arr[j], arr[i]];
    }
  }

  private aliveCount(): number {
    return this.players.filter((p) => p.alive).length;
  }

  private firstAlive(): number {
    return this.players.findIndex((p) => p.alive);
  }

  private nextAlive(from: number): number {
    const n = this.players.length;
    for (let i = 1; i <= n; i++) {
      const idx = (from + i) % n;
      if (this.players[idx].alive) return idx;
    }
    return from;
  }

  private emit(e: GameEvent): void {
    this.onEvent(e);
  }

  // ---------------------------------------------------------------- Ansicht

  /** Öffentlicher Zustand für alle Clients. Enthält nie die Zündzeit und vor der Auflösung keine offenen Antworten. */
  view(): GameView {
    const q = this.question;
    const showReveal = q && (this.phase === 'reveal' || this.phase === 'paused' || (this.phase === 'ended' && this.endReason));
    const allAnswers = q ? [...q.answers, ...this.qs.extras] : [];
    const byId = new Map(allAnswers.map((a) => [a.id, a]));
    return {
      phase: this.phase,
      number: this.number,
      players: this.players.map((p) => ({ name: p.name, hearts: p.hearts, alive: p.alive, left: p.left })),
      holder: this.holderName,
      pauseRequested: this.pauseRequested,
      explosions: this.explosions,
      explosionsLimit: this.settings.explosionsPerQuestion,
      tailPending: this.tailPending ? [...this.tailPending] : null,
      question: q
        ? {
            id: q.id,
            pack: q.pack,
            type: q.type,
            prompt: q.prompt,
            named: this.qs.order.map((id) => ({ label: byId.get(id)!.label, by: this.qs.named.get(id)!.by })),
            requiredTotal: q.answers.filter((a) => !a.optional).length,
            requiredNamed: q.answers.filter((a) => !a.optional && this.qs.named.has(a.id)).length,
            total: q.answers.length,
          }
        : null,
      rejected: this.rejected ? { player: this.rejected.player, raw: this.rejected.raw, result: this.rejected.result } : null,
      reveal: showReveal
        ? {
            reason: this.endReason!,
            answers: allAnswers.map((a) => {
              const n = this.qs.named.get(a.id);
              return { label: a.label, aliases: a.aliases, optional: a.optional, extra: a.id.startsWith('host:'), by: n?.by, position: n?.position };
            }),
            explanation: q.explanation,
            source: q.source,
          }
        : null,
      winner: this.winner,
    };
  }
}
