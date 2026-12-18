export type QuestionType = 'set' | 'ordered';

export const QUESTION_TYPES: readonly QuestionType[] = ['set', 'ordered'];

export interface Answer {
  /** Stabile ID, eindeutig innerhalb der Frage. */
  id: string;
  label: string;
  aliases: string[];
  /** 1 (leicht) bis 5 (schwer). */
  difficulty: number;
  /** Optionale Antworten werden akzeptiert, sind aber für das Rundenende nicht nötig. */
  optional: boolean;
}

/** Allgemeiner (kuratierter) Pool oder Community-Pool (Uploads der Nutzer). */
export type Pool = 'general' | 'custom';

export interface Question {
  /** Global eindeutige, stabile ID. Im Community-Pool mit Besitzer-Präfix: "<benutzer>/<id>". */
  id: string;
  /** ID wie in der Datei (ohne Präfix). */
  localId: string;
  /** ID des Pakets, aus dem die Frage stammt. */
  pack: string;
  type: QuestionType;
  prompt: string;
  answers: Answer[];
  explanation?: string;
  source?: string;
  tags: string[];
  /** Hash über den Inhalt, damit Statistiken Textänderungen erkennen. */
  hash: string;
}

export interface Pack {
  /** Global eindeutige ID. Im Community-Pool mit Besitzer-Präfix: "<benutzer>/<pack>". */
  id: string;
  /** ID wie in der Datei (ohne Präfix). */
  localId: string;
  pool: Pool;
  /** Besitzer (nur Community-Pool). */
  owner?: string;
  title: string;
  /** Themenpfad von oben nach unten, z. B. ["Semester 3", "ERP"]. Leer = ohne Thema. */
  topic: string[];
  /** Absoluter Pfad der YAML-Datei. */
  file: string;
  questions: Question[];
}
