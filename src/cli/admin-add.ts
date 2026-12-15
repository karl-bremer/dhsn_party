import { createInterface } from 'node:readline';
import { Writable } from 'node:stream';
import { Auth, NAME_PATTERN } from '../server/auth.ts';
import { loadConfig } from '../server/config.ts';
import { openDb } from '../server/db.ts';

/** Fragt ein Passwort ab, ohne es anzuzeigen. */
function askHidden(question: string): Promise<string> {
  let muted = false;
  const out = new Writable({
    write(chunk, _enc, cb) {
      if (!muted) process.stdout.write(chunk);
      cb();
    },
  });
  const rl = createInterface({ input: process.stdin, output: out, terminal: true });
  return new Promise((resolve) => {
    rl.question(question, (answer) => {
      rl.close();
      process.stdout.write('\n');
      resolve(answer);
    });
    muted = true;
  });
}

const name = process.argv[2];
if (!name || !NAME_PATTERN.test(name)) {
  console.error('Aufruf: npm run admin:add -- <name>   (3 bis 16 Zeichen, Buchstaben, Ziffern, _)');
  console.error('Passwort wird abgefragt oder aus ADMIN_PASSWORD gelesen.');
  process.exit(1);
}

let password = process.env.ADMIN_PASSWORD ?? '';
if (!password) {
  password = await askHidden(`Admin-Passwort für ${name}: `);
  const again = await askHidden('Wiederholen: ');
  if (password !== again) {
    console.error('Passwörter stimmen nicht überein.');
    process.exit(1);
  }
}
if (password.length < 8) {
  console.error('Das Passwort muss mindestens 8 Zeichen haben.');
  process.exit(1);
}

const db = openDb(loadConfig().dataDir);
const r = Auth.setAdmin(db, name, password);
console.log(r === 'created' ? `Admin "${name}" angelegt.` : `"${name}" ist jetzt Admin (Passwort neu gesetzt, alte Sitzungen beendet).`);
db.close();
