import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { loadContent, type ContentStore } from '../src/content/loader.ts';
import { loadConfig } from '../src/server/config.ts';
import { CustomContent, packSource } from '../src/server/custom.ts';
import { openMemoryDb, Serial } from '../src/server/db.ts';
import { recordSuggestion } from '../src/server/recorder.ts';
import { SuggestionService } from '../src/server/suggestions.ts';
import { packYaml, tempContent } from './helpers.ts';

function setup(files: Record<string, string> = {}, limits?: { maxBytes: number; maxPacksPerUser: number; uploadsPerHour: number }) {
  const dir = tempContent({ 'general/g.yaml': packYaml('g', ['g1']), ...files });
  const config = loadConfig({ CONTENT_DIR: dir } as NodeJS.ProcessEnv);
  const db = openMemoryDb();
  const serial = new Serial();
  let store: ContentStore = loadContent(dir);
  const reload = () => {
    store = loadContent(dir);
    custom.syncRows();
  };
  const custom = new CustomContent({ db, config, getStore: () => store, reload, serial, limits });
  custom.syncRows();
  const changed: string[] = [];
  const suggestions = new SuggestionService({
    db,
    config,
    getStore: () => store,
    reload,
    serial,
    log: () => {},
    afterChange: async ({ pack, actor }) => {
      changed.push(pack.id);
      custom.recordChange(pack, actor);
      return null;
    },
  });
  return { dir, db, custom, suggestions, store: () => store, changed, cleanup: () => rmSync(dir, { recursive: true }) };
}

test('Upload: neues Paket ist sofort mit Präfix spielbar, Datei liegt im Benutzerordner', async () => {
  const t = setup();
  try {
    const r = await t.custom.upload('anna', packYaml('mein-paket', ['q1', 'q2'], 'Mein Paket'), false);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal((r.body.pack as { id: string }).id, 'anna/mein-paket');
    assert.ok(existsSync(join(t.dir, 'custom', 'anna', 'mein-paket.yaml')));
    assert.ok(t.store().questions.has('anna/q1'));
    const mine = t.custom.mine('anna');
    assert.equal(mine.length, 1);
    assert.equal(mine[0].questions, 2);
    assert.deepEqual(t.custom.mine('ben'), []);
  } finally {
    t.cleanup();
  }
});

test('Upload: Fehler mit Zeilennummer, nichts wird gespeichert', async () => {
  const t = setup();
  try {
    const r = await t.custom.upload('anna', 'pack: x\ntitle: X\nquestions:\n  - id: q1\n    type: falsch\n    prompt: P\n    answers: [A]\n', false);
    assert.equal(r.status, 422);
    const issues = r.body.issues as { level: string; line?: number }[];
    assert.ok(issues.some((i) => i.level === 'error' && i.line === 5));
    assert.ok(!existsSync(join(t.dir, 'custom')));
    assert.equal((await t.custom.upload('anna', '', false)).status, 400);
  } finally {
    t.cleanup();
  }
});

test('Upload: gleiche ID fragt nach, Ersetzen behält Versionen', async () => {
  const t = setup();
  try {
    await t.custom.upload('anna', packYaml('p', ['q1'], 'Alt'), false);
    const again = await t.custom.upload('anna', packYaml('p', ['q1', 'q2'], 'Neu'), false);
    assert.equal(again.status, 409);
    assert.equal(again.body.exists, true);
    const replaced = await t.custom.upload('anna', packYaml('p', ['q1', 'q2'], 'Neu'), true);
    assert.equal(replaced.status, 200);
    assert.equal(replaced.body.replaced, true);
    assert.equal(t.store().packs.get('anna/p')!.title, 'Neu');
    const versions = t.db.prepare("SELECT action FROM pack_versions WHERE pack_id = 'anna/p' ORDER BY id").all() as { action: string }[];
    assert.deepEqual(versions.map((v) => v.action), ['upload', 'replace']);
    // anderer Nutzer mit gleicher Paket-ID: kein Konflikt
    assert.equal((await t.custom.upload('ben', packYaml('p', ['q1']), false)).status, 200);
  } finally {
    t.cleanup();
  }
});

test('Upload: Frage-ID aus anderem eigenen Paket wird abgelehnt', async () => {
  const t = setup();
  try {
    await t.custom.upload('anna', packYaml('a', ['q1']), false);
    const r = await t.custom.upload('anna', packYaml('b', ['q1']), false);
    assert.equal(r.status, 422);
    assert.match(JSON.stringify(r.body.issues), /q1/);
  } finally {
    t.cleanup();
  }
});

test('Upload: Limits für Größe, Paketanzahl und Uploads pro Stunde', async () => {
  const t = setup({}, { maxBytes: 2000, maxPacksPerUser: 2, uploadsPerHour: 3 });
  try {
    assert.equal((await t.custom.upload('anna', packYaml('x', ['q1']) + '#'.repeat(2000), false)).status, 413);
    assert.equal((await t.custom.upload('anna', packYaml('a', ['a1']), false)).status, 200);
    assert.equal((await t.custom.upload('anna', packYaml('b', ['b1']), false)).status, 200);
    assert.equal((await t.custom.upload('anna', packYaml('c', ['c1']), false)).status, 429, 'höchstens 2 Pakete');
    assert.equal((await t.custom.upload('anna', packYaml('a', ['a1']), true)).status, 200, 'Ersetzen geht trotz Paketlimit');
    assert.equal((await t.custom.upload('anna', packYaml('a', ['a1']), true)).status, 429, 'höchstens 3 Uploads pro Stunde');
  } finally {
    t.cleanup();
  }
});

