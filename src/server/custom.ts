import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, relative } from 'node:path';
import { setTopicInSource } from '../content/edit.ts';
import { parsePackSource, type ContentStore, type Issue } from '../content/loader.ts';
import { parseTopicInput, topicError } from '../content/topics.ts';
import type { Pack } from '../content/types.ts';
import type { Config } from './config.ts';
import { now, tx, type Db, type Serial } from './db.ts';

export const UPLOAD_LIMITS = {
  maxBytes: 200 * 1024,
  maxPacksPerUser: 30,
  uploadsPerHour: 20,
};

interface PackRow {
  id: string;
  owner: string;
  pool: string;
  local_id: string;
  title: string;
  file: string;
  created_at: number;
  updated_at: number;
  deleted_at: number | null;
}

export type Result = { status: number; body: Record<string, unknown> };

export interface CustomDeps {
  db: Db;
  config: Config;
  getStore: () => ContentStore;
  reload: () => void;
  serial: Serial;
  limits?: typeof UPLOAD_LIMITS;
}

/** Community-Pool: Hochladen, Ersetzen, Löschen und Herunterladen von Paketen. */
export class CustomContent {
  private readonly d: CustomDeps;
  private readonly limits: typeof UPLOAD_LIMITS;

  constructor(deps: CustomDeps) {
    this.d = deps;
    this.limits = deps.limits ?? UPLOAD_LIMITS;
  }

  private get customDir(): string {
    return join(this.d.config.contentDir, 'custom');
  }

  private row(id: string): PackRow | undefined {
    return this.d.db.prepare('SELECT * FROM packs WHERE id = ? AND deleted_at IS NULL').get(id) as PackRow | undefined;
  }

