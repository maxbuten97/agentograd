import os from 'os';
import path from 'path';

const positive = (value: string|undefined, fallback: number): number => {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : fallback;
};

const env = process.env;
const claudeHome = env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');
const STALE_TURN_MS = 20 * 60e3;

export default {
  host: '127.0.0.1',
  port: positive(env.PORT, 4747),

  /** Where Claude Code keeps session transcripts: <projectsDir>/<project>/<sessionId>.jsonl */
  projectsDir: env.AGENTOGRAD_PROJECTS_DIR || path.join(claudeHome, 'projects'),

  /** The settings file of Claude Code: where the hooks that let sessions take letters are put (server/claudeHooks.ts). */
  claudeSettings: path.join(claudeHome, 'settings.json'),
  /**
   * The person's rule by which a letter is their own word (server/lettersRule.ts): a file among their
   * own rules of Claude Code, which every session reads when it is opened.
   */
  lettersRule: path.join(claudeHome, 'rules', 'agentograd-letters.md'),
  /** The letterbox of this computer (server/letterbox.ts). */
  lettersDir: env.AGENTOGRAD_LETTERS_DIR || path.join(os.homedir(), '.agentograd', 'letters'),

  /** A session is reported while its last transcript event is younger than this. */
  windowMs: positive(env.AGENTOGRAD_WINDOW_HOURS, 12) * 3600e3,

  /**
   * A turn with no transcript activity for this long is no longer taken for running: the same
   * twenty minutes as the town's own (public/js/config.ts `staleTurnMs`). Silences longer than
   * this are not counted as time worked.
   */
  staleTurnMs: STALE_TURN_MS,
  /**
   * An unfinished subagent with no events for this long is considered abandoned. Writing one big
   * file can take many minutes without a single log entry, so this is the same as for a main turn.
   */
  subStaleMs: STALE_TURN_MS,
  /** A finished subagent stays visible this long so the client can show it leaving. */
  subLingerMs: 45e3,

  discoveryMs: 4000,
  pollMs: 600,
  maxAgents: 48,

  tail: {
    initialBytes: 512 * 1024,
    maxBytes: 8 * 1024 * 1024,
    /** How many state-bearing entries the first read wants before it stops widening. */
    wantEntries: 40,
    /** An append larger than this means the file was rewritten: start over from the tail. */
    maxAppendBytes: 64 * 1024 * 1024,
    /** Today's part of a transcript is read whole for the day's totals, unless it is larger than this. */
    maxDayBytes: 1024 * 1024 * 1024,
  },
};
