import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { loadContent, loadFlat, parsePackSource } from '../src/content/loader.ts';
import { NO_TOPIC, parseTopicInput, topicLabels, topicPath } from '../src/content/topics.ts';
import { applyChangeToFile } from '../src/content/edit.ts';
import { DEFAULT_MATCH_OPTIONS } from '../src/content/match.ts';
import { knownTopics, questionsFor } from '../src/server/room.ts';
import { packYaml, settings, tempContent } from './helpers.ts';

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
    });
    assert.deepEqual(res, { ok: true });
    assert.ok(readFileSync(file, 'utf8').includes('Alfa'));
    assert.deepEqual(loadContent(dir).questions.get('anna/q1')!.answers[0].aliases, ['Alfa']);
  } finally {
    rmSync(dir, { recursive: true });
  }
});

test('Auswahl: leer = allgemeiner Pool, Community nur mit includeCommunity', () => {
  const dir = tempContent({
    'general/a.yaml': packYaml('a', ['q1', 'q2']),
    'custom/anna/x.yaml': packYaml('x', ['q1']),
  });
  try {
    const store = loadContent(dir);
    assert.deepEqual(questionsFor(store, settings({ packs: [] })).map((q) => q.id).sort(), ['q1', 'q2']);
    assert.deepEqual(questionsFor(store, settings({ packs: [], includeCommunity: true })).map((q) => q.id).sort(), ['q1', 'q2']);
    assert.deepEqual(questionsFor(store, settings({ packs: ['anna/x'] })), [], 'Community aus: nicht dabei');
    assert.deepEqual(questionsFor(store, settings({ packs: ['anna/x'], includeCommunity: true })).map((q) => q.id), ['anna/q1']);
    assert.equal(questionsFor(store, settings({ packs: ['a', 'anna/x'], includeCommunity: true })).length, 3);
    assert.deepEqual(questionsFor(store, settings({ packs: ['a'], types: ['ordered'] })), []);
  } finally {
    rmSync(dir, { recursive: true });
  }
});

const withTopic = (pack: string, ids: string[], topic: string) => packYaml(pack, ids).replace(/^title: (.*)$/m, `title: $1\ntopic: ${topic}`);

test('Themen: Feld topic, Unterthemen, gleiche Schreibweise wird zusammengefasst', () => {
  const dir = tempContent({
    'general/erp.yaml': withTopic('erp', ['e1'], '[Semester 3, ERP]'),
    'general/kore.yaml': withTopic('kore', ['k1'], '[Semester 3, BWL, Kostenrechnung]'),
    'general/ohne.yaml': packYaml('ohne', ['o1']),
    'general/einzeln.yaml': withTopic('einzeln', ['z1'], 'Mathe'),
    'custom/anna/x.yaml': withTopic('x', ['x1'], '[semester 3, erp]'),
  });
  try {
    const store = loadContent(dir);
    assert.deepEqual(store.issues, []);
    assert.deepEqual(store.packs.get('kore')!.topic, ['Semester 3', 'BWL', 'Kostenrechnung']);
    assert.deepEqual(store.packs.get('einzeln')!.topic, ['Mathe']);
    assert.deepEqual(store.packs.get('ohne')!.topic, []);
    const labels = topicLabels(store.packs.values());
    assert.equal(labels.get('semester-3'), 'Semester 3', 'Schreibweise aus dem allgemeinen Pool');
    assert.deepEqual(topicPath(store.packs.get('anna/x')!, labels).map((t) => t.label), ['Semester 3', 'ERP']);
    assert.ok(knownTopics(store).has('semester-3/bwl/kostenrechnung'));
    assert.ok(knownTopics(store).has(NO_TOPIC));

    const ids = (s: Parameters<typeof questionsFor>[1]) => questionsFor(store, s).map((q) => q.id).sort();
    assert.deepEqual(ids(settings({ topics: ['semester-3'] })), ['e1', 'k1'], 'Thema schließt Unterthemen ein');
    assert.deepEqual(ids(settings({ topics: ['semester-3'], includeCommunity: true })), ['anna/x1', 'e1', 'k1']);
    assert.deepEqual(ids(settings({ topics: ['semester-3/bwl'], packs: ['erp'] })), ['e1', 'k1'], 'Thema und Paket kombiniert');
    assert.deepEqual(ids(settings({ topics: [NO_TOPIC] })), ['o1']);
  } finally {
    rmSync(dir, { recursive: true });
  }
});

test('Themen: ungültige Angaben werden mit Zeile gemeldet', () => {
  const tooDeep = parsePackSource(packYaml('a', ['q1']).replace('title: a', 'title: a\ntopic: [A, B, C, D, E]'), 'x.yaml');
  assert.match(tooDeep.issues[0].message, /höchstens 4 Ebenen/);
  assert.equal(tooDeep.issues[0].line, 3);
  const empty = parsePackSource(packYaml('a', ['q1']).replace('title: a', 'title: a\ntopic: ["!!"]'), 'x.yaml');
  assert.match(empty.issues[0].message, /Ungültiger Themenname/);
  assert.equal(parseTopicInput('Semester 3 / BWL › Kostenrechnung').join('|'), 'Semester 3|BWL|Kostenrechnung');
});
