import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Game, type GameEvent } from '../src/game/game.ts';
import { DEFAULT_MATCH_OPTIONS } from '../src/content/match.ts';
import type { Question } from '../src/content/types.ts';
import { FakeClock, answer, orderedQuestion, setQuestion, settings } from './helpers.ts';
import type { GameSettings } from '../src/game/settings.ts';

function setup(opts: { players?: string[]; questions?: Question[]; settings?: Partial<GameSettings> } = {}) {
  const clock = new FakeClock();
  const events: GameEvent[] = [];
  const game = new Game({
    players: opts.players ?? ['anna', 'ben', 'cem'],
    questions: opts.questions ?? [setQuestion('q1', ['Kunde', 'Lieferant', 'Material', 'Sachkonto', 'Werk'])],
    settings: settings(opts.settings),
    match: DEFAULT_MATCH_OPTIONS,
    clock,
    rng: () => 0.999999, // Mischen ohne Vertauschen, Reihenfolge wie übergeben
    onEvent: (e) => events.push(e),
  });
  game.start();
  return { game, clock, events, of: <T extends GameEvent['type']>(t: T) => events.filter((e) => e.type === t) as Extract<GameEvent, { type: T }>[] };
}

const hearts = (g: Game) => Object.fromEntries(g.players.map((p) => [p.name, p.hearts]));

test('richtige Antwort gibt weiter, falsche und doppelte nicht', () => {
  const { game } = setup();
  assert.equal(game.holderName, 'anna');
  assert.equal(game.submit('ben', 'Kunde'), null, 'nicht dran');
  assert.equal(game.submit('anna', 'Liferant'), 'correct', 'Tippfehler toleriert');
  assert.equal(game.holderName, 'ben');
  assert.equal(game.submit('ben', 'lieferant'), 'duplicate');
  assert.equal(game.submit('ben', 'Banane'), 'wrong');
  assert.equal(game.holderName, 'ben', 'bleibt dran');
  assert.equal(game.submit('ben', 'Kunde'), 'correct');
  assert.equal(game.holderName, 'cem');
  assert.equal(game.submit('cem', 'material'), 'correct');
  assert.equal(game.holderName, 'anna', 'nach dem letzten wieder der erste');
});

test('Frage endet, sobald alle nicht optionalen Antworten genannt sind', () => {
  const q = setQuestion('q1', ['Kunde', 'Lieferant', answer('Werk', { optional: true })]);
  const { game, of } = setup({ questions: [q, setQuestion('q2', ['A1', 'B1'])] });
  game.submit('anna', 'Kunde');
  game.submit('ben', 'Lieferant');
  assert.equal(game.phase, 'reveal');
  assert.equal(of('question_end')[0].reason, 'complete');
  const reveal = game.view().reveal!;
  assert.equal(reveal.answers.find((a) => a.label === 'Werk')!.by, undefined);
  assert.equal(reveal.answers.find((a) => a.label === 'Kunde')!.by, 'anna');
});

test('Restzeit wird vererbt, mindestens minTurnMs', () => {
  const { game, clock, of } = setup();
  clock.advance(15_000); // 5 s Rest
  game.submit('anna', 'Kunde'); // ben bekommt 8 s (Minimum)
  clock.advance(7_999);
  assert.equal(of('explode').length, 0);
  clock.advance(1);
  assert.equal(of('explode').length, 1);
  assert.equal(of('explode')[0].player, 'ben');
});

test('Restzeit über dem Minimum wird übernommen', () => {
  const { game, clock, of } = setup({ settings: { explosionsPerQuestion: 0 } });
  clock.advance(2_000); // 18 s Rest
  game.submit('anna', 'Kunde');
  clock.advance(17_999);
  assert.equal(of('explode').length, 0);
  clock.advance(1);
  assert.equal(of('explode')[0].player, 'ben');
});

test('Platzer-Limit 1: Nachlauf mit N-1 Zügen, dann Auflösung', () => {
  const { game, clock, of } = setup({ players: ['anna', 'ben', 'cem', 'dora'] });
  clock.advance(20_000); // platzt bei anna
  assert.deepEqual(hearts(game), { anna: 2, ben: 3, cem: 3, dora: 3 });
  assert.deepEqual(of('tail_start')[0].pending.sort(), ['ben', 'cem', 'dora']);
  assert.equal(game.holderName, 'ben');
  game.submit('ben', 'Kunde');
  game.submit('cem', 'Lieferant');
  assert.equal(game.phase, 'question');
  game.submit('dora', 'Material');
  assert.equal(game.phase, 'reveal', 'nach dora ist jeder andere einmal dran gewesen');
  assert.equal(of('question_end')[0].reason, 'explosions');
});

