import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_MATCH_OPTIONS } from '../src/content/match.ts';
import { openMemoryDb } from '../src/server/db.ts';
import { Hub, type Conn } from '../src/server/room.ts';
import { settings } from './helpers.ts';

function conn() {
  const msgs: Record<string, any>[] = [];
  const c: Conn & { msgs: typeof msgs; lastOf: (t: string) => Record<string, any> | undefined } = {
    msgs,
    send: (m) => msgs.push(m as Record<string, any>),
    close: () => {},
    lastOf: (t) => [...msgs].reverse().find((m) => m.t === t),
  };
  return c;
}

function hub() {
  return new Hub({
    db: openMemoryDb(),
    getStore: () => ({ packs: new Map(), questions: new Map(), issues: [] }),
    match: DEFAULT_MATCH_OPTIONS,
    defaults: settings(),
    displayName: (n) => n.toUpperCase(),
  });
}

test('Host löscht den Raum: alle zurück ins Menü mit Hinweis, Code ist danach ungültig', async () => {
  const h = hub();
  const a = conn();
  const b = conn();
  h.connect('anna', a);
  h.connect('ben', b);
  h.message('anna', a, { t: 'create' });
  await new Promise((r) => setTimeout(r, 20)); // Broadcast ist gebündelt
  const code = a.lastOf('room')!.code as string;
  h.message('ben', b, { t: 'join', code });

  h.message('ben', b, { t: 'close' });
  assert.match(b.lastOf('error')!.message, /Nur der Host/);
  assert.equal(h.stats().rooms, 1);

  h.message('anna', a, { t: 'close' });
  assert.equal(h.stats().rooms, 0);
  assert.equal(a.msgs.at(-1)!.t, 'menu');
  assert.equal(a.msgs.at(-1)!.notice, undefined);
  assert.deepEqual(b.msgs.at(-1), { t: 'menu', notice: `ANNA hat den Raum ${code} gelöscht.` });

  h.message('ben', b, { t: 'join', code });
  assert.equal(b.lastOf('error')!.code, 'no_room');
  // ben ist in keinem Raum mehr und kann einen neuen erstellen
  h.message('ben', b, { t: 'create' });
  assert.equal(h.stats().rooms, 1);
});
