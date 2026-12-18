import { createReadStream, existsSync, readFileSync, statSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { extname, join, normalize as normalizePath, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer, type WebSocket } from 'ws';
import { formatIssue, loadContent, type ContentStore } from '../content/loader.ts';
import { topicLabels, topicPath } from '../content/topics.ts';
import { AdminService } from './admin.ts';
import { CustomContent, packSource, summary } from './custom.ts';
import { SuggestionService, type SuggestionScope } from './suggestions.ts';
import { Auth, type Session } from './auth.ts';
import { loadConfig } from './config.ts';
import { openDb, Serial } from './db.ts';
import { Hub, type Conn } from './room.ts';

const config = loadConfig();
if (!config.accessPassword) {
  console.error('ACCESS_PASSWORD ist nicht gesetzt. Bitte das gemeinsame Zugangspasswort als Umgebungsvariable setzen.');
  process.exit(1);
}

const APP_ROOT = resolve(fileURLToPath(new URL('../..', import.meta.url)));
const PUBLIC_DIR = join(APP_ROOT, 'public');
/** KI-Prompt und Beispielpaket: im Image unter templates/, im Repository unter content/. */
const TEMPLATES = existsSync(join(APP_ROOT, 'templates'))
  ? { prompt: join(APP_ROOT, 'templates', 'PROMPT.md'), example: join(APP_ROOT, 'templates', 'erp-beispiel.yaml') }
  : { prompt: join(APP_ROOT, 'content', 'PROMPT.md'), example: join(APP_ROOT, 'content', 'beispiel', 'erp-beispiel.yaml') };
const db = openDb(config.dataDir);
const auth = new Auth(db, config.accessPassword);

let store: ContentStore = loadContent(config.contentDir, config.match);
const serial = new Serial(); // alle Schreibzugriffe auf Content-Dateien nacheinander
function logStore(): void {
  for (const i of store.issues) console.log(formatIssue(i));
  const custom = [...store.packs.values()].filter((p) => p.pool === 'custom').length;
  console.log(`Inhalte geladen: ${store.packs.size} Pakete (${store.packs.size - custom} allgemein, ${custom} Community), ${store.questions.size} Fragen.`);
}
function reloadContent(): void {
  store = loadContent(config.contentDir, config.match);
  logStore();
  custom.syncRows();
}
logStore();

const displayNameStmt = db.prepare('SELECT display_name FROM players WHERE name = ?');
const displayNameOf = (name: string) => (displayNameStmt.get(name) as { display_name: string } | undefined)?.display_name ?? name;
const hub = new Hub({
  db,
  getStore: () => store,
  match: config.match,
  defaults: config.defaults,
  displayName: displayNameOf,
});
const admin = new AdminService(db, config, () => store, reloadContent, serial);
const custom = new CustomContent({ db, config, getStore: () => store, reload: reloadContent, serial });
custom.syncRows();
const suggestions = new SuggestionService({
  db,
  config,
  getStore: () => store,
  reload: reloadContent,
  serial,
  log: (actor, action, details) => admin.log(actor, action, details),
  afterChange: async ({ actor, pack, file, summary: what }) => {
    if (pack.pool === 'general') return admin.commitGeneral(file, `${what} (Admin ${actor})`, actor);
    custom.recordChange(pack, actor);
    return null;
  },
});
const ownerScope = (name: string): SuggestionScope => ({ kind: 'owner', owner: name });
const GENERAL: SuggestionScope = { kind: 'general' };

// ------------------------------------------------------------------ HTTP-Helfer

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.json': 'application/json',
};

function parseCookies(req: IncomingMessage): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of (req.headers.cookie ?? '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

function sessionOf(req: IncomingMessage): Session | null {
  return auth.session(parseCookies(req).sid);
}

function json(res: ServerResponse, status: number, body: unknown, headers: Record<string, string | string[]> = {}): void {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers });
  res.end(JSON.stringify(body));
}

class HttpError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

async function readBody(req: IncomingMessage, maxBytes = 64 * 1024): Promise<Record<string, unknown>> {
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > maxBytes) throw new HttpError(413, 'Die Anfrage ist zu groß.');
    chunks.push(chunk as Buffer);
  }
  if (!chunks.length) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new HttpError(400, 'Ungültige Anfrage.');
  }
  return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {};
}

function cookie(token: string, maxAgeSec: number): string {
  return `sid=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSec}${config.secureCookies ? '; Secure' : ''}`;
}

/** Schutz gegen Cross-Site-Requests: Origin (falls gesendet) muss zum Host passen. */
function sameOrigin(req: IncomingMessage): boolean {
  const origin = req.headers.origin;
  if (!origin) return true;
  try {
    return new URL(origin).host === req.headers.host;
  } catch {
    return false;
  }
}

function serveFile(res: ServerResponse, file: string): void {
  const type = MIME[extname(file)] ?? 'application/octet-stream';
  // no-cache: Browser prüft bei jedem Laden neu, damit Updates sofort ankommen (Dateien sind klein).
  res.writeHead(200, { 'content-type': type, 'cache-control': 'no-cache' });
  createReadStream(file).pipe(res);
}

