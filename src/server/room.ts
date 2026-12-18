import type { ContentStore } from '../content/loader.ts';
import type { MatchOptions } from '../content/match.ts';
import { packInTopics, topicKeys } from '../content/topics.ts';
import type { Pack, Question } from '../content/types.ts';
import { Game, type GameEvent, type GameView } from '../game/game.ts';
import { sanitizeSettings, type GameSettings } from '../game/settings.ts';
import type { Db } from './db.ts';
import { GameRecorder, recordSuggestion } from './recorder.ts';

/** Eine Client-Verbindung (abstrahiert, damit Räume ohne echten WebSocket testbar sind). */
export interface Conn {
  send(msg: unknown): void;
  close(code?: number, reason?: string): void;
}

export const MAX_PLAYERS = 16;
const LOBBY_DISCONNECT_GRACE_MS = 2 * 60_000;
const EMPTY_ROOM_TTL_MS = 10 * 60_000;
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ'; // ohne I und O

interface Member {
  name: string;
  conn: Conn | null;
  disconnectedAt: number | null;
}

export interface HubDeps {
  db: Db;
  getStore: () => ContentStore;
  match: MatchOptions;
  defaults: GameSettings;
  displayName: (name: string) => string;
}

export interface RoomState {
  t: 'room';
  code: string;
  you: string;
  host: string;
  phase: 'lobby' | GameView['phase'];
  settings: GameSettings;
  /** Standardwerte (für "Standard-Zündzeiten"). */
  defaults: GameSettings;
  members: { name: string; displayName: string; connected: boolean; inGame: boolean }[];
  names: Record<string, string>;
  game: GameView | null;
  availableQuestions: number;
}

/** Schlüssel aller Themen im Store (für die Prüfung der Einstellungen). */
export function knownTopics(store: ContentStore): Set<string> {
  const out = new Set<string>();
  for (const p of store.packs.values()) for (const k of topicKeys(p.topic)) out.add(k);
  return out;
}

/**
 * Pakete eines Spiels:
 * - keine Auswahl: alle Pakete des allgemeinen Pools
 * - sonst: Pakete in gewählten Themen (Community nur mit includeCommunity) und einzeln gewählte Pakete
 */
export function packsFor(store: ContentStore, settings: GameSettings): Pack[] {
  const all = [...store.packs.values()];
  if (!settings.topics.length && !settings.packs.length) return all.filter((p) => p.pool === 'general');
  const topics = new Set(settings.topics);
  const picked = new Set(settings.packs);
  return all.filter((p) => (p.pool === 'general' || settings.includeCommunity) && (picked.has(p.id) || packInTopics(p, topics)));
}

export function questionsFor(store: ContentStore, settings: GameSettings): Question[] {
  return packsFor(store, settings).flatMap((p) => p.questions.filter((q) => settings.types.includes(q.type)));
}

export class Room {
  readonly code: string;
  host: string;
  settings: GameSettings;
  readonly members = new Map<string, Member>();
  game: Game | null = null;
  private recorder: GameRecorder | null = null;
  private broadcastQueued = false;
  private readonly hub: Hub;
  private readonly names = new Map<string, string>();
  emptySince: number | null = null;

  constructor(hub: Hub, code: string, host: string) {
    this.hub = hub;
    this.code = code;
    this.host = host;
    this.settings = { ...hub.deps.defaults };
  }

  // ------------------------------------------------------------ Mitglieder

  add(name: string, conn: Conn): void {
    const m = this.members.get(name);
    if (m) {
      m.conn = conn;
      m.disconnectedAt = null;
    } else {
      this.members.set(name, { name, conn, disconnectedAt: null });
    }
    this.names.set(name, this.hub.deps.displayName(name));
    this.emptySince = null;
    this.queueBroadcast();
  }

  disconnected(name: string): void {
    const m = this.members.get(name);
    if (!m) return;
    m.conn = null;
    m.disconnectedAt = Date.now();
    if (![...this.members.values()].some((x) => x.conn)) this.emptySince = Date.now();
    this.queueBroadcast();
  }

  remove(name: string): void {
    if (!this.members.has(name)) return;
    this.members.delete(name);
    if (this.game && this.game.phase !== 'ended' && this.game.players.some((p) => p.name === name)) {
      this.game.leave(name);
      this.recorder?.playerLeft(name);
    }
    if (this.host === name) {
      const next = [...this.members.values()].find((m) => m.conn) ?? [...this.members.values()][0];
      if (next) this.host = next.name;
    }
    if (this.members.size === 0) this.emptySince = Date.now();
    this.queueBroadcast();
  }

  get playerCount(): number {
    return this.members.size;
  }

  /** Aufräumen: lange getrennte Mitglieder in der Lobby entfernen. */
  sweep(nowMs: number): void {
    const inGame = (n: string) => !!this.game && this.game.phase !== 'ended' && this.game.players.some((p) => p.name === n && p.alive);
    for (const m of [...this.members.values()]) {
      if (m.conn || m.disconnectedAt === null || inGame(m.name)) continue;
      if (nowMs - m.disconnectedAt > LOBBY_DISCONNECT_GRACE_MS) {
        this.remove(m.name);
        this.hub.forgetMembership(m.name, this.code);
      }
    }
  }