test('Platzer im Nachlauf: Herz weg, Nachlauf läuft unverändert weiter', () => {
  const { game, clock, of } = setup({ players: ['anna', 'ben', 'cem'] });
  clock.advance(20_000); // anna platzt, Nachlauf: ben, cem
  clock.advance(20_000); // ben platzt im Nachlauf
  assert.equal(of('explode')[1].inTail, true);
  assert.deepEqual(hearts(game), { anna: 2, ben: 2, cem: 3 });
  assert.equal(game.holderName, 'cem');
  assert.equal(game.phase, 'question');
  game.submit('cem', 'Kunde');
  assert.equal(game.phase, 'reveal');
});

test('ohne Platzer geht es unbegrenzt im Kreis', () => {
  const answers = Array.from({ length: 12 }, (_, i) => `Antwort${String.fromCharCode(65 + i)}x`);
  const { game } = setup({ questions: [setQuestion('q1', answers)] });
  const order: string[] = [];
  for (const a of answers.slice(0, 7)) {
    order.push(game.holderName!);
    assert.equal(game.submit(game.holderName!, a), 'correct');
  }
  assert.deepEqual(order, ['anna', 'ben', 'cem', 'anna', 'ben', 'cem', 'anna']);
});

test('nächste Frage startet beim Spieler nach dem letzten Halter', () => {
  const q1 = setQuestion('q1', ['Kunde', 'Lieferant']);
  const q2 = setQuestion('q2', ['Werk1', 'Werk2']);
  const { game, clock } = setup({ questions: [q1, q2] });
  game.submit('anna', 'Kunde');
  game.submit('ben', 'Lieferant'); // ben war letzter Halter
  clock.advance(5_000); // Auflösung vorbei
  assert.equal(game.phase, 'question');
  assert.equal(game.holderName, 'cem');
});

test('nach Platzer beginnt die nächste Frage beim Spieler nach dem letzten Halter', () => {
  const { game, clock } = setup({ players: ['anna', 'ben', 'cem'], questions: [setQuestion('q1', ['A1x', 'B1x', 'C1x', 'D1x', 'E1x']), setQuestion('q2', ['F1x', 'G1x'])] });
  clock.advance(20_000); // anna platzt, Nachlauf ben, cem
  game.submit('ben', 'A1x');
  game.submit('cem', 'B1x'); // Ende, letzter Halter cem
  clock.advance(5_000);
  assert.equal(game.holderName, 'anna');
});

test('ausgeschiedene Spieler werden übersprungen, letzter Überlebender gewinnt', () => {
  const { game, clock, of } = setup({ players: ['anna', 'ben', 'cem'], settings: { startHearts: 1, explosionsPerQuestion: 0 } });
  clock.advance(20_000); // anna raus
  assert.equal(game.players[0].alive, false);
  assert.equal(game.holderName, 'ben');
  game.submit('ben', 'Kunde');
  assert.equal(game.holderName, 'cem');
  game.submit('cem', 'Werk');
  assert.equal(game.holderName, 'ben', 'anna wird übersprungen');
  clock.advance(20_000); // ben raus -> nur noch cem
  assert.equal(game.phase, 'ended');
  assert.equal(game.winner, 'cem');
  assert.equal(of('game_end')[0].winner, 'cem');
  assert.ok(game.view().reveal, 'Auflösung der laufenden Frage wird gezeigt');
});

test('ordered: nur der nächste Schritt zählt, außer der Reihe ist nur Rückmeldung', () => {
  const q = orderedQuestion('p2p', ['Bedarfsanforderung', 'Bestellung', 'Wareneingang', 'Rechnungspruefung', 'Zahlung']);
  const { game, of } = setup({ questions: [q] });
  assert.equal(game.submit('anna', 'Wareneingang'), 'out_of_order');
  assert.equal(game.holderName, 'anna');
  assert.equal(game.submit('anna', 'bedarfsanforderung'), 'correct');
  assert.equal(game.submit('ben', 'Bedarfsanforderung'), 'duplicate');
  assert.equal(game.submit('ben', 'Bestellung'), 'correct');
  assert.equal(game.submit('cem', 'Rechnungsprüfung'), 'out_of_order');
  assert.equal(game.submit('cem', 'Wareneingang'), 'correct');
  game.submit('anna', 'Rechnungsprüfung');
  game.submit('ben', 'Zahlung');
  assert.equal(game.phase, 'reveal');
  assert.deepEqual(of('question_end')[0].named, ['bedarfsanforderung', 'bestellung', 'wareneingang', 'rechnungspruefung', 'zahlung']);
});