test('Löschen: nur der Besitzer, danach nicht mehr spielbar, gleiche ID wieder hochladbar', async () => {
  const t = setup();
  try {
    await t.custom.upload('anna', packYaml('p', ['q1']), false);
    assert.equal((await t.custom.delete('ben', 'anna/p')).status, 404);
    assert.equal((await t.custom.delete('anna', 'p')).status, 404);
    assert.equal((await t.custom.delete('anna', 'anna/p')).status, 200);
    assert.ok(!t.store().packs.has('anna/p'));
    assert.ok(!existsSync(join(t.dir, 'custom', 'anna', 'p.yaml')));
    assert.deepEqual(t.custom.mine('anna'), []);
    assert.equal((await t.custom.upload('anna', packYaml('p', ['q1']), false)).status, 200);
    assert.equal(t.custom.mine('anna').length, 1);
  } finally {
    t.cleanup();
  }
});

test('Von Hand abgelegte Community-Dateien werden nachgetragen, Download für alle Pools', async () => {
  const t = setup({ 'custom/anna/hand.yaml': packYaml('hand', ['q1']) });
  try {
    assert.equal(t.custom.mine('anna')[0].id, 'anna/hand');
    assert.equal(packSource(t.store(), 'anna/hand')!.filename, 'hand.yaml');
    assert.match(packSource(t.store(), 'g')!.source, /pack: g/);
    assert.equal(packSource(t.store(), 'gibt-es-nicht'), null);
  } finally {
    t.cleanup();
  }
});

test('Vorschläge: Admins sehen den allgemeinen Pool, Besitzer nur ihre eigenen Pakete', async () => {
  const t = setup();
  try {
    await t.custom.upload('anna', packYaml('p', ['q1']), false);
    const add = (questionId: string, pack: string, raw: string) =>
      recordSuggestion(t.db, { gameId: 'g', questionId, pack, raw, normalized: raw.toLowerCase(), host: 'h', player: 'x' });
    add('g1', 'g', 'Foxtrot');
    add('anna/q1', 'anna/p', 'Golf');

    assert.deepEqual(t.suggestions.list('open', { kind: 'general' }).map((s) => s.raw), ['Foxtrot']);
    assert.deepEqual(t.suggestions.list('open', { kind: 'owner', owner: 'anna' }).map((s) => s.raw), ['Golf']);
    assert.deepEqual(t.suggestions.list('open', { kind: 'owner', owner: 'ben' }), []);
    assert.equal(t.suggestions.openCount({ kind: 'owner', owner: 'anna' }), 1);

    const golf = t.suggestions.list('open', { kind: 'owner', owner: 'anna' })[0];
    assert.equal((await t.suggestions.decide('ben', golf.id, { action: 'reject' }, { kind: 'owner', owner: 'ben' })).status, 404);
    assert.equal((await t.suggestions.decide('admin', golf.id, { action: 'reject' }, { kind: 'general' })).status, 404);

    const r = await t.suggestions.decide('anna', golf.id, { action: 'new_answer' }, { kind: 'owner', owner: 'anna' });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.deepEqual(t.changed, ['anna/p']);
    assert.match(readFileSync(join(t.dir, 'custom', 'anna', 'p.yaml'), 'utf8'), /Golf/);
    assert.ok(t.store().questions.get('anna/q1')!.answers.some((a) => a.label === 'Golf'));
    const v = t.db.prepare("SELECT action, by FROM pack_versions WHERE pack_id = 'anna/p' ORDER BY id DESC LIMIT 1").get() as { action: string; by: string };
    assert.deepEqual({ ...v }, { action: 'suggestion', by: 'anna' });
  } finally {
    t.cleanup();
  }
});

test('Upload mit Thema: wird in die Datei geschrieben, ungültiges Thema wird abgelehnt', async () => {
  const t = setup();
  try {
    const src = '# Mein Paket\n' + packYaml('p', ['q1'], 'Mein Paket');
    const r = await t.custom.upload('anna', src, false, 'Semester 3 / ERP');
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.deepEqual(t.store().packs.get('anna/p')!.topic, ['Semester 3', 'ERP']);
    const file = readFileSync(join(t.dir, 'custom', 'anna', 'p.yaml'), 'utf8');
    assert.match(file, /^# Mein Paket\npack: p\ntitle: Mein Paket\ntopic: \[Semester 3, ERP\]\nquestions:/);
    // Ersetzen ohne Thema: Thema aus der (neuen) Datei gilt
    assert.equal((await t.custom.upload('anna', packYaml('p', ['q1'], 'Mein Paket'), true)).status, 200);
    assert.deepEqual(t.store().packs.get('anna/p')!.topic, []);
    const bad = await t.custom.upload('anna', src, true, 'A / B / C / D / E');
    assert.equal(bad.status, 422);
    assert.match(String(bad.body.error), /Ebenen/);
  } finally {
    t.cleanup();
  }
});
