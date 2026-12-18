// End-to-End-Rauchtest gegen einen laufenden Server.
// Aufruf: BASE=http://localhost:3000 ACCESS_PASSWORD=... ADMIN=name ADMIN_PASSWORD=... node scripts/smoke.ts
import WebSocket from 'ws';

const BASE = process.env.BASE ?? 'http://localhost:3000';
const ACCESS = process.env.ACCESS_PASSWORD ?? '';
const ADMIN = process.env.ADMIN ?? '';
const ADMIN_PW = process.env.ADMIN_PASSWORD ?? '';

function assert(cond: unknown, msg: string): asserts cond {
  if (!cond) {
    console.error('FEHLER:', msg);
    process.exit(1);
  }
  console.log('ok  ', msg);
}

async function login(name: string, adminPassword?: string) {
  const res = await fetch(`${BASE}/api/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: BASE },
    body: JSON.stringify({ accessPassword: ACCESS, name, adminPassword }),
  });
  const body = await res.json();
  return { status: res.status, body, cookie: (res.headers.get('set-cookie') ?? '').split(';')[0] };
}

interface Client {
  msgs: Record<string, unknown>[];
  send: (m: unknown) => void;
  waitFor: (pred: (m: Record<string, unknown>) => boolean, label: string) => Promise<Record<string, unknown>>;
  last: () => Record<string, any> | undefined;
  close: () => void;
}

const allClients: { msgs: unknown[]; mark: number }[] = [];

function client(cookie: string): Promise<Client> {
  const ws = new WebSocket(`${BASE.replace('http', 'ws')}/ws`, { headers: { cookie, origin: BASE } });
  const msgs: Record<string, unknown>[] = [];
  const waiters: { pred: (m: Record<string, unknown>) => boolean; ok: (m: Record<string, unknown>) => void }[] = [];
  ws.on('message', (d) => {
    const m = JSON.parse(String(d));
    msgs.push(m);
    for (const w of [...waiters]) if (w.pred(m)) {
      waiters.splice(waiters.indexOf(w), 1);
      w.ok(m);
    }
  });
  const reg = { msgs, mark: 0 };
  allClients.push(reg);
  const c: Client = {
    msgs,
    send: (m) => {
      // Ab jetzt zählen nur neue Nachrichten (alle Clients).
      for (const x of allClients) x.mark = x.msgs.length;
      ws.send(JSON.stringify(m));
    },
    waitFor: (pred, label) =>
      new Promise((ok, fail) => {
        const hit = msgs.slice(reg.mark).reverse().find(pred);
        if (hit) return ok(hit);
        waiters.push({ pred, ok });
        setTimeout(() => fail(new Error(`Timeout: ${label}`)), 8000);
      }),
    last: () => [...msgs].reverse().find((m) => m.t === 'room') as Record<string, any> | undefined,
    close: () => ws.close(),
  };
  return new Promise((ok) => ws.on('open', () => ok(c)));
}



const wrong = await fetch(`${BASE}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ accessPassword: 'falsch', name: 'anna' }) });
assert(wrong.status === 401, 'falsches Zugangspasswort wird abgelehnt');

const adminNoPw = await login(ADMIN);
assert(adminNoPw.status === 401 && adminNoPw.body.needAdminPassword, 'Admin-Name ohne Passwort verlangt Admin-Passwort');
const adminLogin = await login(ADMIN, ADMIN_PW);
assert(adminLogin.status === 200 && adminLogin.body.isAdmin, 'Admin-Login klappt');

const ben = await login('ben_smoke');
assert(ben.status === 200, 'Spieler-Login klappt');

const a = await client(adminLogin.cookie);
const b = await client(ben.cookie);
await a.waitFor((m) => m.t === 'menu' || m.t === 'room', 'menu a');
a.send({ t: 'leave' });
b.send({ t: 'leave' });
await a.waitFor((m) => m.t === 'menu', 'menu a2');
a.send({ t: 'create' });
const room = await a.waitFor((m) => m.t === 'room', 'Raum erstellt');
const code = room.code as string;
assert(/^[A-Z]{4}$/.test(code), `Raum erstellt (${code})`);
b.send({ t: 'join', code });
await a.waitFor((m) => m.t === 'room' && (m.members as unknown[]).length === 2, 'ben im Raum');
assert(true, 'zweiter Spieler ist beigetreten');