test('"Zählt doch" bei set: Eingabe zählt, geht weiter, gilt danach als Duplikat', () => {
  const { game, of } = setup();
  assert.equal(game.submit('anna', 'Geschäftspartner'), 'wrong');
  assert.equal(game.view().rejected!.raw, 'Geschäftspartner');
  assert.equal(game.acceptRejected(), true);
  assert.equal(game.holderName, 'ben');
  assert.equal(of('accepted')[0].normalized, 'geschaeftspartner');
  assert.equal(game.submit('ben', 'Geschaeftspartner'), 'duplicate');
  assert.equal(game.acceptRejected(), false, 'Duplikate können nicht angenommen werden');
});

test('"Zählt doch" bei ordered zählt als aktueller Schritt', () => {
  const q = orderedQuestion('o', ['Eins1', 'Zwei2', 'Drei3']);
  const { game, of } = setup({ questions: [q] });
  game.submit('anna', 'Erstens');
  assert.equal(game.acceptRejected(), true);
  assert.equal(of('accepted')[0].stepAnswerId, 'eins1');
  assert.equal(game.submit('ben', 'Zwei2'), 'correct');
});

test('"Zählt doch" ist nach Zugwechsel nicht mehr möglich', () => {
  const { game, clock } = setup();
  game.submit('anna', 'Quatsch');
  clock.advance(20_000);
  assert.equal(game.acceptRejected(), false);
});

test('Pause nach der Runde und Weiter', () => {
  const q1 = setQuestion('q1', ['Kunde', 'Lieferant']);
  const q2 = setQuestion('q2', ['A1x', 'B1x']);
  const { game, clock } = setup({ questions: [q1, q2] });
  game.setPauseRequested(true);
  game.submit('anna', 'Kunde');
  game.submit('ben', 'Lieferant');
  clock.advance(5_000);
  assert.equal(game.phase, 'paused');
  clock.advance(60_000);
  assert.equal(game.phase, 'paused');
  game.resume();
  assert.equal(game.phase, 'question');
  game.submit('cem', 'A1x');
  game.submit('anna', 'B1x');
  clock.advance(5_000);
  assert.equal(game.phase, 'question', 'Pause gilt nur einmal');
});

test('Spieler verlässt das Spiel: wird übersprungen, Halter gibt weiter', () => {
  const { game, of } = setup();
  game.leave('anna');
  assert.equal(game.holderName, 'ben');
  game.submit('ben', 'Kunde');
  game.submit('cem', 'Werk');
  assert.equal(game.holderName, 'ben');
  game.leave('cem');
  assert.equal(game.phase, 'ended');
  assert.equal(of('game_end')[0].winner, 'ben');
});

test('Verlassen im Nachlauf beendet die Frage, wenn niemand mehr offen ist', () => {
  const { game, clock } = setup({ players: ['anna', 'ben', 'cem', 'dora'] });
  clock.advance(20_000); // anna platzt, Nachlauf ben, cem, dora
  game.submit('ben', 'Kunde');
  game.submit('cem', 'Werk');
  game.leave('dora');
  assert.equal(game.phase, 'reveal');
});

test('Ansicht verrät keine offenen Antworten und keine Zündzeit', () => {
  const { game } = setup();
  game.submit('anna', 'Kunde');
  const json = JSON.stringify(game.view());
  assert.ok(json.includes('Kunde'));
  assert.ok(!json.includes('Lieferant'));
  assert.ok(!json.includes('20000'));
  assert.ok(!json.includes('fuse'));
});

test('Fragen werden ohne Wiederholung gezogen und danach neu gemischt', () => {
  const qs = ['a', 'b', 'c'].map((id) => setQuestion(id, [`${id}1x`, `${id}2x`]));
  const { game, clock, of } = setup({ questions: qs, players: ['anna', 'ben'] });
  for (let i = 0; i < 3; i++) {
    const q = of('question_start')[i].question;
    game.submit(game.holderName!, `${q.id}1x`);
    game.submit(game.holderName!, `${q.id}2x`);
    clock.advance(5_000);
  }
  const firstRound = of('question_start').slice(0, 3).map((e) => e.question.id).sort();
  assert.deepEqual(firstRound, ['a', 'b', 'c']);
  assert.equal(of('question_start').length, 4);
});
