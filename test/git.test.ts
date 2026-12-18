import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { commitFile, push, sync } from '../src/content/git.ts';

const g = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'init.defaultBranch=content', ...args], { cwd, encoding: 'utf8' }).trim();

/** Remote (bare) mit Branch "content" und zwei Clones: "server" und "lokal". */
function setup() {
  const root = mkdtempSync(join(tmpdir(), 'lern-party-git-'));
  const remote = join(root, 'remote.git');
  g(root, 'init', '--bare', '-q', remote);
  const seed = join(root, 'seed');
  g(root, 'clone', '-q', remote, seed);
  g(seed, 'checkout', '-q', '-b', 'content');
  writeFileSync(join(seed, 'a.yaml'), 'a: 1\n');
  writeFileSync(join(seed, 'b.yaml'), 'b: 1\n');
  g(seed, 'add', '.');
  g(seed, 'commit', '-qm', 'start');
  g(seed, 'push', '-q', 'origin', 'content');
  const server = join(root, 'server');
  const lokal = join(root, 'lokal');
  g(root, 'clone', '-q', '--single-branch', '--branch', 'content', remote, server);
  g(root, 'clone', '-q', '--single-branch', '--branch', 'content', remote, lokal);
  return { root, remote, server, lokal };
}

test('Admin-Commit wird gepusht, lokale Änderungen kommen per sync an', async () => {
  const { root, server, lokal } = setup();
  try {
    writeFileSync(join(server, 'a.yaml'), 'a: 2\n');
    assert.equal(await commitFile(server, join(server, 'a.yaml'), 'Alias', 'admin1'), null);
    assert.equal(await push(server), null);
    assert.equal(g(server, 'log', '-1', '--format=%an %s'), 'admin1 Alias');

    g(lokal, 'pull', '-q');
    assert.equal(readFileSync(join(lokal, 'a.yaml'), 'utf8'), 'a: 2\n');
    writeFileSync(join(lokal, 'c.yaml'), 'c: 1\n');
    g(lokal, 'add', '.');
    g(lokal, 'commit', '-qm', 'Neues Paket');
    g(lokal, 'push', '-q');

    const r = await sync(server, true);
    assert.equal(r.ok, true, r.error);
    assert.equal(r.pulled.length, 1);
    assert.match(r.pulled[0], /Neues Paket/);
    assert.equal(readFileSync(join(server, 'c.yaml'), 'utf8'), 'c: 1\n');
  } finally {
    rmSync(root, { recursive: true });
  }
});

test('Nicht gepushter Admin-Commit wird beim sync auf den Remote-Stand gesetzt und nachgepusht', async () => {
  const { root, server, lokal } = setup();
  try {
    writeFileSync(join(server, 'a.yaml'), 'a: 2\n');
    assert.equal(await commitFile(server, join(server, 'a.yaml'), 'Alias', 'admin1'), null); // Push "vergessen"

    writeFileSync(join(lokal, 'b.yaml'), 'b: 2\n');
    g(lokal, 'commit', '-qam', 'b geändert');
    g(lokal, 'push', '-q');

    const r = await sync(server, true);
    assert.equal(r.ok, true, r.error);
    assert.equal(r.pushed, 1);
    g(lokal, 'pull', '-q');
    assert.equal(readFileSync(join(lokal, 'a.yaml'), 'utf8'), 'a: 2\n');
    assert.equal(readFileSync(join(lokal, 'b.yaml'), 'utf8'), 'b: 2\n');
  } finally {
    rmSync(root, { recursive: true });
  }
});

test('Konflikt bricht ab und lässt den Server-Stand unverändert', async () => {
  const { root, server, lokal } = setup();
  try {
    writeFileSync(join(server, 'a.yaml'), 'a: server\n');
    await commitFile(server, join(server, 'a.yaml'), 'Server', 'admin1');
    writeFileSync(join(lokal, 'a.yaml'), 'a: lokal\n');
    g(lokal, 'commit', '-qam', 'Lokal');
    g(lokal, 'push', '-q');

    const r = await sync(server, true);
    assert.equal(r.ok, false);
    assert.match(r.error!, /Konflikt/);
    assert.equal(readFileSync(join(server, 'a.yaml'), 'utf8'), 'a: server\n');
    assert.equal(g(server, 'status', '--porcelain'), '');
  } finally {
    rmSync(root, { recursive: true });
  }
});
