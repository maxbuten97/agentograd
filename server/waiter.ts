/**
 * The waiter: the part of Агентоград that Claude Code itself starts in every session, as a hook
 * (server/claudeHooks.ts), at the start of the session and whenever a turn ends. It waits for a
 * letter to its session in the letterbox (server/letterbox.ts) and hands it to the agent the way
 * Claude Code gives to hooks that run in the background: the text on stderr, and exit code 2. That
 * wakes the session even while it idles, and the text reaches the agent as a new prompt.
 *
 * It leaves quietly (code 0, nothing said: Claude Code then does nothing) when
 *   - its session is not one that a person keeps open (see HOSTS),
 *   - letters are not taken on this computer (any more),
 *   - another waiter has come to the same session (every end of a turn brings one),
 *   - the process of its session is gone,
 *   - it has waited as long as a waiter waits.
 * Whatever goes wrong, it leaves quietly as well: a hook must never get in the way of a session.
 *
 * Checked against Claude Code 2.1.327 in the way hosts run it (stream-json): a letter wakes a session
 * that idles, and one that has just been opened; a letter that comes while a turn runs is taken up
 * when that turn ends; a waiter that leaves with code 0 changes nothing. Two things Claude Code does
 * with a hook that still runs when its session is to end shape this program:
 *   - a run of a program (`claude -p "…"`) does not end while the hook runs: there a waiter must not
 *     wait at all;
 *   - a session that its host closes stays for about half a minute, and then ends the hook itself.
 */

import { letterboxAt, alive } from './letterbox.ts';
import { write } from './letterText.ts';

/** How often a waiter looks into the box. */
const LOOK_MS = 700;
/** The longest a waiter waits; the hook is given the same time by Claude Code (server/claudeHooks.ts). */
const WAIT_MS = 30 * 24 * 3600e3;
/** What Claude Code tells a hook comes at once; a waiter that is told nothing for this long has nothing to wait for. */
const INPUT_MS = 10e3;

const QUIET = 0;
const HAND_OVER = 2;

/**
 * The ways of running Claude Code in which a session stays open for a person, as Claude Code names
 * them to its hooks (CLAUDE_CODE_ENTRYPOINT): the terminal, the VS Code extension, the desktop app.
 * In every other (a program that runs `claude -p`, a script of the SDK) the session is over with its
 * turn and nobody would write to it; and a waiter there would keep the run from ending. A way this
 * list does not know is taken for such a one: a session that takes no letters is a small loss, a
 * program that hangs is not. (Asked with whatever Claude Code named: where it named no way, with nothing.)
 */
const HOSTS: Set<string|undefined> = new Set(['cli', 'claude-vscode', 'claude-desktop']);

/**
 * What Claude Code tells a hook about the session it is started in.
 * @returns what it was told, as it was parsed: whatever another program
 *          wrote there, each field to be looked at before it is used; null when it was not told, or not in JSON
 */
function readInput(stdin: NodeJS.ReadableStream): Promise<Record<string, unknown>|null> {
  return new Promise(resolve => {
    let text = '';
    const done = () => {
      clearTimeout(timer);
      try {
        const parsed = JSON.parse(text);
        resolve(parsed && typeof parsed === 'object' ? parsed : null);
      } catch (err) {
        resolve(null);
      }
    };
    const timer = setTimeout(done, INPUT_MS);
    stdin.setEncoding('utf8');
    stdin.on('data', chunk => { text += chunk; });
    stdin.on('end', done);
    stdin.on('error', done);
  });
}

/**
 * Waits for a letter to one session.
 * @param options.session the session Claude Code started this waiter in
 * @param options.claude the process of that session, where Claude Code names it
 * @param options.pid this waiter's own process
 * @param options.word the person's rule by which a letter is their own word, as it
 *        stands at the moment a letter is handed over (server/lettersRule.ts `granted`); none where it is not said
 * @returns how the waiter ends: quietly, or with the letter to hand over
 */
async function wait({ box, session, claude, pid = process.pid, clock = Date.now, isAlive = alive, lookMs = LOOK_MS, waitMs = WAIT_MS, word = () => null }: {
  box: ReturnType<typeof letterboxAt>;
  session: string;
  claude: number|null;
  pid?: number;
  clock?: () => number;
  isAlive?: (pid: number) => boolean;
  lookMs?: number;
  waitMs?: number;
  word?: () => ({sign: string}|null);
}): Promise<{code: number, text: string|null}> {
  if (!box.names(session) || !box.isOpen()) return { code: QUIET, text: null };
  const token = box.attend(session, { pid, claude });
  const since = clock();
  for (;;) {
    // another waiter has come to this session: it is the one that waits there now
    if (!box.attending(session, token)) return { code: QUIET, text: null };
    // Letters are taken no more, the session is gone, or the wait is over: nobody waits there now.
    // (Looked at before any letter is taken: one handed to a session that is gone would be lost, and
    // said to be delivered.)
    if (!box.isOpen() || (claude !== null && !isAlive(claude)) || clock() - since >= waitMs) {
      box.leave(session, token);
      return { code: QUIET, text: null };
    }
    const letters = box.waiting(session).filter(letter => box.take(session, letter.id));
    if (letters.length) {
      // (the letters are this waiter's now: whatever else goes wrong, they are handed over)
      try {
        box.handing(session, token);
      } catch (err) {
        // the box will say for a moment that nobody waits here: the next waiter says otherwise
      }
      // The letter carries the sign of the person's rule as that rule stands now, and not as it stood
      // when this waiter began to wait: a word the person has taken back since is in no letter.
      let own = null;
      try {
        own = word();
      } catch (err) {
        // (a rule that cannot be looked at now is taken for none: the letter is handed over as a plain one)
      }
      return { code: HAND_OVER, text: write(letters, own) };
    }
    await new Promise(resolve => setTimeout(resolve, lookMs));
  }
}

/**
 * The waiter as a program: started by Claude Code with what it tells hooks on stdin.
 * @param options
 *        where the box is, and how the person's rule about letters stands (see `wait`)
 */
async function main({ lettersDir, word, env = process.env }: {lettersDir: string, word?: () => ({sign: string}|null), env?: Record<string, string|undefined>}) {
  let outcome: Awaited<ReturnType<typeof wait>> = { code: QUIET, text: null };
  try {
    const told = await readInput(process.stdin);
    const claude = Number(env.CLAUDE_PID);
    if (told && typeof told.session_id === 'string' && HOSTS.has(env.CLAUDE_CODE_ENTRYPOINT)) {
      outcome = await wait({ box: letterboxAt(lettersDir), session: told.session_id, claude: Number.isSafeInteger(claude) && claude > 0 ? claude : null, word });
    }
  } catch (err) {
    outcome = { code: QUIET, text: null };
  }
  if (outcome.text === null) process.exit(outcome.code);
  // (the letter must be out before the process is: the code alone would wake the agent to nothing)
  process.stderr.write(outcome.text, () => process.exit(outcome.code));
  // (an output that never says it is done must not keep a waiter that has a letter from ending)
  setTimeout(() => process.exit(outcome.code), 5000);
}

export { main, wait, readInput, WAIT_MS, QUIET, HAND_OVER, HOSTS };
