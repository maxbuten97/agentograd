/**
 * What the layers of Агентоград tell each other about the sessions of Claude Code: the sheet a
 * session's transcript is read into on its computer (server/sessionState.ts), and the same sheet as
 * it travels to the relay and on to the page (server/redact.ts makes it of what the person lets be
 * sent, relay/sanitize.ts rebuilds it field by field from what came).
 *
 * These are the shapes every layer has to agree on. Until now only tests held them to each other
 * (test/pipeline.test.ts); here they are said once, for the compiler to hold too.
 */

/** What kind of work a call of a tool is (server/toolCatalog.ts). */
export type Kind = 'code' | 'research' | 'terminal' | 'web' | 'delegate' | 'plan' | 'ask' | 'integration' | 'report' | 'other' | 'compact';

/** Where a session is in its turn: not known yet, the model writes, tools run, the turn is over. */
export type Phase = 'unknown' | 'thinking' | 'tool' | 'done';

/** How a turn that is over ended. */
export type Ending = 'completed' | 'interrupted' | 'error';

/** One thing an agent does or did: a call of a tool (or a compaction of its context, which has no id). */
export interface Activity {
  /** a short name of the call, the same from report to report; null for what is no call of a tool */
  id: string | null;
  kind: Kind;
  tool: string | null;
  /** what the call is about (a file, a command, a query), as far as the person lets it be told */
  detail: string | null;
  detailType: 'file' | 'text' | null;
  at: number;
  failed: boolean;
}

/** What a turn (or a day) has done, in counts. */
export interface Tally {
  calls: number;
  failed: number;
  files: number;
}

/** The limit of the account a turn ran into (server/limit.ts). */
export interface Limit {
  kind: 'hours' | 'week' | 'model' | 'other';
  /** when it is lifted, on the clock of the service that set it; null when it did not say */
  resetsAt: number | null;
}

/** A request to the model that is being tried again after a failure. */
export interface ApiRetry {
  attempt: number | null;
  max: number | null;
  at: number | null;
}

/** Who a sheet is of: an agent (a session a person keeps) or a helper an agent started. */
export interface Identity {
  id: string;
  role: 'main' | 'sub';
  /** the agent a helper works for; null for an agent */
  parentId: string | null;
  title: string | null;
  agentType: string | null;
  finished: boolean;
}

/** The sheet of a session, as its computer reads it from the transcript. */
export interface Sheet extends Identity {
  project: string | null;
  branch: string | null;
  model: string | null;
  entrypoint: string | null;
  phase: Phase;
  ended: Ending | null;
  error: string | null;
  /** which end of a turn this is, while the turn is over */
  endId: string | null;
  /**
   * when the turn came to that end; null while a turn runs, and where the sheet does not say (it was
   * made by an earlier version of the program). Not `lastEventAt`: an idle session is written to
   * as well (a notification the harness hands it), and that is no end of anything
   */
  endedAt: number | null;
  limit: Limit | null;
  activity: Activity | null;
  /** every call that has no result yet, oldest first */
  pending: Activity[];
  apiRetry: ApiRetry | null;
  lastEventAt: number;
  /** when the prompt of the turn was given; null when the reading began inside the turn */
  turnStartedAt: number | null;
  recent: Activity[];
  turn: Tally;
  /** the gist of what the agent wrote at the end of its turn, where the person asked for it */
  report: string | null;
  /** the letter the turn began with, by its name */
  letter: string | null;
  /** what the agent answered to that letter */
  answer: string | null;
}

/** A variant an agent offers its person to choose. */
export interface QuestionOption {
  label: string;
  description: string | null;
}

/** One thing an agent asks its person, with the variants to choose from. */
export interface QuestionItem {
  question: string;
  header: string | null;
  multiSelect: boolean;
  options: QuestionOption[];
}

/** A question an agent holds for its person (server/asker.ts), by the key its computer knows it by. */
export interface Question {
  key: string;
  items: QuestionItem[];
}

/** The sheet as it travels from a computer to the relay and to the page of the town. */
export interface Fact extends Sheet {
  /** whether a letter to this agent would be taken on its computer now */
  takesLetters: boolean;
  /** whether the computer of this agent holds its questions for Telegram */
  asksHere: boolean;
  /** the question it holds now */
  question: Question | null;
}

/** What one session, or several together, did in a day (server/turnBook.ts). */
export interface Work extends Tally {
  turns: number;
  workMs: number;
  kinds: Partial<Record<Kind, number>>;
  helperCalls: number;
}

/** The day of a computer: its sessions one by one, and the rest of them together. */
export interface DayReport {
  date: string;
  sessions: Array<Work & { id: string; project: string | null }>;
  rest: Work & { sessions: number };
}

/** What the sky of a town does. */
export type Sky = 'clear' | 'cloudy' | 'overcast' | 'fog' | 'rain' | 'snow' | 'storm';

/** Sunrise and sunset as hours of the place's day, and how its clock stands to UTC. */
export interface Sun {
  rise: number;
  set: number;
  offsetMin: number;
}

/** The weather of the town of a computer (server/forecast.ts). */
export interface Weather {
  sky: Sky;
  /** how hard it falls: 0 when nothing does */
  force: number;
  tempC: number;
  windKmh: number;
  windFrom: number;
  cloud: number;
  snowCm: number;
  south: boolean;
  sun: Sun | null;
  offsetMin: number | null;
  at: number;
}
