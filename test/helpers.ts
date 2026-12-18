import type { Clock } from '../src/game/game.ts';
import type { Answer, Question } from '../src/content/types.ts';
import { DEFAULT_SETTINGS, type GameSettings } from '../src/game/settings.ts';

/** Steuerbare Uhr für Tests: Zeit läuft nur über advance(). */
export class FakeClock implements Clock {
  t = 0;
  private seq = 0;
  private timers = new Map<number, { at: number; fn: () => void; seq: number }>();

  now(): number {
    return this.t;
  }
  setTimeout(fn: () => void, ms: number): unknown {
    const id = ++this.seq;
    this.timers.set(id, { at: this.t + ms, fn, seq: id });
    return id;
  }
  clearTimeout(h: unknown): void {
    this.timers.delete(h as number);
  }
  advance(ms: number): void {
    const end = this.t + ms;
    for (;;) {
      let next: [number, { at: number; fn: () => void; seq: number }] | undefined;
      for (const e of this.timers) {
        if (e[1].at <= end && (!next || e[1].at < next[1].at || (e[1].at === next[1].at && e[1].seq < next[1].seq))) next = e;
      }
      if (!next) break;
      this.timers.delete(next[0]);
      this.t = next[1].at;
      next[1].fn();
    }
    this.t = end;
  }
}

export function answer(label: string, extra: Partial<Answer> = {}): Answer {
  return { id: label.toLowerCase(), label, aliases: [], difficulty: 3, optional: false, ...extra };
}

export function setQuestion(id: string, labels: (string | Answer)[]): Question {
  return {
    id,
    localId: id,
    pack: 'test',
    type: 'set',
    prompt: `Frage ${id}`,
    answers: labels.map((l) => (typeof l === 'string' ? answer(l) : l)),
    tags: [],
    hash: id,
  };
}

export function orderedQuestion(id: string, labels: string[]): Question {
  return { ...setQuestion(id, labels), type: 'ordered' };
}

/** Feste Zündzeit (min = max), damit Tests deterministisch sind. */
export function settings(over: Partial<GameSettings> = {}): GameSettings {
  return { ...DEFAULT_SETTINGS, fuseMinMs: 20_000, fuseMaxMs: 20_000, minTurnMs: 8_000, revealMs: 5_000, startHearts: 3, ...over };
}