a.send({ t: 'settings', settings: { types: ['set'], fuseMinMs: 30000, fuseMaxMs: 30000, revealMs: 2000 } });
await a.waitFor((m) => m.t === 'room' && (m.settings as any).types.length === 1, 'settings');
a.send({ t: 'start' });
const started = await a.waitFor((m) => m.t === 'room' && m.phase === 'question', 'Spiel gestartet');
assert(started.game, 'Spiel läuft');
const game = (started as any).game;
assert(!JSON.stringify(started).includes('fuseAt'), 'keine Zündzeit im Zustand');

const holderName: string = game.holder;
const holder = holderName === ADMIN.toLowerCase() ? a : b;
const other = holder === a ? b : a;
holder.send({ t: 'submit', text: 'Quatschantwort' });
await a.waitFor((m) => m.t === 'room' && (m as any).game?.rejected?.raw === 'Quatschantwort', 'abgelehnt sichtbar');
assert(true, 'falsche Antwort wird abgelehnt und dem Host angezeigt');
a.send({ t: 'accept' });
const afterAccept = await a.waitFor((m) => m.t === 'room' && (m as any).game?.holder && (m as any).game.holder !== holderName, 'weitergegeben');
assert((afterAccept as any).game.question.named[0].label === 'Quatschantwort', '"Zählt doch" zählt die Antwort und gibt weiter');

other.send({ t: 'typing', text: 'Kun' });
await holder.waitFor((m) => m.t === 'typing' && m.text === 'Kun', 'live tippen');
assert(true, 'Live-Eingabe wird an andere übertragen');

const qid = (afterAccept as any).game.question.id;
const sugg = await fetch(`${BASE}/api/admin/suggestions`, { headers: { cookie: adminLogin.cookie } }).then((r) => r.json());
const mine = sugg.suggestions.find((s: any) => s.raw === 'Quatschantwort' && s.question?.id === qid);
assert(mine, 'Vorschlag ist für Admins gespeichert');
const forbidden = await fetch(`${BASE}/api/admin/suggestions`, { headers: { cookie: ben.cookie } });
assert(forbidden.status === 403, 'Nicht-Admins haben keinen Zugriff');

const rej = await fetch(`${BASE}/api/admin/suggestions/${mine.id}`, {
  method: 'POST',
  headers: { cookie: adminLogin.cookie, 'content-type': 'application/json', origin: BASE },
  body: JSON.stringify({ action: 'reject' }),
});
assert(rej.status === 200, 'Admin kann Vorschlag ablehnen');

b.send({ t: 'leave' });
const end = await a.waitFor((m) => m.t === 'room' && m.phase === 'ended', 'Spielende');
assert((end as any).game.winner === ADMIN.toLowerCase(), 'Wer übrig bleibt, gewinnt');

// ---------------------------------------------------------------- Community-Pool
const post = (path: string, cookie: string, body: unknown, method = 'POST') =>
  fetch(`${BASE}${path}`, { method, headers: { cookie, 'content-type': 'application/json', origin: BASE }, body: JSON.stringify(body) });
const get = (path: string, cookie: string) => fetch(`${BASE}${path}`, { headers: { cookie } });

const PACK = `pack: smoke-paket
title: Smoke-Paket
questions:
  - id: farben
    type: set
    prompt: Nenne Farben
    answers: [Rot, Grün, Blau, Gelb, Schwarz, Weiß]
`;
const PACK_ID = 'ben_smoke/smoke-paket';
await post(`/api/content/packs/${encodeURIComponent(PACK_ID)}`, ben.cookie, {}, 'DELETE'); // Reste eines früheren Laufs

