import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import { now, type Db } from './db.ts';

export const NAME_PATTERN = /^[A-Za-z0-9_]{3,16}$/;

export interface Session {
  token: string;
  name: string;
  displayName: string;
  isAdmin: boolean;
}

export function hashPassword(password: string): string {
  const salt = randomBytes(16);
  const hash = scryptSync(password, salt, 64);
  return `scrypt$${salt.toString('hex')}$${hash.toString('hex')}`;
}

export function verifyPassword(password: string, stored: string): boolean {
  const [scheme, saltHex, hashHex] = stored.split('$');
  if (scheme !== 'scrypt' || !saltHex || !hashHex) return false;
  const expected = Buffer.from(hashHex, 'hex');
  const actual = scryptSync(password, Buffer.from(saltHex, 'hex'), expected.length);
  return timingSafeEqual(expected, actual);
}

export function safeEqual(a: string, b: string): boolean {
  const ba = Buffer.from(a);
  const bb = Buffer.from(b);
  return ba.length === bb.length && timingSafeEqual(ba, bb);
}

/** Einfache Bremse gegen Durchprobieren: begrenzt Fehlversuche pro Schlüssel in einem Zeitfenster. */
export class FailureLimiter {
  private hits = new Map<string, number[]>();
  private readonly max: number;
  private readonly windowMs: number;
  constructor(max: number, windowMs: number) {
    this.max = max;
    this.windowMs = windowMs;
  }
  blocked(key: string): boolean {
    return this.recent(key).length >= this.max;
  }
  fail(key: string): void {
    const r = this.recent(key);
    r.push(Date.now());
    this.hits.set(key, r);
  }
  private recent(key: string): number[] {
    const cutoff = Date.now() - this.windowMs;
    return (this.hits.get(key) ?? []).filter((t) => t > cutoff);
  }
}

export type LoginResult =
  | { ok: true; session: Session; firstLogin: boolean; needsDisclaimer: boolean }
  | { ok: false; status: number; error: string; needAdminPassword?: boolean };

interface PlayerRow {
  name: string;
  display_name: string;
  is_admin: number;
  password_hash: string | null;
  disclaimer_at: number | null;
}

export class Auth {
  // Fehlversuche: gemeinsames Passwort global (alle im VPN teilen sich ggf. eine IP), Admin-Passwort pro Name.
  private readonly accessFailures = new FailureLimiter(30, 60_000);
  private readonly adminFailures = new FailureLimiter(5, 5 * 60_000);

  private readonly db: Db;
  private readonly accessPassword: string;
  constructor(db: Db, accessPassword: string) {
    this.db = db;
    this.accessPassword = accessPassword;
  }

  /** Prüft nur das gemeinsame Zugangspasswort (Schritt 1 der Anmeldung). */
  checkAccess(accessPassword: unknown): { ok: true } | { ok: false; status: number; error: string } {
    if (this.accessFailures.blocked('global')) return { ok: false, status: 429, error: 'Zu viele Fehlversuche. Bitte eine Minute warten.' };
    if (typeof accessPassword !== 'string' || !safeEqual(accessPassword, this.accessPassword)) {
      this.accessFailures.fail('global');
      return { ok: false, status: 401, error: 'Zugangspasswort falsch.' };
    }
    return { ok: true };
  }

