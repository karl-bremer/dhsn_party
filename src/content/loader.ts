import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { LineCounter, parseDocument } from 'yaml';
import { DEFAULT_MATCH_OPTIONS, answerForms, matchDistance, type MatchOptions } from './match.ts';
import { normalize, slugify } from './normalize.ts';
import { topicError } from './topics.ts';
import { QUESTION_TYPES, type Answer, type Pack, type Pool, type Question, type QuestionType } from './types.ts';

export interface Issue {
  level: 'error' | 'warning';
  file: string;
  line?: number;
  message: string;
}

export interface ContentStore {
  packs: Map<string, Pack>;
  questions: Map<string, Question>;
  issues: Issue[];
}

const PACK_KEYS = new Set(['pack', 'title', 'topic', 'questions']);
const QUESTION_KEYS = new Set(['id', 'type', 'prompt', 'answers', 'explanation', 'source', 'tags']);
const ANSWER_KEYS = new Set(['id', 'label', 'aliases', 'difficulty', 'optional']);

export const DEFAULT_DIFFICULTY = 3;
const MIN_SET_ANSWERS = 5;
const MAX_ORDERED_STEPS = 12;

export function questionHash(q: Pick<Question, 'type' | 'prompt' | 'answers'>): string {
  const payload = JSON.stringify({
    type: q.type,
    prompt: q.prompt,
    answers: q.answers.map((a) => [a.id, a.label, a.aliases, a.optional]),
  });
  return createHash('sha1').update(payload).digest('hex').slice(0, 12);
}

/** Listet alle YAML-Dateien unterhalb von dir (rekursiv, sortiert). */
export function listContentFiles(dir: string): string[] {
  const out: string[] = [];
  const walk = (d: string) => {
    for (const name of readdirSync(d).sort()) {
      if (name.startsWith('.') || name === 'node_modules') continue;
      const p = join(d, name);
      if (statSync(p).isDirectory()) walk(p);
      else if (/\.ya?ml$/i.test(name)) out.push(p);
    }
  };
  walk(dir);
  return out;
}

interface ParsedFile {
  pack?: Pack;
  issues: Issue[];
}

/**
 * Parst und prüft eine einzelne Paketdatei.
 * Eine Datei mit Fehlern liefert kein Paket (Warnungen sind erlaubt).
 */
