import { existsSync, readFileSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { formatIssue, loadContent, loadFlat, parsePackSource, type ContentStore } from '../content/loader.ts';
import type { MatchOptions } from '../content/match.ts';
import { loadConfig } from '../server/config.ts';

/**
 * npm run validate [pfad ...]
 * - ohne Argument: Inhaltsverzeichnis des Servers (general/ und custom/<benutzer>/)
 * - Ordner mit general/ oder custom/: wie der Server
 * - anderer Ordner: alle YAML-Dateien darin als allgemeiner Pool (z. B. Branch "content")
 * - Datei: nur diese Datei
 */
function check(path: string, match: MatchOptions): ContentStore {
  if (!existsSync(path)) return { packs: new Map(), questions: new Map(), issues: [{ level: 'error', file: path, message: 'Pfad gibt es nicht.' }] };
  if (statSync(path).isFile()) {
    const { pack, issues } = parsePackSource(readFileSync(path, 'utf8'), path, relative(process.cwd(), path), match);
    const store: ContentStore = { packs: new Map(), questions: new Map(), issues };
    if (pack) store.packs.set(pack.id, pack);
    for (const q of pack?.questions ?? []) store.questions.set(q.id, q);
    return store;
  }
  return existsSync(join(path, 'general')) || existsSync(join(path, 'custom')) ? loadContent(path, match) : loadFlat(path, match);
}

const config = loadConfig();
const paths = process.argv.length > 2 ? process.argv.slice(2).map((p) => resolve(p)) : [config.contentDir];
let errors = 0;
let warnings = 0;
for (const path of paths) {
  const store = check(path, config.match);
  for (const issue of store.issues) console.log(formatIssue(issue));
  const e = store.issues.filter((i) => i.level === 'error').length;
  errors += e;
  warnings += store.issues.length - e;
  console.log('');
  for (const pack of store.packs.values()) {
    const set = pack.questions.filter((q) => q.type === 'set').length;
    const pool = pack.pool === 'custom' ? 'community' : 'allgemein';
    console.log(`OK  ${pack.id.padEnd(30)} ${pool.padEnd(10)} ${String(pack.questions.length).padStart(3)} Fragen (${set} set, ${pack.questions.length - set} ordered)  "${pack.title}"`);
  }
  console.log('');
  console.log(`${store.packs.size} Pakete, ${store.questions.size} Fragen, ${e} Fehler, ${store.issues.length - e} Warnungen (${path})`);
}
if (paths.length > 1) console.log(`\nGesamt: ${errors} Fehler, ${warnings} Warnungen`);
process.exit(errors ? 1 : 0);
