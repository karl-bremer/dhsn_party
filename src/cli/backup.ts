import { mkdirSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { loadConfig } from '../server/config.ts';
import { openDb } from '../server/db.ts';

// Konsistente Kopie der laufenden Datenbank (VACUUM INTO funktioniert auch während der Server läuft).
const config = loadConfig();
const dir = process.argv[2] ?? join(config.dataDir, 'backups');
const keep = Number(process.env.BACKUP_KEEP ?? 30);
mkdirSync(dir, { recursive: true });

const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
const target = join(dir, `lern-party-${stamp}.db`);
const db = openDb(config.dataDir);
db.prepare('VACUUM INTO ?').run(target);
db.close();
console.log(`Backup geschrieben: ${target}`);

const old = readdirSync(dir).filter((f) => /^lern-party-.*\.db$/.test(f)).sort();
for (const f of old.slice(0, Math.max(0, old.length - keep))) {
  rmSync(join(dir, f));
  console.log(`Altes Backup gelöscht: ${f}`);
}
