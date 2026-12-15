import { randomUUID } from 'node:crypto';
import type { GameEvent } from '../game/game.ts';
import type { GameSettings } from '../game/settings.ts';
import { now, type Db } from './db.ts';

/** Schreibt alle Spielereignisse ins Ereignisprotokoll. */
export class GameRecorder {
  readonly gameId = randomUUID();
  private readonly db: Db;
  private questionPlayedId: number | null = null;
  private alive: string[];

  constructor(db: Db, room: string, host: string, settings: GameSettings, players: string[]) {
    this.db = db;
    this.alive = [...players];
    db.prepare('INSERT INTO games (id, room, host, settings, players, started_at) VALUES (?, ?, ?, ?, ?, ?)').run(
      this.gameId,
      room,
      host,
      JSON.stringify(settings),
      JSON.stringify(players),
      now(),
    );
  }

  record(e: GameEvent): void {
    try {
      this.write(e);
    } catch (err) {
      // Protokollfehler dürfen das Spiel nie abbrechen.
      console.error('Protokoll-Fehler:', err);
    }
  }

  private write(e: GameEvent): void {
    const db = this.db;
    switch (e.type) {
      case 'question_start': {
        const r = db
          .prepare(
            'INSERT INTO questions_played (game_id, number, question_id, pack, question_hash, type, start_player, players_alive, started_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
          )
          .run(this.gameId, e.number, e.question.id, e.question.pack, e.question.hash, e.question.type, e.startPlayer, JSON.stringify(this.alive), now());
        this.questionPlayedId = Number(r.lastInsertRowid);
        break;
      }
      case 'input':
        db.prepare(
          'INSERT INTO inputs (game_id, question_played_id, question_id, player, raw, normalized, result, answer_id, position, ms_since_turn_start, in_tail, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
        ).run(
          this.gameId,
          this.questionPlayedId ?? 0,
          e.question.id,
          e.player,
          e.raw,
          e.normalized,
          e.result,
          e.answerId ?? null,
          e.position ?? null,
          e.msSinceTurnStart,
          e.inTail ? 1 : 0,
          now(),
        );
        break;
      case 'explode':
        db.prepare(
          'INSERT INTO explosions (game_id, question_played_id, question_id, player, hearts_after, eliminated, in_tail, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
        ).run(this.gameId, this.questionPlayedId ?? 0, e.question.id, e.player, e.heartsAfter, e.eliminated ? 1 : 0, e.inTail ? 1 : 0, now());
        if (e.eliminated) this.alive = this.alive.filter((p) => p !== e.player);
        break;
      case 'question_end':
        if (this.questionPlayedId !== null) {
          db.prepare('UPDATE questions_played SET ended_at = ?, end_reason = ?, duration_ms = ?, named = ?, missing = ? WHERE id = ?').run(
            now(),
            e.reason,
            e.durationMs,
            JSON.stringify(e.named),
            JSON.stringify(e.missing),
            this.questionPlayedId,
          );
        }
        break;
      case 'game_end':
        db.prepare('UPDATE games SET ended_at = ?, winner = ? WHERE id = ?').run(now(), e.winner, this.gameId);
        break;
      default:
        break;
    }
  }

  /** Spieler hat das Spiel verlassen (für players_alive der nächsten Fragen). */
  playerLeft(name: string): void {
    this.alive = this.alive.filter((p) => p !== name);
  }

  /** Spiel wurde abgebrochen (Raum aufgelöst, Server-Neustart …). */
  abort(): void {
    try {
      this.db.prepare('UPDATE games SET ended_at = ? WHERE id = ? AND ended_at IS NULL').run(now(), this.gameId);
    } catch (err) {
      console.error('Protokoll-Fehler:', err);
    }
  }
}

/** Speichert eine Host-Annahme als Vorschlag für die Admins. */
export function recordSuggestion(
  db: Db,
  s: { questionId: string; pack: string; raw: string; normalized: string; stepAnswerId?: string; gameId: string; host: string; player: string },
): void {
  try {
    const t = now();
    db.prepare(
      `INSERT INTO suggestions (question_id, pack, normalized, raw, step_answer_id, first_at, last_at) VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (question_id, normalized) DO UPDATE SET count = count + 1, last_at = excluded.last_at`,
    ).run(s.questionId, s.pack, s.normalized, s.raw, s.stepAnswerId ?? null, t, t);
    const row = db.prepare('SELECT id FROM suggestions WHERE question_id = ? AND normalized = ?').get(s.questionId, s.normalized) as { id: number };
    db.prepare('INSERT INTO suggestion_events (suggestion_id, game_id, host, player, raw, at) VALUES (?, ?, ?, ?, ?, ?)').run(row.id, s.gameId, s.host, s.player, s.raw, t);
  } catch (err) {
    console.error('Vorschlag konnte nicht gespeichert werden:', err);
  }
}
