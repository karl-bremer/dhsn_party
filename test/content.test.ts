import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalize, slugify } from '../src/content/normalize.ts';
import { DEFAULT_MATCH_OPTIONS, findMatches } from '../src/content/match.ts';
import { parsePackSource } from '../src/content/loader.ts';
import { answer } from './helpers.ts';

test('normalize', () => {
  assert.equal(normalize('Rechnungs-Prüfung'), 'rechnungspruefung');
  assert.equal(normalize('  Purchase Order '), 'purchaseorder');
  assert.equal(normalize('Straße'), 'strasse');
  assert.equal(normalize('Café'), 'cafe');
  assert.equal(normalize('Prüfung'), 'pruefung', 'zerlegte Umlaute');
  assert.equal(normalize('P.O.'), 'po');
  assert.equal(slugify('Rechnungsprüfung (MIRO)'), 'rechnungspruefung-miro');
});

test('kurze Begriffe nur exakt, lange mit Tippfehlern', () => {
  const opts = DEFAULT_MATCH_OPTIONS;
  const a = [answer('Bestellung', { aliases: ['PO'] }), answer('Wareneingang', { aliases: ['GR'] })];
  assert.equal(findMatches('po', a, opts)[0].answer.label, 'Bestellung');
  assert.equal(findMatches('pq', a, opts).length, 0);
  assert.equal(findMatches('gl', a, opts).length, 0);
  assert.equal(findMatches('bestelung', a, opts)[0].answer.label, 'Bestellung');
  assert.equal(findMatches('wareneingagn', a, opts)[0].answer.label, 'Wareneingang');
  assert.equal(findMatches('bstlng', a, opts).length, 0);
});

test('ähnliche Fachbegriffe werden nicht verwechselt', () => {
  const opts = DEFAULT_MATCH_OPTIONS;
  const a = [answer('Lieferung'), answer('Einkaufsorganisation', { aliases: ['EKORG'] })];
  assert.equal(findMatches('lieferant', a, opts).length, 0, 'Lieferant ist nicht Lieferung');
  assert.equal(findMatches('vkorg', a, opts).length, 0, 'VKORG ist nicht EKORG');
  assert.equal(findMatches('liferung', a, opts)[0].answer.label, 'Lieferung');
});

const valid = `
pack: test-pack
title: Test
questions:
  - id: q1
    type: set
    prompt: Nenne etwas
    answers:
      - { label: Kunde, aliases: [Debitor] }
      - Lieferant
      - { label: Material, difficulty: 1 }
      - { label: Werk }
      - { label: Sachkonto, optional: true }
`;

test('Loader liest gültiges Paket', () => {
  const { pack, issues } = parsePackSource(valid, 'x.yaml');
  assert.deepEqual(issues.filter((i) => i.level === 'error'), []);
  assert.equal(pack!.questions[0].answers.length, 5);
  assert.equal(pack!.questions[0].answers[1].id, 'lieferant');
  assert.equal(pack!.questions[0].answers[4].optional, true);
  assert.equal(pack!.questions[0].answers[0].difficulty, 3);
});

test('Loader meldet Fehler mit Zeilennummer', () => {
  const src = valid.replace('difficulty: 1', 'difficulty: 9').replace('type: set', 'type: sett').replace('    prompt:', '    promt: x\n    prompt:');
  const { pack, issues } = parsePackSource(src, 'x.yaml');
  assert.equal(pack, undefined);
  const msgs = issues.map((i) => `${i.line}: ${i.message}`).join('\n');
  assert.match(msgs, /type/);
  assert.match(msgs, /unbekanntes Feld "promt"/);
  assert.ok(issues.every((i) => typeof i.line === 'number'), msgs);
});

test('Loader erkennt gleiche Schreibweise in zwei Antworten und optional bei ordered', () => {
  const src = valid.replace('aliases: [Debitor]', 'aliases: [Debitor, Werk]');
  assert.match(parsePackSource(src, 'x').issues.map((i) => i.message).join(), /dieselbe Schreibweise/);
  const ord = valid.replace('type: set', 'type: ordered');
  assert.match(parsePackSource(ord, 'x').issues.map((i) => i.message).join(), /keine optionalen Schritte/);
});

test('Loader meldet YAML-Syntaxfehler', () => {
  const { pack, issues } = parsePackSource('pack: a\nquestions: [\n', 'x');
  assert.equal(pack, undefined);
  assert.match(issues[0].message, /YAML/);
});
