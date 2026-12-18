import { execFile } from 'node:child_process';
import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, relative } from 'node:path';
import { promisify } from 'node:util';
import { isMap, isScalar, isSeq, parseDocument, type Document, type Scalar, type YAMLMap, type YAMLSeq } from 'yaml';
import { parsePackSource, type Issue } from './loader.ts';
import type { MatchOptions } from './match.ts';
import { slugify } from './normalize.ts';

/** questionId ist die ID wie in der Datei (Question.localId, ohne Besitzer-Präfix). */
export type ContentChange =
  | { kind: 'alias'; questionId: string; answerId: string; alias: string }
  | { kind: 'new_answer'; questionId: string; label: string; optional: boolean; difficulty: number };

export type EditResult = { ok: true } | { ok: false; error: string; issues?: Issue[] };

function findQuestion(doc: Document, questionId: string): YAMLMap | null {
  const qs = doc.get('questions');
  if (!isSeq(qs)) return null;
  for (const item of qs.items) if (isMap(item) && item.get('id') === questionId) return item;
  return null;
}

function answerIdOf(item: unknown): string | null {
  if (isScalar(item)) return slugify(String(item.value));
  if (isMap(item)) {
    const id = item.get('id');
    if (typeof id === 'string') return id;
    const label = item.get('label');
    return typeof label === 'string' ? slugify(label) : null;
  }
  return null;
}

/** Schreibt einen Wert so, dass er in einer einzeiligen YAML-Flow-Struktur sicher ist. */
function flowScalar(v: unknown): string {
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  const s = String(v);
  const plain = /^[\p{L}\p{N}][\p{L}\p{N} ._\-/()&+']*$/u.test(s) && !/^(true|false|yes|no|on|off|null|~|[-+]?\d[\d.eE+-]*)$/i.test(s) && !/\s$/.test(s);
  return plain ? s : JSON.stringify(s);
}

/** Einzeilige Darstellung einer Antwort im Stil "{ label: X, aliases: [A, B], difficulty: 2 }". */
function renderFlowAnswer(obj: Record<string, unknown>): string {
  const parts = Object.entries(obj).map(([k, v]) => (Array.isArray(v) ? `${k}: [${v.map(flowScalar).join(', ')}]` : `${k}: ${flowScalar(v)}`));
  return `{ ${parts.join(', ')} }`;
}

/**
 * Wendet eine Änderung auf den YAML-Text an.
 * Ändert nur den Textbereich der betroffenen Antwort, der Rest der Datei (Kommentare, Formatierung) bleibt unverändert.
 */
export function applyChangeToSource(source: string, change: ContentChange): { source: string } | { error: string } {
  const doc = parseDocument(source);
  if (doc.errors.length) return { error: 'Datei enthält YAML-Fehler.' };
  const q = findQuestion(doc, change.questionId);
  if (!q) return { error: `Frage "${change.questionId}" nicht in der Datei gefunden.` };
  const answers = q.get('answers');
  if (!isSeq(answers)) return { error: 'Frage hat keine Antwortliste.' };
  const flowStyle = (it: unknown) => isScalar(it) || (isMap(it) && !!it.flow);

  if (change.kind === 'alias') {
    const item = answers.items.find((it) => answerIdOf(it) === change.answerId) as (YAMLMap | Scalar) | undefined;
    if (!item) return { error: `Antwort "${change.answerId}" nicht gefunden.` };
    if (flowStyle(item) && item.range) {
      const obj: Record<string, unknown> = isScalar(item) ? { label: String(item.value) } : (item.toJSON() as Record<string, unknown>);
      const aliases = Array.isArray(obj.aliases) ? [...obj.aliases, change.alias] : [change.alias];
      // aliases direkt nach label einordnen, falls neu
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(obj)) {
        out[k] = k === 'aliases' ? aliases : v;
        if (k === 'label' && !('aliases' in obj)) out.aliases = aliases;
      }
      const [from, to] = item.range;
      return { source: source.slice(0, from) + renderFlowAnswer(out) + source.slice(to) };
    }
    // Block-Stil: über das Dokumentmodell ändern (Formatierung kann sich leicht ändern)
    if (!isMap(item)) return { error: 'Antwort hat ein unerwartetes Format.' };
    const aliases = item.get('aliases');
    if (isSeq(aliases)) aliases.add(doc.createNode(change.alias));
    else item.set('aliases', doc.createNode([change.alias]) as YAMLSeq);
    return { source: doc.toString({ lineWidth: 0 }) };
  }

  const obj: Record<string, unknown> = { label: change.label, difficulty: change.difficulty };
  if (change.optional) obj.optional = true;
  const last = answers.items[answers.items.length - 1] as (YAMLMap | Scalar) | undefined;
  if (last && flowStyle(last) && last.range && !answers.flow) {
    const lineStart = source.lastIndexOf('\n', last.range[0] - 1) + 1;
    const prefix = source.slice(lineStart, last.range[0]); // z. B. "      - "
    if (/^\s*-\s+$/.test(prefix)) {
      const at = last.range[1];
      return { source: `${source.slice(0, at)}\n${prefix}${renderFlowAnswer(obj)}${source.slice(at)}` };
    }
  }
  const map = doc.createNode(obj) as YAMLMap;
  map.flow = true;
  answers.items.push(map);
  return { source: doc.toString({ lineWidth: 0 }) };
}

export interface ApplyOptions {
  contentDir: string;
  matchOpts: MatchOptions;
  gitCommit: boolean;
  commitMessage: string;
  author: string;
}

/** Ändert die Paketdatei, prüft das Ergebnis und schreibt es nur, wenn es fehlerfrei ist. */
export async function applyChangeToFile(file: string, change: ContentChange, opts: ApplyOptions): Promise<EditResult> {
  const before = readFileSync(file, 'utf8');
  const res = applyChangeToSource(before, change);
  if ('error' in res) return { ok: false, error: res.error };
  const check = parsePackSource(res.source, file, relative(opts.contentDir, file), opts.matchOpts);
  const errors = check.issues.filter((i) => i.level === 'error');
  if (errors.length || !check.pack) {
    return { ok: false, error: `Änderung würde die Datei ungültig machen: ${errors.map((e) => e.message).join(' ')}`, issues: errors };
  }
  const tmp = join(dirname(file), `.${basename(file)}.tmp`);
  writeFileSync(tmp, res.source, 'utf8');
  renameSync(tmp, file);
  if (opts.gitCommit) await gitCommit(opts.contentDir, file, opts.commitMessage, opts.author);
  return { ok: true };
}

const exec = promisify(execFile);

async function gitCommit(repo: string, file: string, message: string, author: string): Promise<void> {
  try {
    await exec('git', ['-C', repo, 'add', '--', file]);
    await exec('git', ['-C', repo, '-c', `user.name=${author}`, '-c', 'user.email=lern-party@localhost', 'commit', '-m', message, '--', file]);
  } catch (err) {
    console.error('Git-Commit der Inhaltsänderung fehlgeschlagen (Datei ist trotzdem gespeichert):', (err as Error).message);
  }
}
