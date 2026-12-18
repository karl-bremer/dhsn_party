import type { ContentStore } from '../content/loader.ts';
import { join } from 'node:path';
import { applyChangeToFile, type ContentChange } from '../content/edit.ts';
import { commitFile, isRepo, push, sync, type SyncResult } from '../content/git.ts';
import { normalize } from '../content/normalize.ts';
import type { Config } from './config.ts';
import { now, type Db } from './db.ts';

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

export class AdminService {
  private readonly db: Db;
  private readonly config: Config;
  private readonly getStore: () => ContentStore;
  private readonly reload: () => void;
  private busy: Promise<unknown> = Promise.resolve();

  constructor(db: Db, config: Config, getStore: () => ContentStore, reload: () => void) {
    this.db = db;
    this.config = config;
    this.getStore = getStore;
    this.reload = reload;
  }

  list(status: string) {
    const store = this.getStore();
    const rows = (
      status === 'all'
        ? this.db.prepare('SELECT * FROM suggestions ORDER BY last_at DESC LIMIT 500').all()
        : this.db.prepare('SELECT * FROM suggestions WHERE status = ? ORDER BY count DESC, last_at DESC LIMIT 500').all(status)
    ) as unknown as SuggestionRow[];
    return rows.map((r) => {
      const q = store.questions.get(r.question_id);
      const events = this.db
        .prepare('SELECT host, player, raw, at FROM suggestion_events WHERE suggestion_id = ? ORDER BY at DESC LIMIT 10')
        .all(r.id) as { host: string; player: string; raw: string; at: number }[];
      // Ist der Vorschlag inzwischen schon in den Inhalten enthalten?
      const alreadyKnown = !!q?.answers.some((a) => [a.label, ...a.aliases].some((f) => normalize(f) === r.normalized));
      return {
        id: r.id,
        questionId: r.question_id,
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

  /** Entscheidung zu einem Vorschlag. Änderungen an Dateien laufen nacheinander. */
  decide(admin: string, id: number, body: Record<string, unknown>): Promise<{ status: number; body: unknown }> {
    const run = this.busy.then(() => this.decideNow(admin, id, body));
    this.busy = run.catch(() => {});
    return run;
  }

  private async decideNow(admin: string, id: number, body: Record<string, unknown>): Promise<{ status: number; body: unknown }> {
    const row = this.db.prepare('SELECT * FROM suggestions WHERE id = ?').get(id) as SuggestionRow | undefined;
    if (!row) return { status: 404, body: { error: 'Vorschlag nicht gefunden.' } };
    const action = body.action;
    const text = typeof body.text === 'string' && body.text.trim() ? body.text.trim().slice(0, 100) : row.raw;

    if (action === 'reject' || action === 'reopen') {
      const status = action === 'reject' ? 'rejected' : 'open';
      this.db.prepare('UPDATE suggestions SET status = ?, decided_by = ?, decided_at = ?, decision = ? WHERE id = ?').run(status, admin, now(), JSON.stringify({ action }), id);
      this.log(admin, action, { suggestion: id, question: row.question_id, raw: row.raw });
      return { status: 200, body: { ok: true } };
    }

    const store = this.getStore();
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

    const res = await applyChangeToFile(pack.file, change, { contentDir: this.config.contentDir, matchOpts: this.config.match });
    if (!res.ok) return { status: 409, body: { error: res.error } };

    const status = action === 'alias' ? 'alias' : 'new_answer';
    this.db.prepare('UPDATE suggestions SET status = ?, decided_by = ?, decided_at = ?, decision = ? WHERE id = ?').run(status, admin, now(), JSON.stringify(change), id);
    this.log(admin, status, { suggestion: id, file: pack.file, change });
    this.reload();
    const gitError = pack.pool === 'general' ? await this.commitGeneral(pack.file, `${change.kind === 'alias' ? 'Alias' : 'Neue Antwort'} "${text}" für ${q.id} (Admin ${admin})`, admin) : null;
    return { status: 200, body: { ok: true, gitError } };
  }

  // ---------------------------------------------------------------- Git (allgemeiner Pool)

  private lastGitError: { message: string; at: number } | null = null;

  get generalDir(): string {
    return join(this.config.contentDir, 'general');
  }

  /** Committet (und pusht) eine Änderung im allgemeinen Pool. Gibt eine Fehlermeldung zurück oder null. */
  private async commitGeneral(file: string, message: string, author: string): Promise<string | null> {
    if (!this.config.contentGitCommit) return null;
    if (!isRepo(this.generalDir)) return this.gitFailed(`${this.generalDir} ist kein Git-Repository, Änderung wurde nicht committet.`);
    const err = (await commitFile(this.generalDir, file, message, author)) ?? (this.config.contentGitPush ? await push(this.generalDir) : null);
    if (err) return this.gitFailed(`${err} Die Änderung ist gespeichert, "Inhalte aktualisieren" versucht den Push erneut.`);
    this.lastGitError = null;
    return null;
  }

  private gitFailed(message: string): string {
    console.error(message);
    this.lastGitError = { message, at: now() };
    return message;
  }

  gitStatus() {
    return {
      enabled: this.config.contentGitCommit,
      push: this.config.contentGitPush,
      repo: isRepo(this.generalDir),
      lastError: this.lastGitError,
    };
  }

  /** "Inhalte aktualisieren": Branch holen, ausstehende Commits pushen, Inhalte neu laden. */
  syncGeneral(admin: string): Promise<SyncResult & { issues: number }> {
    const run = this.busy.then(async () => {
      const r = await sync(this.generalDir, this.config.contentGitPush);
      if (r.ok) this.lastGitError = null;
      else this.gitFailed(r.error!);
      this.reload();
      this.log(admin, 'content_sync', { ok: r.ok, pulled: r.pulled.length, pushed: r.pushed, error: r.error });
      return { ...r, issues: this.getStore().issues.filter((i) => i.level === 'error').length };
    });
    this.busy = run.catch(() => {});
    return run;
  }

  private log(admin: string, action: string, details: unknown): void {
    this.db.prepare('INSERT INTO admin_log (admin, action, details, at) VALUES (?, ?, ?, ?)').run(admin, action, JSON.stringify(details), now());
  }
}
