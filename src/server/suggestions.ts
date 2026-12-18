import type { ContentStore } from '../content/loader.ts';
import { applyChangeToFile, type ContentChange } from '../content/edit.ts';
import { normalize } from '../content/normalize.ts';
import type { Pack } from '../content/types.ts';
import type { Config } from './config.ts';
import { now, type Db, type Serial } from './db.ts';

interface SuggestionRow {
  id: number;
  question_id: string;
  pack: string;
  normalized: string;
  raw: string;
  step_answer_id: string | null;
  count: number;
  status: string;
  first_at: number;
  last_at: number;
  decided_by: string | null;
  decided_at: number | null;
}

/**
 * Wer welche Vorschläge sieht und entscheidet:
 * - Admins: allgemeiner Pool (Paket-ID ohne "/")
 * - Besitzer: eigene Community-Pakete ("<besitzer>/...")
 */
export type SuggestionScope = { kind: 'general' } | { kind: 'owner'; owner: string };

export function packInScope(packId: string, scope: SuggestionScope): boolean {
  return scope.kind === 'general' ? !packId.includes('/') : packId.startsWith(`${scope.owner}/`);
}

export interface Decided {
  actor: string;
  pack: Pack;
  file: string;
  change: ContentChange;
  /** Kurzbeschreibung, z. B. für Commit-Nachrichten. */
  summary: string;
}

export interface SuggestionDeps {
  db: Db;
  config: Config;
  getStore: () => ContentStore;
  reload: () => void;
  serial: Serial;
  /** Nach einer erfolgreichen Dateiänderung (Git-Commit bzw. Version sichern). Gibt eine Warnung zurück oder null. */
  afterChange: (d: Decided) => Promise<string | null>;
  /** Protokoll jeder Entscheidung. */
  log: (actor: string, action: string, details: unknown) => void;
}

export class SuggestionService {
  private readonly d: SuggestionDeps;

  constructor(deps: SuggestionDeps) {
    this.d = deps;
  }

  list(status: string, scope: SuggestionScope) {
    const store = this.d.getStore();
    const where = scope.kind === 'general' ? "instr(pack, '/') = 0" : 'substr(pack, 1, ?) = ?';
    const params: string[] = scope.kind === 'general' ? [] : [String(scope.owner.length + 1), `${scope.owner}/`];
    const rows = (
      status === 'all'
        ? this.d.db.prepare(`SELECT * FROM suggestions WHERE ${where} ORDER BY last_at DESC LIMIT 500`).all(...params)
        : this.d.db.prepare(`SELECT * FROM suggestions WHERE ${where} AND status = ? ORDER BY count DESC, last_at DESC LIMIT 500`).all(...params, status)
    ) as unknown as SuggestionRow[];
    return rows.map((r) => {
      const q = store.questions.get(r.question_id);
      const events = this.d.db
        .prepare('SELECT host, player, raw, at FROM suggestion_events WHERE suggestion_id = ? ORDER BY at DESC LIMIT 10')
        .all(r.id) as { host: string; player: string; raw: string; at: number }[];
      // Ist der Vorschlag inzwischen schon in den Inhalten enthalten?
      const alreadyKnown = !!q?.answers.some((a) => [a.label, ...a.aliases].some((f) => normalize(f) === r.normalized));
      return {
        id: r.id,
        questionId: r.question_id,
        pack: r.pack,
        packTitle: store.packs.get(r.pack)?.title ?? null,
        raw: r.raw,
        normalized: r.normalized,
        count: r.count,
        status: r.status,
        firstAt: r.first_at,
        lastAt: r.last_at,
        decidedBy: r.decided_by,
        decidedAt: r.decided_at,
        stepAnswerId: r.step_answer_id,
        alreadyKnown,
        events,
        question: q
          ? {
              id: q.id,
              pack: q.pack,
              type: q.type,
              prompt: q.prompt,
              answers: q.answers.map((a) => ({ id: a.id, label: a.label, aliases: a.aliases, optional: a.optional })),
            }
          : null,
      };
    });
  }

