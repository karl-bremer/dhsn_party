import { resolve } from 'node:path';
import { DEFAULT_MATCH_OPTIONS, type MatchOptions } from '../content/match.ts';
import { DEFAULT_SETTINGS, type GameSettings } from '../game/settings.ts';

export interface Config {
  port: number;
  host: string;
  /** Gemeinsames Zugangspasswort. Leer = Server startet nicht (außer ALLOW_NO_PASSWORD=1). */
  accessPassword: string;
  dataDir: string;
  contentDir: string;
  /** Cookies nur über HTTPS senden. */
  secureCookies: boolean;
  /** Admin-Änderungen am allgemeinen Pool (content/general) automatisch per git committen. */
  contentGitCommit: boolean;
  /** Commits danach pushen (Branch "content"). */
  contentGitPush: boolean;
  match: MatchOptions;
  defaults: GameSettings;
}

const int = (v: string | undefined, d: number) => (v !== undefined && v !== '' && !Number.isNaN(Number(v)) ? Number(v) : d);
const bool = (v: string | undefined, d: boolean) => (v === undefined || v === '' ? d : ['1', 'true', 'yes', 'ja'].includes(v.toLowerCase()));

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  return {
    port: int(env.PORT, 3000),
    host: env.HOST || '0.0.0.0',
    accessPassword: env.ACCESS_PASSWORD ?? '',
    dataDir: resolve(env.DATA_DIR || 'data'),
    contentDir: resolve(env.CONTENT_DIR || 'content'),
    secureCookies: bool(env.SECURE_COOKIES, env.NODE_ENV === 'production'),
    contentGitCommit: bool(env.CONTENT_GIT_COMMIT, false),
    contentGitPush: bool(env.CONTENT_GIT_PUSH, false),
    match: {
      exactUpTo: int(env.MATCH_EXACT_UP_TO, DEFAULT_MATCH_OPTIONS.exactUpTo),
      twoErrorsFrom: int(env.MATCH_TWO_ERRORS_FROM, DEFAULT_MATCH_OPTIONS.twoErrorsFrom),
    },
    defaults: {
      ...DEFAULT_SETTINGS,
      fuseMinMs: int(env.DEFAULT_FUSE_MIN_MS, DEFAULT_SETTINGS.fuseMinMs),
      fuseMaxMs: int(env.DEFAULT_FUSE_MAX_MS, DEFAULT_SETTINGS.fuseMaxMs),
      minTurnMs: int(env.DEFAULT_MIN_TURN_MS, DEFAULT_SETTINGS.minTurnMs),
      startHearts: int(env.DEFAULT_START_HEARTS, DEFAULT_SETTINGS.startHearts),
      revealMs: int(env.DEFAULT_REVEAL_MS, DEFAULT_SETTINGS.revealMs),
    },
  };
}
