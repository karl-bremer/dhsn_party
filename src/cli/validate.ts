import { resolve } from 'node:path';
import { formatIssue, loadContent } from '../content/loader.ts';
import { loadConfig } from '../server/config.ts';

const config = loadConfig();
const dir = resolve(process.argv[2] ?? config.contentDir);
const store = loadContent(dir, config.match);

for (const issue of store.issues) console.log(formatIssue(issue));

const errors = store.issues.filter((i) => i.level === 'error').length;
const warnings = store.issues.length - errors;
console.log('');
for (const pack of store.packs.values()) {
  const set = pack.questions.filter((q) => q.type === 'set').length;
  console.log(`OK  ${pack.id.padEnd(30)} ${String(pack.questions.length).padStart(3)} Fragen (${set} set, ${pack.questions.length - set} ordered)  "${pack.title}"`);
}
console.log('');
console.log(`${store.packs.size} Pakete, ${store.questions.size} Fragen, ${errors} Fehler, ${warnings} Warnungen (${dir})`);
process.exit(errors ? 1 : 0);