function serveStatic(req: IncomingMessage, res: ServerResponse, pathname: string): boolean {
  const rel = normalizePath(decodeURIComponent(pathname)).replace(/^(\.\.[/\\])+/, '');
  const file = join(PUBLIC_DIR, rel);
  if (!file.startsWith(PUBLIC_DIR)) return false;
  if (existsSync(file) && statSync(file).isFile()) {
    serveFile(res, file);
    return true;
  }
  return false;
}

// ------------------------------------------------------------------ Routen

async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const url = new URL(req.url ?? '/', 'http://x');
  const path = url.pathname;
  const method = req.method ?? 'GET';

  if (path.startsWith('/api/')) {
    if (method !== 'GET' && !sameOrigin(req)) return json(res, 403, { error: 'Ungültige Herkunft.' });

    if (path === '/api/login' && method === 'POST') {
      const body = await readBody(req);
      const r = auth.login(body);
      if (!r.ok) {
        await new Promise((ok) => setTimeout(ok, 300)); // Durchprobieren bremsen
        return json(res, r.status, { error: r.error, needAdminPassword: r.needAdminPassword ?? false });
      }
      return json(
        res,
        200,
        { name: r.session.name, displayName: r.session.displayName, isAdmin: r.session.isAdmin, needsDisclaimer: r.needsDisclaimer },
        { 'set-cookie': cookie(r.session.token, 60 * 24 * 3600) },
      );
    }
    if (path === '/api/check-access' && method === 'POST') {
      const r = auth.checkAccess((await readBody(req)).accessPassword);
      if (!r.ok) {
        await new Promise((ok) => setTimeout(ok, 300));
        return json(res, r.status, { error: r.error });
      }
      return json(res, 200, { ok: true });
    }
    if (path === '/api/health') return json(res, 200, { ok: true, ...hub.stats(), packs: store.packs.size, questions: store.questions.size });

    const session = sessionOf(req);
    if (!session) return json(res, 401, { error: 'Nicht angemeldet.' });

    if (path === '/api/me') {
      return json(res, 200, { name: session.name, displayName: session.displayName, isAdmin: session.isAdmin, needsDisclaimer: auth.needsDisclaimer(session.name) });
    }
    if (path === '/api/logout' && method === 'POST') {
      auth.logout(session.token);
      return json(res, 200, { ok: true }, { 'set-cookie': cookie('', 0) });
    }
    if (path === '/api/disclaimer' && method === 'POST') {
      auth.acceptDisclaimer(session.name);
      return json(res, 200, { ok: true });
    }
    if (path === '/api/packs') {
      const labels = topicLabels(store.packs.values());
      return json(res, 200, {
        packs: [...store.packs.values()].map((p) => ({ ...summary(p), topicPath: topicPath(p, labels), ownerName: p.owner ? displayNameOf(p.owner) : null })),
      });
    }

    // ---------------------------------------------------------------- Eigene Inhalte
    if (path.startsWith('/api/content/')) {
      if (path === '/api/content/mine' && method === 'GET') {
        // Vorhandene Themen als Vorschläge für Prompt und Upload, z. B. "Semester 3 › ERP"
        const labels = topicLabels(store.packs.values());
        const topics = [...new Set([...store.packs.values()].flatMap((p) => topicPath(p, labels).map((_, i, a) => a.slice(0, i + 1).map((t) => t.label).join(' › '))))].sort((a, b) => a.localeCompare(b, 'de', { numeric: true }));
        return json(res, 200, { packs: custom.mine(session.name), openSuggestions: suggestions.openCount(ownerScope(session.name)), topics });
      }
      if (path === '/api/content/upload' && method === 'POST') {
        const body = await readBody(req, 1024 * 1024);
        const r = await custom.upload(session.name, body.source, body.replace === true, body.topic);
        return json(res, r.status, r.body);
      }
      const pm = path.match(/^\/api\/content\/packs\/([^/]+)(\/download)?$/);
      if (pm) {
        const id = decodeURIComponent(pm[1]);
        if (pm[2] && method === 'GET') {
          const f = packSource(store, id);
          if (!f) return json(res, 404, { error: 'Paket nicht gefunden.' });
          res.writeHead(200, {
            'content-type': 'application/yaml; charset=utf-8',
            'content-disposition': `attachment; filename="${f.filename}"`,
            'cache-control': 'no-store',
          });
          return void res.end(f.source);
        }
        if (!pm[2] && method === 'DELETE') {
          const r = await custom.delete(session.name, id);
          return json(res, r.status, r.body);
        }
      }
      if ((path === '/api/content/prompt' || path === '/api/content/example') && method === 'GET') {
        const file = path.endsWith('prompt') ? TEMPLATES.prompt : TEMPLATES.example;
        if (!existsSync(file)) return json(res, 404, { error: 'Nicht vorhanden.' });
        const download = url.searchParams.has('download');
        res.writeHead(200, {
          'content-type': `${path.endsWith('prompt') ? 'text/markdown' : 'application/yaml'}; charset=utf-8`,
          'cache-control': 'no-cache',
          ...(download ? { 'content-disposition': `attachment; filename="${path.endsWith('prompt') ? 'PROMPT.md' : 'beispiel.yaml'}"` } : {}),
        });
        return void res.end(readFileSync(file, 'utf8'));
      }
      if (path === '/api/content/suggestions' && method === 'GET') {
        return json(res, 200, { suggestions: suggestions.list(url.searchParams.get('status') ?? 'open', ownerScope(session.name)) });
      }
      const sm = path.match(/^\/api\/content\/suggestions\/(\d+)$/);
      if (sm && method === 'POST') {
        const r = await suggestions.decide(session.name, Number(sm[1]), await readBody(req), ownerScope(session.name));
        return json(res, r.status, r.body);
      }
    }

    if (path.startsWith('/api/admin/')) {
      if (!session.isAdmin) return json(res, 403, { error: 'Nur für Admins.' });
      if (path === '/api/admin/suggestions' && method === 'GET') {
        return json(res, 200, { suggestions: suggestions.list(url.searchParams.get('status') ?? 'open', GENERAL) });
      }
      const m = path.match(/^\/api\/admin\/suggestions\/(\d+)$/);
      if (m && method === 'POST') {
        const r = await suggestions.decide(session.name, Number(m[1]), await readBody(req), GENERAL);
        return json(res, r.status, r.body);
      }
      if (path === '/api/admin/content-issues') {
        return json(res, 200, { issues: store.issues, git: admin.gitStatus() });
      }
      if (path === '/api/admin/content/sync' && method === 'POST') {
        return json(res, 200, await admin.syncGeneral(session.name));
      }
    }
    return json(res, 404, { error: 'Unbekannt.' });
  }

  if (method !== 'GET' && method !== 'HEAD') {
    res.writeHead(405).end();
    return;
  }
  if (path === '/' || /^\/r\/[A-Za-z]{4}\/?$/.test(path)) return serveFile(res, join(PUBLIC_DIR, 'index.html'));
  if (path === '/admin' || path === '/admin/') return serveFile(res, join(PUBLIC_DIR, 'admin.html'));
  if (path === '/inhalte' || path === '/inhalte/') return serveFile(res, join(PUBLIC_DIR, 'inhalte.html'));
  if (serveStatic(req, res, path)) return;
  res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' }).end('Nicht gefunden');
}