const bad = await post('/api/content/upload', ben.cookie, { source: 'pack: x\ntitle: X\nquestions: [' });
const badBody = await bad.json();
assert(bad.status === 422 && badBody.issues?.[0]?.line, 'kaputte Datei wird mit Zeilennummer abgelehnt');
const up = await post('/api/content/upload', ben.cookie, { source: PACK });
assert(up.status === 200, 'Paket hochgeladen');
const again2 = await post('/api/content/upload', ben.cookie, { source: PACK });
assert(again2.status === 409, 'erneuter Upload fragt nach (Ersetzen)');
const packs = await get('/api/packs', ben.cookie).then((r) => r.json());
const community = packs.packs.find((p: any) => p.id === PACK_ID);
assert(community?.pool === 'custom' && community.owner === 'ben_smoke', 'Paket steht als Community-Paket in der Lobby-Liste');
const delOther = await post(`/api/content/packs/${encodeURIComponent(PACK_ID)}`, adminLogin.cookie, {}, 'DELETE');
assert(delOther.status === 404, 'fremde Pakete kann man nicht löschen (auch Admins nicht)');

a.send({ t: 'again' });
await a.waitFor((m) => m.t === 'room' && m.phase === 'lobby', 'Lobby');
b.send({ t: 'join', code });
await a.waitFor((m) => m.t === 'room' && (m.members as unknown[]).length === 2, 'ben wieder im Raum');
a.send({ t: 'settings', settings: { packs: [PACK_ID], includeCommunity: true, types: ['set'], fuseMinMs: 30000, fuseMaxMs: 30000, revealMs: 2000 } });
await a.waitFor((m) => m.t === 'room' && (m.settings as any).packs[0] === PACK_ID, 'Community-Paket gewählt');
a.send({ t: 'start' });
const started2 = (await a.waitFor((m) => m.t === 'room' && m.phase === 'question', 'Spiel 2 gestartet')) as any;
assert(started2.game.question.id === 'ben_smoke/farben', 'Frage aus dem Community-Paket (mit Präfix)');
const holder2 = started2.game.holder === ADMIN.toLowerCase() ? a : b;
holder2.send({ t: 'submit', text: 'Türkis' });
await a.waitFor((m) => m.t === 'room' && (m as any).game?.rejected?.raw === 'Türkis', 'Türkis abgelehnt');
a.send({ t: 'accept' });
await a.waitFor((m) => m.t === 'room' && (m as any).game?.question?.named?.some((n: any) => n.label === 'Türkis'), 'Türkis angenommen');

const adminSugg = await get('/api/admin/suggestions', adminLogin.cookie).then((r) => r.json());
assert(!adminSugg.suggestions.some((s: any) => s.raw === 'Türkis'), 'Admins sehen Vorschläge zu Community-Paketen nicht');
const ownSugg = await get('/api/content/suggestions', ben.cookie).then((r) => r.json());
const tuerkis = ownSugg.suggestions.find((s: any) => s.raw === 'Türkis');
assert(tuerkis, 'Besitzer sieht den Vorschlag unter "Meine Inhalte"');
const otherSugg = await get('/api/content/suggestions', adminLogin.cookie).then((r) => r.json());
assert(!otherSugg.suggestions.some((s: any) => s.raw === 'Türkis'), 'andere Nutzer sehen ihn nicht');
const decide = await post(`/api/content/suggestions/${tuerkis.id}`, ben.cookie, { action: 'new_answer', optional: true, difficulty: 2 });
assert(decide.status === 200, 'Besitzer übernimmt den Vorschlag als neue Antwort');
const dl = await get(`/api/content/packs/${encodeURIComponent(PACK_ID)}/download`, adminLogin.cookie);
assert(dl.status === 200 && (await dl.text()).includes('Türkis'), 'Download (für alle) enthält die neue Antwort');

b.send({ t: 'leave' });
await a.waitFor((m) => m.t === 'room' && m.phase === 'ended', 'Spielende 2');
const del = await post(`/api/content/packs/${encodeURIComponent(PACK_ID)}`, ben.cookie, {}, 'DELETE');
assert(del.status === 200, 'Besitzer löscht sein Paket');
const packs2 = await get('/api/packs', ben.cookie).then((r) => r.json());
assert(!packs2.packs.some((p: any) => p.id === PACK_ID), 'gelöschtes Paket ist nicht mehr spielbar');

a.close();
b.close();
console.log('\nAlles ok.');
process.exit(0);