export function parsePackSource(
  source: string,
  file: string,
  displayName = file,
  matchOpts: MatchOptions = DEFAULT_MATCH_OPTIONS,
): ParsedFile {
  const issues: Issue[] = [];
  const lc = new LineCounter();
  const doc = parseDocument(source, { lineCounter: lc, prettyErrors: false });
  const err = (message: string, line?: number) => issues.push({ level: 'error', file: displayName, line, message });
  const warn = (message: string, line?: number) => issues.push({ level: 'warning', file: displayName, line, message });

  for (const e of doc.errors) err(`YAML-Syntaxfehler: ${e.message.split('\n')[0]}`, lc.linePos(e.pos[0]).line);
  if (doc.errors.length) return { issues };

  const lineAt = (path: (string | number)[]): number | undefined => {
    const node = doc.getIn(path, true) as { range?: [number, number, number] } | undefined;
    return node?.range ? lc.linePos(node.range[0]).line : undefined;
  };

  const root = doc.toJS() as unknown;
  if (!root || typeof root !== 'object' || Array.isArray(root)) {
    err('Die Datei muss ein Objekt mit "pack", "title" und "questions" enthalten.', 1);
    return { issues };
  }
  const r = root as Record<string, unknown>;
  for (const k of Object.keys(r)) if (!PACK_KEYS.has(k)) err(`Unbekanntes Feld "${k}" (erlaubt: ${[...PACK_KEYS].join(', ')}).`, lineAt([k]));

  const packId = r.pack;
  if (typeof packId !== 'string' || !/^[a-z0-9][a-z0-9-]*$/.test(packId)) {
    err('"pack" fehlt oder ist ungültig (nur Kleinbuchstaben, Ziffern und Bindestriche, z. B. "erp-grundlagen").', lineAt(['pack']) ?? 1);
  }
  const title = r.title;
  if (typeof title !== 'string' || !title.trim()) err('"title" fehlt.', lineAt(['title']) ?? 1);

  let topic: string[] = [];
  if (r.topic !== undefined && r.topic !== null) {
    // Ein einzelner Name ist auch erlaubt: topic: ERP
    const raw = typeof r.topic === 'string' ? [r.topic] : r.topic;
    const e = topicError(raw);
    if (e) err(e, lineAt(['topic']));
    else topic = (raw as unknown[]).map((t) => String(t).trim());
  }

  const rawQuestions = r.questions;
  if (!Array.isArray(rawQuestions) || rawQuestions.length === 0) {
    err('"questions" fehlt oder ist leer.', lineAt(['questions']) ?? 1);
    return { issues };
  }

  const questions: Question[] = [];
  const seenIds = new Map<string, number | undefined>();

  rawQuestions.forEach((rq: unknown, qi: number) => {
    const qPath = ['questions', qi];
    const qLine = lineAt(qPath);
    if (!rq || typeof rq !== 'object' || Array.isArray(rq)) {
      err(`Frage ${qi + 1}: muss ein Objekt sein.`, qLine);
      return;
    }
    const q = rq as Record<string, unknown>;
    const label = typeof q.id === 'string' ? `Frage "${q.id}"` : `Frage ${qi + 1}`;
    for (const k of Object.keys(q)) {
      if (!QUESTION_KEYS.has(k)) err(`${label}: unbekanntes Feld "${k}" (erlaubt: ${[...QUESTION_KEYS].join(', ')}).`, lineAt([...qPath, k]));
    }

    let ok = true;
    const id = q.id;
    if (typeof id !== 'string' || !/^[a-z0-9][a-z0-9-]*$/.test(id)) {
      err(`${label}: "id" fehlt oder ist ungültig (nur Kleinbuchstaben, Ziffern und Bindestriche).`, lineAt([...qPath, 'id']) ?? qLine);
      ok = false;
    } else if (seenIds.has(id)) {
      err(`${label}: doppelte id (schon in Zeile ${seenIds.get(id)}).`, lineAt([...qPath, 'id']));
      ok = false;
    } else {
      seenIds.set(id, lineAt([...qPath, 'id']));
    }

    const type = q.type;
    if (typeof type !== 'string' || !QUESTION_TYPES.includes(type as QuestionType)) {
      err(`${label}: "type" muss eines von ${QUESTION_TYPES.join(', ')} sein.`, lineAt([...qPath, 'type']) ?? qLine);
      ok = false;
    }
    const prompt = q.prompt;
    if (typeof prompt !== 'string' || !prompt.trim()) {
      err(`${label}: "prompt" fehlt.`, lineAt([...qPath, 'prompt']) ?? qLine);
      ok = false;
    }
    for (const f of ['explanation', 'source'] as const) {
      if (q[f] !== undefined && typeof q[f] !== 'string') err(`${label}: "${f}" muss Text sein.`, lineAt([...qPath, f]));
    }
    let tags: string[] = [];
    if (q.tags !== undefined) {
      if (!Array.isArray(q.tags) || q.tags.some((t) => typeof t !== 'string')) err(`${label}: "tags" muss eine Liste von Texten sein.`, lineAt([...qPath, 'tags']));
      else tags = q.tags as string[];
    }

    const rawAnswers = q.answers;
    if (!Array.isArray(rawAnswers) || rawAnswers.length === 0) {
      err(`${label}: "answers" fehlt oder ist leer.`, lineAt([...qPath, 'answers']) ?? qLine);
      return;
    }

    const answers: Answer[] = [];
    const answerIds = new Set<string>();
    rawAnswers.forEach((ra: unknown, ai: number) => {
      const aPath = [...qPath, 'answers', ai];
      const aLine = lineAt(aPath);
      const aLabel = `${label}, Antwort ${ai + 1}`;
      if (typeof ra === 'string') ra = { label: ra };
      if (!ra || typeof ra !== 'object' || Array.isArray(ra)) {
        err(`${aLabel}: muss ein Objekt mit "label" sein.`, aLine);
        ok = false;
        return;
      }
      const a = ra as Record<string, unknown>;
      for (const k of Object.keys(a)) {
        if (!ANSWER_KEYS.has(k)) err(`${aLabel}: unbekanntes Feld "${k}" (erlaubt: ${[...ANSWER_KEYS].join(', ')}).`, aLine);
      }
      if (typeof a.label !== 'string' || !a.label.trim()) {
        err(`${aLabel}: "label" fehlt.`, aLine);
        ok = false;
        return;
      }
      const aid = a.id === undefined ? slugify(a.label) : a.id;
      if (typeof aid !== 'string' || !aid) {
        err(`${aLabel}: "id" ist ungültig.`, aLine);
        ok = false;
        return;
      }
      if (answerIds.has(aid)) {
        err(`${aLabel}: doppelte Antwort-id "${aid}" (ggf. "id" explizit setzen).`, aLine);
        ok = false;
      }
      answerIds.add(aid);

      let aliases: string[] = [];
      if (a.aliases !== undefined) {
        if (!Array.isArray(a.aliases)) {
          err(`${aLabel}: "aliases" muss eine Liste sein.`, aLine);
          ok = false;
        } else {
          aliases = a.aliases.map((x) => String(x));
        }
      }
      let difficulty = DEFAULT_DIFFICULTY;
      if (a.difficulty !== undefined) {
        if (typeof a.difficulty !== 'number' || !Number.isInteger(a.difficulty) || a.difficulty < 1 || a.difficulty > 5) {
          err(`${aLabel}: "difficulty" muss eine ganze Zahl von 1 bis 5 sein.`, aLine);
          ok = false;
        } else difficulty = a.difficulty;
      }
      let optional = false;
      if (a.optional !== undefined) {
        if (typeof a.optional !== 'boolean') {
          err(`${aLabel}: "optional" muss true oder false sein.`, aLine);
          ok = false;
        } else optional = a.optional;
      }
      if (optional && type === 'ordered') {
        err(`${aLabel}: bei "ordered" gibt es keine optionalen Schritte.`, aLine);
        ok = false;
      }
      for (const form of [a.label, ...aliases]) {
        if (!normalize(form)) {
          err(`${aLabel}: "${form}" enthält keine Buchstaben oder Ziffern.`, aLine);
          ok = false;
        }
      }
      const forms = [a.label, ...aliases].map(normalize);
      if (new Set(forms).size !== forms.length) warn(`${aLabel}: Label/Aliase doppelt (nach Normalisierung gleich).`, aLine);

      answers.push({ id: aid, label: a.label.trim(), aliases, difficulty, optional });
    });

    if (!ok || typeof id !== 'string') return;

    // Kollisionen zwischen Antworten derselben Frage
    for (let i = 0; i < answers.length; i++) {
      for (let j = i + 1; j < answers.length; j++) {
        const fi = answerForms(answers[i]);
        const shared = answerForms(answers[j]).filter((f) => fi.includes(f));
        if (shared.length) {
          err(`${label}: "${answers[i].label}" und "${answers[j].label}" haben dieselbe Schreibweise ("${shared[0]}").`, lineAt([...qPath, 'answers', j]));
          ok = false;
        } else {
          const close = answerForms(answers[j]).find((f) => matchDistance(f, answers[i], matchOpts) !== null);
          if (close) warn(`${label}: "${answers[i].label}" und "${answers[j].label}" sind sich sehr ähnlich, Tippfehler-Toleranz kann sie verwechseln.`, lineAt([...qPath, 'answers', j]));
        }
      }
    }
    if (!ok) return;

    if (answers.every((a) => a.optional)) {
      err(`${label}: mindestens eine Antwort darf nicht optional sein.`, qLine);
      return;
    }
    if (type === 'set' && answers.length < MIN_SET_ANSWERS) warn(`${label}: nur ${answers.length} Antworten, empfohlen sind mindestens ${MIN_SET_ANSWERS}.`, qLine);
    if (type === 'ordered' && answers.length < 2) {
      err(`${label}: "ordered" braucht mindestens 2 Schritte.`, qLine);
      return;
    }
    if (type === 'ordered' && answers.length > MAX_ORDERED_STEPS) warn(`${label}: ${answers.length} Schritte, empfohlen sind höchstens ${MAX_ORDERED_STEPS}.`, qLine);

    const question: Question = {
      id,
      localId: id,
      pack: typeof packId === 'string' ? packId : '',
      type: type as QuestionType,
      prompt: (prompt as string).trim(),
      answers,
      explanation: typeof q.explanation === 'string' ? q.explanation.trim() : undefined,
      source: typeof q.source === 'string' ? q.source.trim() : undefined,
      tags,
      hash: '',
    };
    question.hash = questionHash(question);
    questions.push(question);
  });

  if (issues.some((i) => i.level === 'error')) return { issues };
  return { pack: { id: packId as string, localId: packId as string, pool: 'general', title: (title as string).trim(), topic, file, questions }, issues };
}