  openCount(scope: SuggestionScope): number {
    if (scope.kind === 'general') return (this.d.db.prepare("SELECT count(*) AS n FROM suggestions WHERE status = 'open' AND instr(pack, '/') = 0").get() as { n: number }).n;
    const prefix = `${scope.owner}/`;
    return (this.d.db.prepare("SELECT count(*) AS n FROM suggestions WHERE status = 'open' AND substr(pack, 1, ?) = ?").get(prefix.length, prefix) as { n: number }).n;
  }

  /** Entscheidung zu einem Vorschlag. Änderungen an Dateien laufen nacheinander. */
  decide(actor: string, id: number, body: Record<string, unknown>, scope: SuggestionScope): Promise<{ status: number; body: unknown }> {
    return this.d.serial.run(() => this.decideNow(actor, id, body, scope));
  }

  private async decideNow(actor: string, id: number, body: Record<string, unknown>, scope: SuggestionScope): Promise<{ status: number; body: unknown }> {
    const row = this.d.db.prepare('SELECT * FROM suggestions WHERE id = ?').get(id) as SuggestionRow | undefined;
    if (!row || !packInScope(row.pack, scope)) return { status: 404, body: { error: 'Vorschlag nicht gefunden.' } };
    const action = body.action;
    const text = typeof body.text === 'string' && body.text.trim() ? body.text.trim().slice(0, 100) : row.raw;

    if (action === 'reject' || action === 'reopen') {
      const status = action === 'reject' ? 'rejected' : 'open';
      this.d.db.prepare('UPDATE suggestions SET status = ?, decided_by = ?, decided_at = ?, decision = ? WHERE id = ?').run(status, actor, now(), JSON.stringify({ action }), id);
      this.d.log(actor, action, { suggestion: id, question: row.question_id, raw: row.raw });
      return { status: 200, body: { ok: true } };
    }

    const store = this.d.getStore();
    const q = store.questions.get(row.question_id);
    if (!q) return { status: 409, body: { error: `Frage "${row.question_id}" gibt es in den Inhalten nicht mehr.` } };
    const pack = store.packs.get(q.pack)!;

    let change: ContentChange;
    if (action === 'alias') {
      const answerId = typeof body.answerId === 'string' ? body.answerId : '';
      if (!q.answers.some((a) => a.id === answerId)) return { status: 400, body: { error: 'Bitte eine Antwort auswählen.' } };
      change = { kind: 'alias', questionId: q.localId, answerId, alias: text };
    } else if (action === 'new_answer') {
      if (q.type !== 'set') return { status: 400, body: { error: 'Neue Antworten gibt es nur bei "set"-Fragen. Bei "ordered" bitte als Alias eines Schritts übernehmen.' } };
      const difficulty = typeof body.difficulty === 'number' && Number.isInteger(body.difficulty) && body.difficulty >= 1 && body.difficulty <= 5 ? body.difficulty : 3;
      change = { kind: 'new_answer', questionId: q.localId, label: text, optional: body.optional !== false, difficulty };
    } else {
      return { status: 400, body: { error: 'Unbekannte Aktion.' } };
    }

    const res = await applyChangeToFile(pack.file, change, { contentDir: this.d.config.contentDir, matchOpts: this.d.config.match });
    if (!res.ok) return { status: 409, body: { error: res.error } };

    const status = action === 'alias' ? 'alias' : 'new_answer';
    this.d.db.prepare('UPDATE suggestions SET status = ?, decided_by = ?, decided_at = ?, decision = ? WHERE id = ?').run(status, actor, now(), JSON.stringify(change), id);
    this.d.log(actor, status, { suggestion: id, file: pack.file, change });
    this.d.reload();
    const summary = `${change.kind === 'alias' ? 'Alias' : 'Neue Antwort'} "${text}" für ${q.id}`;
    const warning = await this.d.afterChange({ actor, pack, file: pack.file, change, summary });
    return { status: 200, body: { ok: true, warning } };
  }
}
