import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join, relative } from 'node:path';
import { promisify } from 'node:util';

const exec = promisify(execFile);
const TIMEOUT_MS = 30_000;

async function git(repo: string, args: string[]): Promise<string> {
  const { stdout } = await exec('git', ['-C', repo, ...args], { timeout: TIMEOUT_MS, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } });
  return stdout.trim();
}

const message = (err: unknown) => {
  const e = err as { stderr?: string; message?: string };
  return (e.stderr?.trim() || e.message || String(err)).split('\n').slice(-3).join(' ');
};

export function isRepo(dir: string): boolean {
  return existsSync(join(dir, '.git'));
}

/** Committet genau eine Datei. Ein Fehler bricht nichts ab, die Datei ist ja schon gespeichert. */
export async function commitFile(repo: string, file: string, msg: string, author: string): Promise<string | null> {
  try {
    const rel = relative(repo, file);
    await git(repo, ['add', '--', rel]);
    await git(repo, ['-c', `user.name=${author}`, '-c', 'user.email=lern-party@localhost', 'commit', '-m', msg, '--', rel]);
    return null;
  } catch (err) {
    return `Commit fehlgeschlagen: ${message(err)}`;
  }
}

/** Pusht den aktuellen Branch zu seinem Upstream. */
export async function push(repo: string): Promise<string | null> {
  try {
    await git(repo, ['push', '--quiet', 'origin', 'HEAD']);
    return null;
  } catch (err) {
    return `Push fehlgeschlagen: ${message(err)}`;
  }
}

export interface SyncResult {
  ok: boolean;
  /** Neue Commits vom Remote (Kurzform). */
  pulled: string[];
  /** Lokale Commits, die (nach)gepusht wurden. */
  pushed: number;
  error?: string;
}

/**
 * Holt den Remote-Stand (rebase der lokalen Admin-Commits, falls vorhanden) und pusht noch nicht gepushte Commits.
 * Bei einem Konflikt wird der Rebase abgebrochen, der lokale Stand bleibt unverändert.
 */
export async function sync(repo: string, withPush: boolean): Promise<SyncResult> {
  if (!isRepo(repo)) return { ok: false, pulled: [], pushed: 0, error: `${repo} ist kein Git-Repository.` };
  let before: string;
  try {
    before = await git(repo, ['rev-parse', 'HEAD']);
    await git(repo, ['fetch', '--quiet', 'origin']);
  } catch (err) {
    return { ok: false, pulled: [], pushed: 0, error: `Fetch fehlgeschlagen: ${message(err)}` };
  }
  try {
    await git(repo, ['-c', 'user.name=lern-party', '-c', 'user.email=lern-party@localhost', 'rebase', '--autostash', '--quiet', '@{upstream}']);
  } catch (err) {
    await git(repo, ['rebase', '--abort']).catch(() => {});
    return { ok: false, pulled: [], pushed: 0, error: `Aktualisieren fehlgeschlagen (Konflikt?): ${message(err)}. Bitte auf dem Server von Hand auflösen.` };
  }
  const ahead = Number(await git(repo, ['rev-list', '--count', '@{upstream}..HEAD']).catch(() => '0'));
  const remoteNew = await git(repo, ['log', '--format=%h %an: %s', `${before}..@{upstream}`]).catch(() => '');
  let error: string | undefined;
  if (withPush && ahead > 0) error = (await push(repo)) ?? undefined;
  return { ok: !error, pulled: remoteNew ? remoteNew.split('\n') : [], pushed: error ? 0 : withPush ? ahead : 0, error };
}