/** Gültige Ordnernamen im Community-Pool = Benutzernamen (kanonisch, klein geschrieben). */
export const OWNER_RE = /^[a-z0-9_]{3,16}$/;

/** Versieht ein Paket aus dem Community-Pool mit dem Besitzer-Präfix. */
export function asCustomPack(pack: Pack, owner: string): Pack {
  const id = `${owner}/${pack.localId}`;
  return {
    ...pack,
    id,
    pool: 'custom',
    owner,
    questions: pack.questions.map((q) => ({ ...q, id: `${owner}/${q.localId}`, pack: id })),
  };
}

function emptyStore(): ContentStore {
  return { packs: new Map(), questions: new Map(), issues: [] };
}

/** Lädt alle Pakete eines Verzeichnisses (rekursiv) in den Store. Dateien mit Fehlern werden übersprungen. */
function addDir(store: ContentStore, base: string, dir: string, pool: Pool, owner: string | undefined, matchOpts: MatchOptions): void {
  let files: string[] = [];
  try {
    files = listContentFiles(dir);
  } catch (e) {
    store.issues.push({ level: 'error', file: relative(base, dir) || dir, message: `Verzeichnis nicht lesbar: ${(e as Error).message}` });
    return;
  }
  for (const file of files) {
    const display = relative(base, file) || file;
    const parsed = parsePackSource(readFileSync(file, 'utf8'), file, display, matchOpts);
    store.issues.push(...parsed.issues);
    if (!parsed.pack) continue;
    const pack = pool === 'custom' ? asCustomPack(parsed.pack, owner!) : parsed.pack;
    if (store.packs.has(pack.id)) {
      store.issues.push({ level: 'error', file: display, message: `Paket-ID "${pack.localId}" gibt es schon in ${relative(base, store.packs.get(pack.id)!.file)}. Datei übersprungen.` });
      continue;
    }
    const dup = pack.questions.find((q) => store.questions.has(q.id));
    if (dup) {
      const other = store.questions.get(dup.id)!;
      store.issues.push({ level: 'error', file: display, message: `Frage-ID "${dup.localId}" gibt es schon im Paket "${store.packs.get(other.pack)?.localId ?? other.pack}". Datei übersprungen.` });
      continue;
    }
    store.packs.set(pack.id, pack);
    for (const q of pack.questions) store.questions.set(q.id, q);
  }
}