  login(input: { accessPassword?: unknown; name?: unknown; adminPassword?: unknown }): LoginResult {
    const access = this.checkAccess(input.accessPassword);
    if (!access.ok) return access;
    if (typeof input.name !== 'string' || !NAME_PATTERN.test(input.name.trim())) {
      return { ok: false, status: 400, error: 'Name: 3 bis 16 Zeichen, nur Buchstaben, Ziffern und _.' };
    }
    const displayName = input.name.trim();
    const name = displayName.toLowerCase();
    let row = this.db.prepare('SELECT * FROM players WHERE name = ?').get(name) as PlayerRow | undefined;
    let firstLogin = false;

    if (row?.is_admin) {
      if (this.adminFailures.blocked(name)) return { ok: false, status: 429, error: 'Zu viele Fehlversuche für diesen Admin. Bitte 5 Minuten warten.' };
      if (typeof input.adminPassword !== 'string' || !input.adminPassword) {
        return { ok: false, status: 401, error: 'Dieser Name ist ein Admin-Account. Bitte Admin-Passwort eingeben.', needAdminPassword: true };
      }
      if (!row.password_hash || !verifyPassword(input.adminPassword, row.password_hash)) {
        this.adminFailures.fail(name);
        return { ok: false, status: 401, error: 'Admin-Passwort falsch.', needAdminPassword: true };
      }
    }

    if (!row) {
      this.db.prepare('INSERT INTO players (name, display_name, created_at) VALUES (?, ?, ?)').run(name, displayName, now());
      row = this.db.prepare('SELECT * FROM players WHERE name = ?').get(name) as unknown as PlayerRow;
      firstLogin = true;
    }
    this.db.prepare('UPDATE players SET last_login_at = ? WHERE name = ?').run(now(), name);

    const token = randomBytes(24).toString('base64url');
    this.db.prepare('INSERT INTO sessions (token, player, is_admin, created_at, last_seen) VALUES (?, ?, ?, ?, ?)').run(token, name, row.is_admin, now(), now());
    return {
      ok: true,
      session: { token, name, displayName: row.display_name, isAdmin: !!row.is_admin },
      firstLogin,
      needsDisclaimer: row.disclaimer_at === null,
    };
  }

  /** Sitzung aus Token. Admin-Sitzungen laufen nach 12 h ohne Aktivität ab, normale nach 60 Tagen. */
  session(token: string | undefined): Session | null {
    if (!token) return null;
    const row = this.db
      .prepare('SELECT s.token, s.player, s.is_admin, s.last_seen, p.display_name, p.is_admin AS p_admin FROM sessions s JOIN players p ON p.name = s.player WHERE s.token = ?')
      .get(token) as { token: string; player: string; is_admin: number; last_seen: number; display_name: string; p_admin: number } | undefined;
    if (!row) return null;
    const maxIdle = row.is_admin ? 12 * 3600_000 : 60 * 24 * 3600_000;
    if (now() - row.last_seen > maxIdle) {
      this.logout(token);
      return null;
    }
    if (now() - row.last_seen > 60_000) this.db.prepare('UPDATE sessions SET last_seen = ? WHERE token = ?').run(now(), token);
    return { token, name: row.player, displayName: row.display_name, isAdmin: !!row.is_admin && !!row.p_admin };
  }

  logout(token: string): void {
    this.db.prepare('DELETE FROM sessions WHERE token = ?').run(token);
  }

  acceptDisclaimer(name: string): void {
    this.db.prepare('UPDATE players SET disclaimer_at = ? WHERE name = ? AND disclaimer_at IS NULL').run(now(), name);
  }

  needsDisclaimer(name: string): boolean {
    const r = this.db.prepare('SELECT disclaimer_at FROM players WHERE name = ?').get(name) as { disclaimer_at: number | null } | undefined;
    return !r || r.disclaimer_at === null;
  }

  /** Legt einen Admin an oder setzt dessen Passwort neu. */
  static setAdmin(db: Db, displayName: string, password: string): 'created' | 'updated' {
    const name = displayName.toLowerCase();
    const exists = db.prepare('SELECT name FROM players WHERE name = ?').get(name);
    const hash = hashPassword(password);
    if (exists) {
      db.prepare('UPDATE players SET is_admin = 1, password_hash = ? WHERE name = ?').run(hash, name);
      db.prepare('DELETE FROM sessions WHERE player = ?').run(name);
      return 'updated';
    }
    db.prepare('INSERT INTO players (name, display_name, created_at, is_admin, password_hash) VALUES (?, ?, ?, 1, ?)').run(name, displayName, now(), hash);
    return 'created';
  }
}
