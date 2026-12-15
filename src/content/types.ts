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

export interface Question {
  /** Global eindeutige, stabile ID. */
  id: string;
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
  id: string;
  title: string;
  /** Absoluter Pfad der YAML-Datei. */
  file: string;
  questions: Question[];
}