/**
 * Lädt die Inhalte des Servers:
 * - `<dir>/general/` → allgemeiner Pool
 * - `<dir>/custom/<benutzer>/` → Community-Pool, IDs mit Präfix "<benutzer>/"
 * Fehlende Ordner sind kein Fehler. Andere Dateien in `<dir>` werden nicht geladen.
 */
export function loadContent(dir: string, matchOpts: MatchOptions = DEFAULT_MATCH_OPTIONS): ContentStore {
  const store = emptyStore();
  if (!existsSync(dir)) {
    store.issues.push({ level: 'error', file: dir, message: 'Inhaltsverzeichnis fehlt.' });
    return store;
  }
  const loose = readdirSync(dir).filter((n) => /\.ya?ml$/i.test(n));
  if (loose.length) {
    store.issues.push({
      level: 'warning',
      file: relative(process.cwd(), dir) || dir,
      message: `${loose.length} YAML-Datei(en) direkt im Inhaltsverzeichnis werden nicht geladen (${loose.join(', ')}). Pakete gehören nach general/ bzw. custom/<benutzer>/.`,
    });
  }
  const general = join(dir, 'general');
  if (existsSync(general)) addDir(store, dir, general, 'general', undefined, matchOpts);
  const custom = join(dir, 'custom');
  if (existsSync(custom)) {
    for (const owner of readdirSync(custom).sort()) {
      const p = join(custom, owner);
      if (owner.startsWith('.') || !statSync(p).isDirectory()) continue;
      if (!OWNER_RE.test(owner)) {
        store.issues.push({ level: 'error', file: relative(dir, p), message: `Ungültiger Benutzerordner "${owner}". Ordner übersprungen.` });
        continue;
      }
      addDir(store, dir, p, 'custom', owner, matchOpts);
    }
  }
  return store;
}

/** Lädt ein einzelnes Verzeichnis als allgemeinen Pool (z. B. für den Validator auf dem Branch "content"). */
export function loadFlat(dir: string, matchOpts: MatchOptions = DEFAULT_MATCH_OPTIONS): ContentStore {
  const store = emptyStore();
  addDir(store, dir, dir, 'general', undefined, matchOpts);
  return store;
}

export function formatIssue(i: Issue): string {
  return `${i.level === 'error' ? 'FEHLER  ' : 'WARNUNG '} ${i.file}${i.line ? `:${i.line}` : ''}  ${i.message}`;
}

