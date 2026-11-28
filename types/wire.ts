/**
 * What goes between a person's computer and the relay, besides the sheets themselves (types/facts.d.ts):
 * the report of a collector, and the letters a person writes to their agents from Telegram.
 *
 * Whoever sends is held to these shapes by the compiler. Whoever receives is not to trust them: the
 * relay rebuilds a report field by field (relay/sanitize.ts), the mailroom of a computer looks at every
 * field of a letter before it takes it (server/mailroom.ts).
 */

import type { Fact, DayReport, Weather } from './facts.ts';

/** What a collector says of its computer, besides who sends it and when (server/collector.ts). */
export interface Reported {
  agents: Fact[];
  /** the totals of its day */
  day: DayReport | null;
  /** the weather of its town; null where the person wants none */
  weather: Weather | null;
  /** the name of that town, when the person lets it be told */
  place: string | null;
  /** whether letters to its agents are taken there */
  letters: boolean;
}

/** The report as it is posted to the relay (POST /api/collector/push). */
export interface CollectorReport extends Reported {
  /** which of the person's computers reports */
  machine: string;
  /** the moment of the sending, on the sender's clock: the relay moves every moment of the report onto its own */
  sentAt: number;
}

/** What became of a letter on the computer it was for (server/mailroom.ts). */
export type LetterOutcome = 'taken' | 'waiting' | 'nobody' | 'expired';

/** What its writer is told became of it: the same, or that the computer fell silent with it (relay/post.ts). */
export type LetterFate = LetterOutcome | 'lost';

/** The person's answer to a question an agent holds for them: an answer to each thing asked, in their order. */
export interface QuestionAnswer {
  /** the key the agent's computer knows the question by */
  key: string;
  answers: string[];
}

/** A letter as the relay hands it to the computer of its agent. */
export interface WireLetter {
  id: string;
  /** the session it is for */
  agent: string;
  text: string;
  /** with it, this is no letter for the agent to read but the answer to its question */
  question?: QuestionAnswer;
}

/** What a computer asks the relay for letters with (POST /api/collector/letters). */
export interface LettersRequest {
  machine: string;
  /** the answer may wait until there is a letter */
  wait: boolean;
  /** the letters it holds already, by their names */
  have: string[];
  /** what became of the others */
  done: Array<{ id: string; outcome: LetterOutcome }>;
}

/** …and what the relay answers. */
export interface LettersAnswer {
  letters: WireLetter[];
}
