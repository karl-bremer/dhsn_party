import { join } from 'node:path';
import type { ContentStore } from '../content/loader.ts';
import { commitFile, isRepo, push, sync, type SyncResult } from '../content/git.ts';
import type { Config } from './config.ts';
import { now, type Db, type Serial } from './db.ts';

/** Admin-Funktionen für den allgemeinen Pool: Git (Commit, Push, Aktualisieren) und Protokoll. */
export class AdminService {
  private readonly db: Db;
  private readonly config: Config;
  private readonly getStore: () => ContentStore;
  private readonly reload: () => void;
  private readonly serial: Serial;
  private lastGitError: { message: string; at: number } | null = null;

  constructor(db: Db, config: Config, getStore: () => ContentStore, reload: () => void, serial: Serial) {
    this.db = db;
    this.config = config;
    this.getStore = getStore;
    this.reload = reload;
    this.serial = serial;
  }

  get generalDir(): string {
    return join(this.config.contentDir, 'general');
  }

  /** Committet (und pusht) eine Änderung im allgemeinen Pool. Gibt eine Fehlermeldung zurück oder null. */
  async commitGeneral(file: string, message: string, author: string): Promise<string | null> {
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
  syncGeneral(admin: string): Promise<SyncResult & { errors: number }> {
    return this.serial.run(async () => {
      const r = isRepo(this.generalDir)
        ? await sync(this.generalDir, this.config.contentGitPush)
        : { ok: true, pulled: [], pushed: 0, error: undefined }; // ohne Git: nur neu laden
      if (r.ok) this.lastGitError = null;
      else this.gitFailed(r.error!);
      this.reload();
      this.log(admin, 'content_sync', { ok: r.ok, pulled: r.pulled.length, pushed: r.pushed, error: r.error });
      return { ...r, errors: this.getStore().issues.filter((i) => i.level === 'error').length };
    });
  }

  log(actor: string, action: string, details: unknown): void {
    this.db.prepare('INSERT INTO admin_log (admin, action, details, at) VALUES (?, ?, ?, ?)').run(actor, action, JSON.stringify(details), now());
  }
}