const server = createServer((req, res) => {
  handle(req, res).catch((err) => {
    if (err instanceof HttpError) {
      if (!res.headersSent) json(res, err.status, { error: err.message });
      else res.end();
      return;
    }
    console.error(err);
    if (!res.headersSent) json(res, 500, { error: 'Serverfehler.' });
    else res.end();
  });
});

// ------------------------------------------------------------------ WebSocket

const wss = new WebSocketServer({ noServer: true, maxPayload: 4 * 1024 });

server.on('upgrade', (req, socket, head) => {
  const url = new URL(req.url ?? '/', 'http://x');
  const session = url.pathname === '/ws' && sameOrigin(req) ? sessionOf(req) : null;
  if (!session) {
    socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
    socket.destroy();
    return;
  }
  wss.handleUpgrade(req, socket, head, (ws) => onSocket(ws, session));
});

function onSocket(ws: WebSocket, session: Session): void {
  const name = session.name;
  const conn: Conn = {
    send: (msg) => {
      if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(msg));
    },
    close: (code, reason) => ws.close(code, reason),
  };
  // Rate-Limit pro Verbindung: max. 30 Nachrichten pro Sekunde.
  let windowStart = Date.now();
  let count = 0;
  let alive = true;

  ws.on('message', (data) => {
    const t = Date.now();
    if (t - windowStart > 1000) {
      windowStart = t;
      count = 0;
    }
    if (++count > 30) return;
    let msg: unknown;
    try {
      msg = JSON.parse(String(data));
    } catch {
      return;
    }
    if (!msg || typeof msg !== 'object') return;
    if ((msg as { t?: unknown }).t === 'ping') return conn.send({ t: 'pong' });
    try {
      hub.message(name, conn, msg as Record<string, unknown>);
    } catch (err) {
      console.error('Fehler bei Nachricht', msg, err);
      conn.send({ t: 'error', message: 'Serverfehler.' });
    }
  });
  ws.on('pong', () => (alive = true));
  const heartbeat = setInterval(() => {
    if (!alive) return ws.terminate();
    alive = false;
    ws.ping();
  }, 20_000);
  ws.on('close', () => {
    clearInterval(heartbeat);
    hub.disconnect(name, conn);
  });
  conn.send({ t: 'hello', name, displayName: session.displayName, isAdmin: session.isAdmin });
  hub.connect(name, conn);
}

server.listen(config.port, config.host, () => {
  console.log(`Lern-Party läuft auf http://${config.host}:${config.port}`);
});

for (const sig of ['SIGINT', 'SIGTERM'] as const) {
  process.on(sig, () => {
    console.log('Beende …');
    wss.clients.forEach((c) => c.close(1001, 'Server wird neu gestartet'));
    server.close();
    db.close();
    process.exit(0);
  });
}