  /** Trägt Community-Dateien nach, die (z. B. von Hand) ohne Datenbankeintrag im Ordner liegen. Aufruf nach jedem Laden. */
  syncRows(): void {
    const store = this.d.getStore();
    const t = now();
    for (const p of store.packs.values()) {
      if (p.pool !== 'custom') continue;
      const file = relative(this.d.config.contentDir, p.file);
      const r = this.d.db.prepare('SELECT * FROM packs WHERE id = ?').get(p.id) as PackRow | undefined;
      if (!r) {
        this.d.db
          .prepare('INSERT INTO packs (id, owner, pool, local_id, title, file, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
          .run(p.id, p.owner!, 'custom', p.localId, p.title, file, t, t);
      } else if (r.deleted_at !== null || r.title !== p.title || r.file !== file) {
        this.d.db.prepare('UPDATE packs SET deleted_at = NULL, title = ?, file = ? WHERE id = ?').run(p.title, file, p.id);
      }
    }
  }

  /** Eigene Pakete mit Stand aus dem Store (Fragenzahl) und Fehlern der Datei, falls sie gerade nicht ladbar ist. */
  mine(user: string) {
    const store = this.d.getStore();
    const rows = this.d.db.prepare('SELECT * FROM packs WHERE owner = ? AND deleted_at IS NULL ORDER BY updated_at DESC').all(user) as unknown as PackRow[];
    return rows.map((r) => {
      const p = store.packs.get(r.id);
      return {
        id: r.id,
        localId: r.local_id,
        title: p?.title ?? r.title,
        topic: p?.topic ?? [],
        questions: p?.questions.length ?? 0,
        set: p?.questions.filter((q) => q.type === 'set').length ?? 0,
        ordered: p?.questions.filter((q) => q.type === 'ordered').length ?? 0,
        createdAt: r.created_at,
        updatedAt: r.updated_at,
        loaded: !!p,
        issues: p ? [] : store.issues.filter((i) => i.file === r.file),
      };
    });
  }

  /**
   * Hochladen oder Ersetzen. Gibt bei vorhandenem Paket ohne replace=true den Status 409 mit exists=true zurück,
   * damit der Client nachfragen kann.
   */
  /** topic: optionale Eingabe wie "Semester 3 / ERP". Ist sie gesetzt, wird sie als "topic" in die Datei geschrieben. */
  upload(user: string, source: unknown, replace: boolean, topic?: unknown): Promise<Result> {
    return this.d.serial.run(() => this.uploadNow(user, source, replace, topic));
  }

  private uploadNow(user: string, input: unknown, replace: boolean, topicInput?: unknown): Result {
    if (typeof input !== 'string' || !input.trim()) return { status: 400, body: { error: 'Die Datei ist leer.' } };
    let source: string = input;
    if (typeof topicInput === 'string' && topicInput.trim()) {
      const path = parseTopicInput(topicInput);
      const e = topicError(path);
      if (e) return { status: 422, body: { error: `Thema: ${e}`, issues: [{ level: 'error', file: 'Thema', message: e }] } };
      const r = setTopicInSource(source, path);
      if ('error' in r) return { status: 422, body: { error: 'Die Datei enthält Fehler.', issues: [{ level: 'error', file: 'Datei', line: 1, message: r.error }] } };
      source = r.source;
    }
    if (Buffer.byteLength(source, 'utf8') > this.limits.maxBytes) {
      return { status: 413, body: { error: `Die Datei ist zu groß (höchstens ${Math.round(this.limits.maxBytes / 1024)} KB).` } };
    }
    const since = now() - 3600_000;
    const recent = (this.d.db.prepare("SELECT count(*) AS n FROM pack_versions WHERE by = ? AND at > ? AND action IN ('upload', 'replace')").get(user, since) as { n: number }).n;
    if (recent >= this.limits.uploadsPerHour) {
      return { status: 429, body: { error: `Höchstens ${this.limits.uploadsPerHour} Uploads pro Stunde. Bitte später noch einmal versuchen.` } };
    }

    const parsed = parsePackSource(source, 'upload.yaml', 'Datei', this.d.config.match);
    const errors = parsed.issues.filter((i) => i.level === 'error');
    if (errors.length || !parsed.pack) return { status: 422, body: { error: 'Die Datei enthält Fehler.', issues: parsed.issues } };
    const local = parsed.pack;
    const id = `${user}/${local.localId}`;
    const existing = this.row(id);
    const store = this.d.getStore();

    if (existing && !replace) {
      return { status: 409, body: { exists: true, id, title: existing.title, error: `Du hast schon ein Paket "${local.localId}" ("${existing.title}"). Ersetzen?` } };
    }
    if (!existing) {
      const count = (this.d.db.prepare('SELECT count(*) AS n FROM packs WHERE owner = ? AND deleted_at IS NULL').get(user) as { n: number }).n;
      if (count >= this.limits.maxPacksPerUser) {
        return { status: 429, body: { error: `Höchstens ${this.limits.maxPacksPerUser} eigene Pakete. Lösche zuerst ein altes Paket.` } };
      }
    }
    // Frage-IDs dürfen nicht schon in einem anderen eigenen Paket vorkommen.
    const clash: Issue[] = [];
    for (const q of local.questions) {
      const other = store.questions.get(`${user}/${q.localId}`);
      if (other && other.pack !== id) {
        clash.push({ level: 'error', file: 'Datei', message: `Frage-ID "${q.localId}" gibt es schon in deinem Paket "${store.packs.get(other.pack)?.title ?? other.pack}". Bitte eine andere id wählen.` });
      }
    }
    if (clash.length) return { status: 422, body: { error: 'Die Datei enthält Fehler.', issues: [...clash, ...parsed.issues] } };

    const rel = existing?.file ?? join('custom', user, `${local.localId}.yaml`);
    const file = join(this.d.config.contentDir, rel);
    mkdirSync(dirname(file), { recursive: true });
    const tmp = join(dirname(file), `.${basename(file)}.tmp`);
    writeFileSync(tmp, source, 'utf8');
    renameSync(tmp, file);

    const t = now();
    tx(this.d.db, () => {
      if (existing) {
        this.d.db.prepare('UPDATE packs SET title = ?, updated_at = ? WHERE id = ?').run(local.title, t, id);
      } else {
        // Eintrag kann als gelöscht existieren (gleiche ID erneut hochgeladen): wiederbeleben.
        this.d.db
          .prepare(
            `INSERT INTO packs (id, owner, pool, local_id, title, file, created_at, updated_at) VALUES (?, ?, 'custom', ?, ?, ?, ?, ?)
             ON CONFLICT(id) DO UPDATE SET title = excluded.title, file = excluded.file, created_at = excluded.created_at, updated_at = excluded.updated_at, deleted_at = NULL`,
          )
          .run(id, user, local.localId, local.title, rel, t, t);
      }
      this.saveVersion(id, existing ? 'replace' : 'upload', source, user);
    });
    this.d.reload();
    const loaded = this.d.getStore().packs.get(id);
    if (!loaded) {
      // Sollte nicht vorkommen (gleiche Prüfung wie beim Laden), aber lieber deutlich melden.
      return { status: 500, body: { error: 'Gespeichert, aber der Server konnte das Paket nicht laden.', issues: this.d.getStore().issues.filter((i) => i.file === rel) } };
    }
    return { status: 200, body: { ok: true, replaced: !!existing, pack: summary(loaded), issues: parsed.issues } };
  }

  delete(user: string, id: string): Promise<Result> {
    return this.d.serial.run(() => {
      const r = this.row(id);
      if (!r || r.owner !== user) return { status: 404, body: { error: 'Paket nicht gefunden.' } };
      const file = join(this.d.config.contentDir, r.file);
      const source = existsSync(file) ? readFileSync(file, 'utf8') : '';
      tx(this.d.db, () => {
        this.saveVersion(id, 'delete', source, user);
        this.d.db.prepare('UPDATE packs SET deleted_at = ? WHERE id = ?').run(now(), id);
      });
      if (existsSync(file)) unlinkSync(file);
      this.d.reload();
      return { status: 200, body: { ok: true } };
    });
  }

  /** Nach einer übernommenen Vorschlags-Änderung: neue Fassung sichern. */
  recordChange(pack: Pack, actor: string): void {
    if (pack.pool !== 'custom') return;
    this.d.db.prepare('UPDATE packs SET updated_at = ? WHERE id = ?').run(now(), pack.id);
    this.saveVersion(pack.id, 'suggestion', readFileSync(pack.file, 'utf8'), actor);
  }

  private saveVersion(id: string, action: string, source: string, by: string): void {
    this.d.db.prepare('INSERT INTO pack_versions (pack_id, action, source, by, at) VALUES (?, ?, ?, ?, ?)').run(id, action, source, by, now());
  }
}

/** Dateiinhalt eines spielbaren Pakets (beide Pools). */
export function packSource(store: ContentStore, id: string): { filename: string; source: string } | null {
  const p = store.packs.get(id);
  if (!p || !existsSync(p.file)) return null;
  return { filename: `${p.localId}.yaml`, source: readFileSync(p.file, 'utf8') };
}

export function summary(p: Pack) {
  return {
    id: p.id,
    localId: p.localId,
    pool: p.pool,
    owner: p.owner ?? null,
    title: p.title,
    topic: p.topic,
    questions: p.questions.length,
    set: p.questions.filter((q) => q.type === 'set').length,
    ordered: p.questions.filter((q) => q.type === 'ordered').length,
  };
}
