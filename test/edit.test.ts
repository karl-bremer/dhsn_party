import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applyChangeToSource, setTopicInSource } from '../src/content/edit.ts';
import { parsePackSource } from '../src/content/loader.ts';

const src = `# Kommentar oben
pack: p
title: T
questions:
  - id: q1
    type: set
    prompt: Nenne etwas
    answers:
      # Kommentar in der Liste
      - { label: Kunde, aliases: [Debitor] }
      - Lieferant
      - { label: Material }
      - { label: Werk }
      - { label: Sachkonto }
`;

const answersOf = (s: string) => parsePackSource(s, 'x').pack!.questions[0].answers;

test('Alias zu bestehender Antwort, Kommentare bleiben', () => {
  const r = applyChangeToSource(src, { kind: 'alias', questionId: 'q1', answerId: 'kunde', alias: 'customer' });
  assert.ok('source' in r);
  assert.match(r.source, /# Kommentar oben/);
  assert.match(r.source, /# Kommentar in der Liste/);
  assert.deepEqual(answersOf(r.source)[0].aliases, ['Debitor', 'customer']);
});

test('Alias zu Kurzform-Antwort und zu Antwort ohne Aliase', () => {
  let r = applyChangeToSource(src, { kind: 'alias', questionId: 'q1', answerId: 'lieferant', alias: 'Kreditor' });
  assert.ok('source' in r);
  assert.deepEqual(answersOf(r.source)[1].aliases, ['Kreditor']);
  r = applyChangeToSource(r.source, { kind: 'alias', questionId: 'q1', answerId: 'material', alias: 'Artikel' });
  assert.ok('source' in r);
  assert.deepEqual(answersOf(r.source)[2].aliases, ['Artikel']);
});

test('Neue Antwort wird angehängt', () => {
  const r = applyChangeToSource(src, { kind: 'new_answer', questionId: 'q1', label: 'Geschäftspartner', optional: true, difficulty: 2 });
  assert.ok('source' in r);
  const a = answersOf(r.source);
  assert.equal(a.length, 6);
  assert.deepEqual({ label: a[5].label, optional: a[5].optional, difficulty: a[5].difficulty }, { label: 'Geschäftspartner', optional: true, difficulty: 2 });
  assert.match(r.source, /- \{ label: Geschäftspartner/);
});

test('Nur die geänderte Zeile ändert sich', () => {
  const r = applyChangeToSource(src, { kind: 'alias', questionId: 'q1', answerId: 'kunde', alias: 'Kunde, intern' });
  assert.ok('source' in r);
  const a = src.split('\n');
  const b = r.source.split('\n');
  assert.equal(a.length, b.length);
  const changed = b.filter((l, i) => l !== a[i]);
  assert.deepEqual(changed, ['      - { label: Kunde, aliases: [Debitor, "Kunde, intern"] }']);
  assert.deepEqual(answersOf(r.source)[0].aliases, ['Debitor', 'Kunde, intern']);
  const n = applyChangeToSource(src, { kind: 'new_answer', questionId: 'q1', label: 'Werk: Nord', optional: false, difficulty: 4 });
  assert.ok('source' in n);
  assert.equal(n.source.split('\n').length, a.length + 1);
  assert.equal(answersOf(n.source)[5].label, 'Werk: Nord');
});

test('Unbekannte Frage oder Antwort gibt Fehler', () => {
  assert.ok('error' in applyChangeToSource(src, { kind: 'alias', questionId: 'nope', answerId: 'kunde', alias: 'x' }));
  assert.ok('error' in applyChangeToSource(src, { kind: 'alias', questionId: 'q1', answerId: 'nope', alias: 'x' }));
});

test('Thema setzen: neue Zeile nach title, bestehendes Thema (auch mehrzeilig) wird ersetzt', () => {
  const a = setTopicInSource("# K\npack: x\ntitle: 'A: B'  # t\nquestions: []\n", ['Semester 3', 'ERP: Teil']);
  assert.deepEqual(a, { source: "# K\npack: x\ntitle: 'A: B'  # t\ntopic: [Semester 3, \"ERP: Teil\"]\nquestions: []\n" });
  const b = setTopicInSource('pack: x\ntitle: T\ntopic:\n  - Alt\n  - Zwei\nquestions: []\n', ['Neu']);
  assert.deepEqual(b, { source: 'pack: x\ntitle: T\ntopic: [Neu]\nquestions: []\n' });
  const c = setTopicInSource('pack: x\ntitle: T\ntopic: [Alt] # k\nquestions: []\n', ['Neu']);
  assert.deepEqual(c, { source: 'pack: x\ntitle: T\ntopic: [Neu] # k\nquestions: []\n' });
});
