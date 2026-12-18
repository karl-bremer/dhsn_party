import { createReadStream, existsSync, statSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { extname, join, normalize as normalizePath, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer, type WebSocket } from 'ws';
import { formatIssue, loadContent, type ContentStore } from '../content/loader.ts';
import { AdminService } from './admin.ts';
import { Auth, type Session } from './auth.ts';
import { loadConfig } from './config.ts';
import { openDb } from './db.ts';
import { Hub, type Conn } from './room.ts';

const config = loadConfig();
if (!config.accessPassword) {
  console.error('ACCESS_PASSWORD ist nicht gesetzt. Bitte das gemeinsame Zugangspasswort als Umgebungsvariable setzen.');
  process.exit(1);
}

const PUBLIC_DIR = resolve(fileURLToPath(new URL('../../public', import.meta.url)));
const db = openDb(config.dataDir);
const auth = new Auth(db, config.accessPassword);

let store: ContentStore = loadContent(config.contentDir, config.match);
function reloadContent(): void {
  const next = loadContent(config.contentDir, config.match);
  for (const i of next.issues) console.log(formatIssue(i));
  store = next;
  console.log(`Inhalte geladen: ${store.packs.size} Pakete, ${store.questions.size} Fragen.`);
}
for (const i of store.issues) console.log(formatIssue(i));
console.log(`Inhalte geladen: ${store.packs.size} Pakete, ${store.questions.size} Fragen.`);

const displayNameStmt = db.prepare('SELECT display_name FROM players WHERE name = ?');
const hub = new Hub({
  db,
  getStore: () => store,
  match: config.match,
  defaults: config.defaults,
  displayName: (name) => (displayNameStmt.get(name) as { display_name: string } | undefined)?.display_name ?? name,
});
const admin = new AdminService(db, config, () => store, reloadContent);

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

async function readBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > 64 * 1024) throw new Error('Body zu groß');
    chunks.push(chunk as Buffer);
  }
  if (!chunks.length) return {};
  const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown;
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
      return json(res, 200, {
        packs: [...store.packs.values()].map((p) => ({
          id: p.id,
          localId: p.localId,
          pool: p.pool,
          owner: p.owner ?? null,
          title: p.title,
          questions: p.questions.length,
          set: p.questions.filter((q) => q.type === 'set').length,
          ordered: p.questions.filter((q) => q.type === 'ordered').length,
        })),
      });
    }

    if (path.startsWith('/api/admin/')) {
      if (!session.isAdmin) return json(res, 403, { error: 'Nur für Admins.' });
      if (path === '/api/admin/suggestions' && method === 'GET') {
        return json(res, 200, { suggestions: admin.list(url.searchParams.get('status') ?? 'open') });
      }
      const m = path.match(/^\/api\/admin\/suggestions\/(\d+)$/);
      if (m && method === 'POST') {
        const r = await admin.decide(session.name, Number(m[1]), await readBody(req));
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
  if (serveStatic(req, res, path)) return;
  res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' }).end('Nicht gefunden');
}

const server = createServer((req, res) => {
  handle(req, res).catch((err) => {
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
