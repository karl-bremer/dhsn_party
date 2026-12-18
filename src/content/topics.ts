import { slugify } from './normalize.ts';
import type { Pack } from './types.ts';

export const MAX_TOPIC_DEPTH = 4;
export const MAX_TOPIC_LABEL = 40;
/** Schlüssel für Pakete ohne Thema (slugify erzeugt nie "_"). */
export const NO_TOPIC = '_';

/** Schlüssel eines Themenpfads, z. B. ["Semester 3", "ERP"] -> "semester-3/erp". */
export function topicKey(path: string[]): string {
  return path.length ? path.map(slugify).join('/') : NO_TOPIC;
}

/** Alle Schlüssel vom obersten Thema bis zum Thema des Pakets, z. B. ["semester-3", "semester-3/erp"]. */
export function topicKeys(path: string[]): string[] {
  if (!path.length) return [NO_TOPIC];
  return path.map((_, i) => topicKey(path.slice(0, i + 1)));
}

/** Liegt ein Paket (über sein Thema) in einem der gewählten Themen? */
export function packInTopics(pack: Pick<Pack, 'topic'>, topics: Set<string>): boolean {
  return topicKeys(pack.topic).some((k) => topics.has(k));
}

/**
 * Anzeigenamen aller Themen. Gleiche Schlüssel werden zusammengefasst, die Schreibweise aus dem
 * allgemeinen Pool hat Vorrang, sonst gilt die zuerst gefundene.
 */
export function topicLabels(packs: Iterable<Pack>): Map<string, string> {
  const all = [...packs];
  const labels = new Map<string, string>();
  for (const pool of ['general', 'custom'] as const) {
    for (const p of all) {
      if (p.pool !== pool) continue;
      p.topic.forEach((label, i) => {
        const key = topicKey(p.topic.slice(0, i + 1));
        if (!labels.has(key)) labels.set(key, label);
      });
    }
  }
  return labels;
}

/** Themenpfad eines Pakets mit Schlüsseln und vereinheitlichten Namen. */
export function topicPath(pack: Pack, labels: Map<string, string>): { key: string; label: string }[] {
  return pack.topic.map((label, i) => {
    const key = topicKey(pack.topic.slice(0, i + 1));
    return { key, label: labels.get(key) ?? label };
  });
}

/** Wandelt eine Eingabe wie "Semester 3 / ERP" oder "Semester 3 › ERP" in einen Pfad. */
export function parseTopicInput(input: string): string[] {
  return input
    .split(/\s*[/›>]\s*/)
    .map((s) => s.trim())
    .filter(Boolean);
}

/** Prüft einen Themenpfad. Gibt eine Fehlermeldung zurück oder null. */
export function topicError(path: unknown): string | null {
  if (!Array.isArray(path) || path.length === 0) return '"topic" muss eine Liste von Namen sein, z. B. [Semester 3, ERP].';
  if (path.length > MAX_TOPIC_DEPTH) return `"topic" darf höchstens ${MAX_TOPIC_DEPTH} Ebenen haben.`;
  for (const t of path) {
    if (typeof t !== 'string' && typeof t !== 'number') return '"topic" darf nur Namen enthalten.';
    const s = String(t).trim();
    if (!s || !slugify(s)) return `Ungültiger Themenname "${s}" (braucht Buchstaben oder Ziffern).`;
    if (s.length > MAX_TOPIC_LABEL) return `Themenname "${s}" ist zu lang (höchstens ${MAX_TOPIC_LABEL} Zeichen).`;
  }
  return null;
}