  // ------------------------------------------------------------ Nachrichten

  handle(name: string, msg: Record<string, unknown>): void {
    const isHost = name === this.host;
    const g = this.game;
    switch (msg.t) {
      case 'settings':
        if (!isHost || (g && g.phase !== 'ended')) return;
        {
          const store = this.hub.deps.getStore();
          this.settings = sanitizeSettings(msg.settings, this.settings, new Set(store.packs.keys()), knownTopics(store));
        }
        this.queueBroadcast();
        return;
      case 'start':
        if (!isHost) return;
        if (g && g.phase !== 'ended') return;
        return this.start(name);
      case 'again':
        if (!isHost || !g || g.phase !== 'ended') return;
        this.endGameObject();
        this.queueBroadcast();
        return;
      case 'submit':
        if (!g || typeof msg.text !== 'string') return;
        {
          const result = g.submit(name, msg.text);
          if (result === null) this.sendTo(name, { t: 'error', message: 'Du bist gerade nicht dran.' });
        }
        return;
      case 'typing':
        if (!g || g.holderName !== name || typeof msg.text !== 'string') return;
        this.broadcast({ t: 'typing', player: name, text: msg.text.slice(0, 100) });
        return;
      case 'accept':
        if (!isHost || !g) return;
        if (!g.acceptRejected()) this.sendTo(name, { t: 'error', message: 'Gerade gibt es nichts anzunehmen.' });
        return;
      case 'pause':
        if (!isHost || !g) return;
        g.setPauseRequested(!!msg.on);
        return;
      case 'resume':
        if (!isHost || !g) return;
        g.resume();
        this.queueBroadcast();
        return;
      default:
        return;
    }
  }

  private start(host: string): void {
    const players = [...this.members.values()].filter((m) => m.conn).map((m) => m.name);
    if (players.length < 2) return this.sendTo(host, { t: 'error', message: 'Mindestens 2 verbundene Spieler nötig.' });
    const questions = questionsFor(this.hub.deps.getStore(), this.settings);
    if (!questions.length) return this.sendTo(host, { t: 'error', message: 'Keine Fragen für die gewählten Pakete und Fragetypen.' });

    this.endGameObject();
    // Sitzordnung zufällig
    for (let i = players.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [players[i], players[j]] = [players[j], players[i]];
    }
    const settings = { ...this.settings };
    const recorder = new GameRecorder(this.hub.deps.db, this.code, host, settings, players);
    this.recorder = recorder;
    this.game = new Game({
      players,
      questions,
      settings,
      match: this.hub.deps.match,
      onEvent: (e) => this.onGameEvent(e, recorder),
    });
    this.game.start();
    this.queueBroadcast();
  }

  private onGameEvent(e: GameEvent, recorder: GameRecorder): void {
    recorder.record(e);
    switch (e.type) {
      case 'input':
        this.broadcast({ t: 'input', player: e.player, raw: e.raw, result: e.result });
        break;
      case 'explode':
        this.broadcast({ t: 'explode', player: e.player, eliminated: e.eliminated });
        break;
      case 'accepted':
        recordSuggestion(this.hub.deps.db, {
          questionId: e.question.id,
          pack: e.question.pack,
          raw: e.raw,
          normalized: e.normalized,
          stepAnswerId: e.stepAnswerId,
          gameId: recorder.gameId,
          host: this.host,
          player: e.player,
        });
        break;
      default:
        break;
    }
    this.queueBroadcast();
  }

  private endGameObject(): void {
    if (this.game) {
      this.game.destroy();
      if (this.game.phase !== 'ended') this.recorder?.abort();
    }
    this.game = null;
    this.recorder = null;
  }

  destroy(): void {
    this.endGameObject();
  }

  // ------------------------------------------------------------ Senden

  state(forName: string): RoomState {
    const g = this.game;
    const inGame = new Set(g ? g.players.map((p) => p.name) : []);
    for (const p of g?.players ?? []) if (!this.names.has(p.name)) this.names.set(p.name, this.hub.deps.displayName(p.name));
    return {
      t: 'room',
      code: this.code,
      you: forName,
      host: this.host,
      phase: g ? g.phase : 'lobby',
      settings: this.settings,
      defaults: this.hub.deps.defaults,
      members: [...this.members.values()].map((m) => ({
        name: m.name,
        displayName: this.names.get(m.name) ?? m.name,
        connected: !!m.conn,
        inGame: inGame.has(m.name),
      })),
      names: Object.fromEntries(this.names),
      game: g ? g.view() : null,
      availableQuestions: questionsFor(this.hub.deps.getStore(), this.settings).length,
    };
  }

