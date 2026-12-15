import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadConfig } from '../server/config.ts';
import { openDb } from '../server/db.ts';

// Exportiert alle Tabellen als CSV und JSON (ohne Passwort-Hashes und Sitzungen).
const config = loadConfig();
const dir = process.argv[2] ?? join(config.dataDir, 'export', new Date().toISOString().slice(0, 10));
mkdirSync(dir, { recursive: true });

const TABLES: Record<string, string> = {
  players: 'SELECT name, display_name, created_at, last_login_at, disclaimer_at, is_admin FROM players',
  games: 'SELECT * FROM games',
  questions_played: 'SELECT * FROM questions_played',
  inputs: 'SELECT * FROM inputs',
  explosions: 'SELECT * FROM explosions',
  suggestions: 'SELECT * FROM suggestions',
  suggestion_events: 'SELECT * FROM suggestion_events',
  admin_log: 'SELECT * FROM admin_log',
};

const csvCell = (v: unknown) => {
  if (v === null || v === undefined) return '';
  const s = String(v);
  return /[",;\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

const db = openDb(config.dataDir);
for (const [table, sql] of Object.entries(TABLES)) {
  const rows = db.prepare(sql).all() as Record<string, unknown>[];
  writeFileSync(join(dir, `${table}.json`), JSON.stringify(rows, null, 2));
  const cols = rows.length ? Object.keys(rows[0]) : [];
  const csv = [cols.join(','), ...rows.map((r) => cols.map((c) => csvCell(r[c])).join(','))].join('\n');
  writeFileSync(join(dir, `${table}.csv`), csv);
  console.log(`${table.padEnd(20)} ${rows.length} Zeilen`);
}
db.close();
console.log(`Export nach ${dir}`);
