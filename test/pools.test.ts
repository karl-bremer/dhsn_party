import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadContent, loadFlat } from '../src/content/loader.ts';
import { applyChangeToFile } from '../src/content/edit.ts';
import { DEFAULT_MATCH_OPTIONS } from '../src/content/match.ts';
import { questionsFor } from '../src/server/room.ts';
import { settings } from './helpers.ts';

export function packYaml(pack: string, questionIds: string[], title = pack): string {
  const qs = questionIds
    .map(
      (id) => `  - id: ${id}
    type: set
    prompt: Frage ${id}
    answers: [Alpha, Bravo, Charlie, Delta, Echo]`,
    )
    .join('\n');
  return `pack: ${pack}\ntitle: ${title}\nquestions:\n${qs}\n`;
}

export function tempContent(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), 'lern-party-'));
  for (const [rel, src] of Object.entries(files)) {
    const p = join(dir, rel);
    mkdirSync(join(p, '..'), { recursive: true });
    writeFileSync(p, src);
  }
  return dir;
}

test('Pools: allgemein ohne Präfix, Community mit Besitzer-Präfix', () => {
  const dir = tempContent({
    'general/erp.yaml': packYaml('erp', ['q1', 'q2']),
    'custom/anna/erp.yaml': packYaml('erp', ['q1']),
    'custom/ben/mein-paket.yaml': packYaml('mein-paket', ['q1']),
  });
  try {
    const store = loadContent(dir);
    assert.deepEqual(store.issues, []);
    assert.deepEqual([...store.packs.keys()].sort(), ['anna/erp', 'ben/mein-paket', 'erp']);
    const general = store.packs.get('erp')!;
    assert.equal(general.pool, 'general');
    assert.equal(general.owner, undefined);
    const anna = store.packs.get('anna/erp')!;
    assert.equal(anna.pool, 'custom');
    assert.equal(anna.owner, 'anna');
    assert.equal(anna.localId, 'erp');
    assert.equal(anna.questions[0].id, 'anna/q1');
    assert.equal(anna.questions[0].localId, 'q1');
    assert.equal(anna.questions[0].pack, 'anna/erp');
    assert.ok(store.questions.has('q1') && store.questions.has('anna/q1') && store.questions.has('ben/q1'));
  } finally {
    rmSync(dir, { recursive: true });
  }
});

test('Pools: Kollision nur innerhalb eines Besitzers, Fehler bleiben auf die Datei beschränkt', () => {
  const dir = tempContent({
    'general/a.yaml': packYaml('a', ['q1']),
    'custom/anna/x.yaml': packYaml('x', ['q1']),
    'custom/anna/y.yaml': packYaml('y', ['q1']), // gleiche Frage-ID wie x bei anna
    'custom/anna/kaputt.yaml': 'pack: kaputt\ntitle: K\nquestions: [',
    'custom/ben/x.yaml': packYaml('x', ['q1']),
  });
  try {
    const store = loadContent(dir);
    assert.deepEqual([...store.packs.keys()].sort(), ['a', 'anna/x', 'ben/x']);
    const errors = store.issues.filter((i) => i.level === 'error');
    assert.equal(errors.length, 2);
    assert.ok(errors.some((e) => e.file === join('custom', 'anna', 'y.yaml') && e.message.includes('"q1"')));
    assert.ok(errors.some((e) => e.file === join('custom', 'anna', 'kaputt.yaml')));
  } finally {
    rmSync(dir, { recursive: true });
  }
});

test('Pools: lose Dateien und ungültige Benutzerordner werden gemeldet, aber nicht geladen', () => {
  const dir = tempContent({
    'alt.yaml': packYaml('alt', ['q1']),
    'custom/Ungültig!/x.yaml': packYaml('x', ['q1']),
  });
  try {
    const store = loadContent(dir);
    assert.equal(store.packs.size, 0);
    assert.ok(store.issues.some((i) => i.level === 'warning' && i.message.includes('alt.yaml')));
    assert.ok(store.issues.some((i) => i.level === 'error' && i.message.includes('Benutzerordner')));
  } finally {
    rmSync(dir, { recursive: true });
  }
});

test('loadFlat lädt einen Ordner als allgemeinen Pool', () => {
  const dir = tempContent({ 'a.yaml': packYaml('a', ['q1']), 'sub/b.yaml': packYaml('b', ['q2']) });
  try {
    const store = loadFlat(dir);
    assert.deepEqual([...store.packs.keys()].sort(), ['a', 'b']);
    assert.ok([...store.packs.values()].every((p) => p.pool === 'general'));
  } finally {
    rmSync(dir, { recursive: true });
  }
});

test('Admin-Änderung an Community-Paket nutzt die lokale Frage-ID', async () => {
  const dir = tempContent({ 'custom/anna/x.yaml': packYaml('x', ['q1']) });
  try {
    const q = loadContent(dir).questions.get('anna/q1')!;
    const file = join(dir, 'custom', 'anna', 'x.yaml');
    const res = await applyChangeToFile(file, { kind: 'alias', questionId: q.localId, answerId: 'alpha', alias: 'Alfa' }, {
      contentDir: dir,
      matchOpts: DEFAULT_MATCH_OPTIONS,
      gitCommit: false,
      commitMessage: '',
      author: 'anna',
    });
    assert.deepEqual(res, { ok: true });
    assert.ok(readFileSync(file, 'utf8').includes('Alfa'));
    assert.deepEqual(loadContent(dir).questions.get('anna/q1')!.answers[0].aliases, ['Alfa']);
  } finally {
    rmSync(dir, { recursive: true });
  }
});

test('"Alle Pakete" heißt nur allgemeiner Pool, Community-Pakete nur bei gezielter Auswahl', () => {
  const dir = tempContent({
    'general/a.yaml': packYaml('a', ['q1', 'q2']),
    'custom/anna/x.yaml': packYaml('x', ['q1']),
  });
  try {
    const store = loadContent(dir);
    assert.deepEqual(questionsFor(store, settings({ packs: [] })).map((q) => q.id).sort(), ['q1', 'q2']);
    assert.deepEqual(questionsFor(store, settings({ packs: ['anna/x'] })).map((q) => q.id), ['anna/q1']);
    assert.deepEqual(questionsFor(store, settings({ packs: ['a', 'anna/x'] })).length, 3);
    assert.deepEqual(questionsFor(store, settings({ packs: ['a'], types: ['ordered'] })), []);
  } finally {
    rmSync(dir, { recursive: true });
  }
});