  queueBroadcast(): void {
    if (this.broadcastQueued) return;
    this.broadcastQueued = true;
    queueMicrotask(() => {
      this.broadcastQueued = false;
      for (const m of this.members.values()) m.conn?.send(this.state(m.name));
    });
  }

  broadcast(msg: unknown): void {
    for (const m of this.members.values()) m.conn?.send(msg);
  }

  sendTo(name: string, msg: unknown): void {
    this.members.get(name)?.conn?.send(msg);
  }
}

/** Verwaltet Verbindungen und Räume. */
export class Hub {
  readonly deps: HubDeps;
  private readonly rooms = new Map<string, Room>();
  private readonly memberOf = new Map<string, string>();
  private readonly conns = new Map<string, Conn>();
  private readonly sweeper: NodeJS.Timeout;

  constructor(deps: HubDeps) {
    this.deps = deps;
    this.sweeper = setInterval(() => this.sweep(), 30_000);
    this.sweeper.unref();
  }

  connect(name: string, conn: Conn): void {
    const old = this.conns.get(name);
    if (old && old !== conn) {
      old.send({ t: 'replaced', message: 'Du hast dich in einem anderen Fenster angemeldet.' });
      old.close(4000, 'replaced');
    }
    this.conns.set(name, conn);
    const room = this.roomOf(name);
    if (room) room.add(name, conn);
    else conn.send({ t: 'menu' });
  }

  disconnect(name: string, conn: Conn): void {
    if (this.conns.get(name) !== conn) return; // bereits durch neue Verbindung ersetzt
    this.conns.delete(name);
    this.roomOf(name)?.disconnected(name);
  }

  message(name: string, conn: Conn, msg: Record<string, unknown>): void {
    if (this.conns.get(name) !== conn) return;
    switch (msg.t) {
      case 'create': {
        this.leaveRoom(name);
        const room = new Room(this, this.newCode(), name);
        this.rooms.set(room.code, room);
        this.memberOf.set(name, room.code);
        room.add(name, conn);
        return;
      }
      case 'join': {
        const code = typeof msg.code === 'string' ? msg.code.trim().toUpperCase() : '';
        const room = this.rooms.get(code);
        if (!room) return conn.send({ t: 'error', message: `Raum "${code}" gibt es nicht.`, code: 'no_room' });
        if (this.memberOf.get(name) === code) return room.add(name, conn);
        if (room.playerCount >= MAX_PLAYERS) return conn.send({ t: 'error', message: 'Der Raum ist voll (16 Spieler).', code: 'full' });
        this.leaveRoom(name);
        this.memberOf.set(name, code);
        room.add(name, conn);
        return;
      }
      case 'leave':
        this.leaveRoom(name);
        conn.send({ t: 'menu' });
        return;
      case 'close': {
        const room = this.roomOf(name);
        if (!room) return conn.send({ t: 'menu' });
        if (room.host !== name) return conn.send({ t: 'error', message: 'Nur der Host kann den Raum löschen.' });
        this.closeRoom(room, name);
        return;
      }
      default:
        this.roomOf(name)?.handle(name, msg);
    }
  }

  forgetMembership(name: string, code: string): void {
    if (this.memberOf.get(name) === code) this.memberOf.delete(name);
  }

  private leaveRoom(name: string): void {
    const room = this.roomOf(name);
    this.memberOf.delete(name);
    if (!room) return;
    room.remove(name);
    if (room.playerCount === 0) this.deleteRoom(room);
  }

  /** Host löscht den Raum: alle Mitglieder zurück ins Menü, laufendes Spiel wird abgebrochen. */
  private closeRoom(room: Room, by: string): void {
    const notice = `${this.deps.displayName(by)} hat den Raum ${room.code} gelöscht.`;
    for (const n of room.members.keys()) {
      if (n === by) this.conns.get(n)?.send({ t: 'menu' });
      else this.conns.get(n)?.send({ t: 'menu', notice });
    }
    this.deleteRoom(room);
  }

  private roomOf(name: string): Room | undefined {
    const code = this.memberOf.get(name);
    return code ? this.rooms.get(code) : undefined;
  }

  private deleteRoom(room: Room): void {
    room.destroy();
    this.rooms.delete(room.code);
    for (const [n, c] of this.memberOf) if (c === room.code) this.memberOf.delete(n);
  }

  private newCode(): string {
    for (;;) {
      let code = '';
      for (let i = 0; i < 4; i++) code += CODE_ALPHABET[Math.floor(Math.random() * CODE_ALPHABET.length)];
      if (!this.rooms.has(code)) return code;
    }
  }

  private sweep(): void {
    const t = Date.now();
    for (const room of [...this.rooms.values()]) {
      room.sweep(t);
      if (room.playerCount === 0 || (room.emptySince !== null && t - room.emptySince > EMPTY_ROOM_TTL_MS)) this.deleteRoom(room);
    }
  }

  stats(): { rooms: number; connections: number } {
    return { rooms: this.rooms.size, connections: this.conns.size };
  }
}
