import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const SCHEMA = `
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS players (
  name          TEXT PRIMARY KEY,      -- kleingeschrieben, Identität
  display_name  TEXT NOT NULL,
  created_at    INTEGER NOT NULL,
  last_login_at INTEGER,
  disclaimer_at INTEGER,
  is_admin      INTEGER NOT NULL DEFAULT 0,
  password_hash TEXT                   -- nur für Admins
);

CREATE TABLE IF NOT EXISTS sessions (
  token       TEXT PRIMARY KEY,
  player      TEXT NOT NULL REFERENCES players(name) ON DELETE CASCADE,
  is_admin    INTEGER NOT NULL DEFAULT 0,
  created_at  INTEGER NOT NULL,
  last_seen   INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS games (
  id          TEXT PRIMARY KEY,
  room        TEXT NOT NULL,
  host        TEXT NOT NULL,
  settings    TEXT NOT NULL,          -- JSON
  players     TEXT NOT NULL,          -- JSON-Liste der Namen
  started_at  INTEGER NOT NULL,
  ended_at    INTEGER,
  winner      TEXT
);

CREATE TABLE IF NOT EXISTS questions_played (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  game_id       TEXT NOT NULL REFERENCES games(id),
  number        INTEGER NOT NULL,
  question_id   TEXT NOT NULL,
  pack          TEXT NOT NULL,
  question_hash TEXT NOT NULL,
  type          TEXT NOT NULL,
  start_player  TEXT NOT NULL,
  players_alive TEXT NOT NULL,        -- JSON
  started_at    INTEGER NOT NULL,
  ended_at      INTEGER,
  end_reason    TEXT,
  duration_ms   INTEGER,
  named         TEXT,                 -- JSON: Antwort-IDs in Reihenfolge
  missing       TEXT                  -- JSON: nicht genannte Antwort-IDs
);

CREATE TABLE IF NOT EXISTS inputs (
  id                  INTEGER PRIMARY KEY AUTOINCREMENT,
  game_id             TEXT NOT NULL,
  question_played_id  INTEGER NOT NULL,
  question_id         TEXT NOT NULL,
  player              TEXT NOT NULL,
  raw                 TEXT NOT NULL,
  normalized          TEXT NOT NULL,
  result              TEXT NOT NULL,  -- correct | duplicate | wrong | out_of_order | accepted_by_host
  answer_id           TEXT,
  position            INTEGER,
  ms_since_turn_start INTEGER NOT NULL,
  in_tail             INTEGER NOT NULL,
  at                  INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS inputs_player ON inputs(player);
CREATE INDEX IF NOT EXISTS inputs_question ON inputs(question_id);

CREATE TABLE IF NOT EXISTS explosions (
  id                  INTEGER PRIMARY KEY AUTOINCREMENT,
  game_id             TEXT NOT NULL,
  question_played_id  INTEGER NOT NULL,
  question_id         TEXT NOT NULL,
  player              TEXT NOT NULL,
  hearts_after        INTEGER NOT NULL,
  eliminated          INTEGER NOT NULL,
  in_tail             INTEGER NOT NULL,
  at                  INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS explosions_player ON explosions(player);

CREATE TABLE IF NOT EXISTS suggestions (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  question_id    TEXT NOT NULL,
  pack           TEXT NOT NULL,
  normalized     TEXT NOT NULL,
  raw            TEXT NOT NULL,        -- erste Schreibweise
  step_answer_id TEXT,                 -- bei ordered: der Schritt, als der es gezählt hat
  count          INTEGER NOT NULL DEFAULT 1,
  status         TEXT NOT NULL DEFAULT 'open', -- open | alias | new_answer | rejected
  first_at       INTEGER NOT NULL,
  last_at        INTEGER NOT NULL,
  decided_by     TEXT,
  decided_at     INTEGER,
  decision       TEXT,                 -- JSON
  UNIQUE (question_id, normalized)
);

CREATE TABLE IF NOT EXISTS suggestion_events (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  suggestion_id INTEGER NOT NULL REFERENCES suggestions(id),
  game_id       TEXT NOT NULL,
  host          TEXT NOT NULL,
  player        TEXT NOT NULL,
  raw           TEXT NOT NULL,
  at            INTEGER NOT NULL
);

-- Community-Pakete (Uploads). Der allgemeine Pool wird über Git verwaltet und steht hier nicht.
CREATE TABLE IF NOT EXISTS packs (
  id          TEXT PRIMARY KEY,        -- "<besitzer>/<pack>"
  owner       TEXT NOT NULL,
  pool        TEXT NOT NULL DEFAULT 'custom',
  local_id    TEXT NOT NULL,           -- ID wie in der Datei
  title       TEXT NOT NULL,
  file        TEXT NOT NULL,           -- relativ zu CONTENT_DIR
  created_at  INTEGER NOT NULL,
  updated_at  INTEGER NOT NULL,
  deleted_at  INTEGER
);
CREATE INDEX IF NOT EXISTS packs_owner ON packs(owner);

-- Jede Fassung eines Community-Pakets (Upload, Ersetzen, Vorschlag übernommen, Löschen)
CREATE TABLE IF NOT EXISTS pack_versions (
  id       INTEGER PRIMARY KEY AUTOINCREMENT,
  pack_id  TEXT NOT NULL,
  action   TEXT NOT NULL,              -- upload | replace | suggestion | delete
  source   TEXT NOT NULL,              -- vollständiger YAML-Text
  by       TEXT NOT NULL,
  at       INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS pack_versions_pack ON pack_versions(pack_id);
CREATE INDEX IF NOT EXISTS pack_versions_by ON pack_versions(by, at);

CREATE TABLE IF NOT EXISTS admin_log (
  id      INTEGER PRIMARY KEY AUTOINCREMENT,
  admin   TEXT NOT NULL,
  action  TEXT NOT NULL,
  details TEXT NOT NULL,              -- JSON
  at      INTEGER NOT NULL
);
`;

export type Db = DatabaseSync;

export function openDb(dataDir: string): Db {
  mkdirSync(dataDir, { recursive: true });
  const db = new DatabaseSync(join(dataDir, 'lern-party.db'));
  db.exec(SCHEMA);
  return db;
}

export function openMemoryDb(): Db {
  const db = new DatabaseSync(':memory:');
  db.exec(SCHEMA);
  return db;
}

export const now = () => Date.now();

/** Führt asynchrone Aufgaben strikt nacheinander aus (alle Schreibzugriffe auf Content-Dateien). */
export class Serial {
  private tail: Promise<unknown> = Promise.resolve();
  run<T>(fn: () => Promise<T> | T): Promise<T> {
    const r = this.tail.then(fn);
    this.tail = r.catch(() => {});
    return r;
  }
}

/** Führt fn in einer Transaktion aus. */
export function tx<T>(db: Db, fn: () => T): T {
  db.exec('BEGIN');
  try {
    const r = fn();
    db.exec('COMMIT');
    return r;
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}
