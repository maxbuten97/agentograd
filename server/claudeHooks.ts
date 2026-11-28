/**
 * The hooks that let the sessions of Claude Code take letters: two entries in the settings file of
 * Claude Code (~/.claude/settings.json), put there when the person turns letters on and taken out
 * when they turn them off. Each starts the waiter (server/waiter.ts) in the background:
 *
 *   SessionStart   so that a session can be written to as soon as it is opened;
 *   Stop           so that it can be written to again after every turn.
 *
 * Both are `asyncRewake` hooks: Claude Code does not wait for them, and one that ends with code 2
 * wakes the session with what it wrote. They are given as long as a waiter waits.
 *
 * And, where the person wants the questions of their agents in Telegram as well, a third:
 *
 *   PermissionRequest of the tool AskUserQuestion   it starts the asker (server/asker.ts), which
 *                  holds the question for whoever answers it from Telegram, while Claude Code shows
 *                  it in the window of the session as it always does. It is given as long as a
 *                  question is held.
 *
 * Nothing else in that file is touched, and a file that cannot be read as settings is left exactly
 * as it is: it is Claude Code's own, and a mistake in it is not ours to "repair".
 */

import fs from 'fs';
import path from 'path';
import { whileBusy, replaceFile } from './files.ts';
import { WAIT_MS } from './waiter.ts';
import { HOLD_MS } from './asker.ts';

/** What the program of Агентоград is started with to be a waiter; also how our hooks are known among others. */
const WAIT = 'wait-for-letters';
const EVENTS = ['SessionStart', 'Stop'];
/** What it is started with to be an asker, and the event and the tool the asker is a hook of. */
const ASK = 'hold-a-question';
const ASK_EVENT = 'PermissionRequest';
const ASK_TOOL = 'AskUserQuestion';
/**
 * What a command for PowerShell ends with so that it ends as the waiter did. (PowerShell that is given
 * a command to run ends with 0 or 1, whatever the program it ran ended with: and a waiter that hands
 * a letter over says so by ending with 2. Without this no letter would ever wake a session.)
 */
const AS_THE_WAITER_ENDED = '; exit $LASTEXITCODE';

/** The settings file of Claude Code cannot be read as settings, or cannot be changed now. */
class HooksError extends Error {}

/**
 * The bash that comes with Git for Windows, where Claude Code looks for it: where its own setting
 * says, beside the git of the PATH, or where Git is installed by default.
 * @returns the file; null when this computer has none
 */
function gitBash(env: Record<string, string|undefined> = process.env): string|null {
  const candidates = [];
  if (env.CLAUDE_CODE_GIT_BASH_PATH) candidates.push(env.CLAUDE_CODE_GIT_BASH_PATH);
  for (const dir of String(env.PATH || env.Path || '').split(';')) {
    if (dir && fs.existsSync(path.join(dir, 'git.exe'))) candidates.push(path.join(dir, '..', 'bin', 'bash.exe'));
  }
  for (const programs of [env.ProgramFiles, env['ProgramFiles(x86)'], env.LOCALAPPDATA && path.join(env.LOCALAPPDATA, 'Programs')]) {
    if (programs) candidates.push(path.join(programs, 'Git', 'bin', 'bash.exe'));
  }
  return candidates.find(file => fs.existsSync(file)) || null;
}

/**
 * The hook that starts the waiter. A waiter stays for as long as its session idles, and so does
 * the shell that started it: so the hook is run by the lightest shell there is. That is the shell
 * Claude Code uses by default (bash; on Windows, the one that comes with Git); a Windows without Git
 * has PowerShell, which every Windows has, at about three times the memory.
 * The paths are quoted so that nothing in them is read as anything but a path.
 * @param how.node the node that runs Агентоград
 * @param how.program its program (server/program.ts)
 * @param how.bash whether Claude Code has a bash to run the hook by (on Windows: whether Git is there)
 */
function hookFor(how: { node: string; program: string; platform?: string; bash?: boolean }) {
  return { type: 'command', asyncRewake: true, timeout: Math.round(WAIT_MS / 1000), ...runs(how, WAIT) };
}

/**
 * The hook that starts the asker: an ordinary one, which Claude Code waits for (beside the question
 * it shows in the window) and whose answer it takes. Run by the same shell as the waiter, for the
 * same reason: it stays for as long as its question is not answered.
 */
function askHookFor(how: Parameters<typeof hookFor>[0]) {
  return { type: 'command', timeout: Math.round(HOLD_MS / 1000), ...runs(how, ASK) };
}

/** By which shell, and with what command, the program of Агентоград is started as `what` (a waiter, an asker). */
function runs({ node, program, platform = process.platform, bash = platform !== 'win32' || gitBash() !== null }: Parameters<typeof hookFor>[0], what: string) {
  if (!bash) {
    const quoted = (text: string) => `'${text.replace(/'/g, "''")}'`;
    return { shell: 'powershell', command: `& ${quoted(node)} ${quoted(program)} ${what}${AS_THE_WAITER_ENDED}` };
  }
  // (to bash a backslash is no part of a path: the paths of Windows are written with the other slash)
  const quoted = (text: string) => `'${(platform === 'win32' ? text.replace(/\\/g, '/') : text).replace(/'/g, "'\\''")}'`;
  return { ...(platform === 'win32' ? { shell: 'bash' } : {}), command: `${quoted(node)} ${quoted(program)} ${what}` };
}

/**
 * Our hooks as they stand in the settings: each in a group of its own, under its event.
 * @param also `questions`: the asker as well
 * @returns `matcher`: the tool a group is
 *          for, where it is for one; `hooks`: its hooks, each as the settings file has it
 */
function groupsFor(how: Parameters<typeof hookFor>[0], { questions = false }: {questions?: boolean} = {}): Array<{event: string, group: {matcher?: string, hooks: object[]}}> {
  const wait = hookFor(how);
  return [
    ...EVENTS.map(event => ({ event, group: { hooks: [wait] } })),
    ...(questions ? [{ event: ASK_EVENT, group: { matcher: ASK_TOOL, hooks: [askHookFor(how)] } }] : []),
  ];
}

/**
 * Whether a hook of the settings file is one of ours: wherever its program is, or was.
 * @param hook whatever stands in the file where a hook would: the file is Claude Code's, and a person's
 *        to write in. Of any type until it is looked at, which is the first thing done here
 */
function isOurs(hook: any): boolean {
  if (!hook || typeof hook !== 'object' || typeof hook.command !== 'string') return false;
  const trimmed = hook.command.trimEnd();
  const command = trimmed.endsWith(AS_THE_WAITER_ENDED) ? trimmed.slice(0, -AS_THE_WAITER_ENDED.length) : trimmed;
  return command.endsWith(` ${WAIT}`) || command.endsWith(` ${ASK}`);
}

/**
 * Whether something is a record of JSON (and no list of it). What is in one is whatever the settings
 * file of Claude Code says there: every field is looked at where it is read.
 */
const isRecord = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === 'object' && !Array.isArray(value);

/** Our hooks as they are to stand in the settings: what `groupsFor` makes. */
type Groups = ReturnType<typeof groupsFor>;

/**
 * @param file the settings file of Claude Code
 * @returns the file as it is (null: there is none), and
 *          what it says: a record, with a record for its `hooks` where it has any; the rest is whatever is there
 * @throws {HooksError} when it cannot be read as settings
 */
function read(file: string): {raw: string|null, settings: Record<string, unknown>} {
  let raw;
  try {
    raw = whileBusy(() => fs.readFileSync(file, 'utf8'));
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return { raw: null, settings: {} };
    throw new HooksError(`Файл настроек Claude Code ${file} не читается (${(err as NodeJS.ErrnoException).code || (err as Error).message}).`);
  }
  let settings;
  try {
    settings = JSON.parse(raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw);
  } catch (err) {
    settings = null;
  }
  if (!isRecord(settings) || (settings.hooks !== undefined && !isRecord(settings.hooks))) {
    throw new HooksError(`Файл настроек Claude Code ${file} не читается как настройки: в нём ничего не изменено. Исправьте его или удалите, и включите снова.`);
  }
  return { raw, settings };
}

/** The settings without our hooks: every other hook, and everything else, as it was. */
function without(settings: Record<string, unknown>): Record<string, unknown> {
  if (!isRecord(settings.hooks)) return settings;
  const hooks: Record<string, unknown> = {};
  for (const [event, groups] of Object.entries(settings.hooks)) {
    if (!Array.isArray(groups)) {
      hooks[event] = groups;
      continue;
    }
    const kept = groups
      .map(group => (isRecord(group) && Array.isArray(group.hooks) && group.hooks.some(isOurs) ? { ...group, hooks: group.hooks.filter(hook => !isOurs(hook)) } : group))
      // (a group that held nothing but ours goes with it; one that was empty before is somebody's own)
      .filter((group, index) => group === groups[index] || group.hooks.length > 0);
    if (kept.length || !groups.length) hooks[event] = kept;
  }
  // (every key stays where it was in the file; `hooks` goes only when nothing is left under it)
  const left = Object.keys(hooks).length > 0;
  return Object.fromEntries(Object.entries(settings).filter(([key]) => key !== 'hooks' || left).map(([key, value]) => [key, key === 'hooks' ? hooks : value]));
}

/** The settings with these hooks of ours, each once, and no other hook of ours. */
function withHooks(settings: Record<string, unknown>, groups: Groups): Record<string, unknown> {
  const clean = without(settings);
  // (the hooks of settings that were read are a record, where there are any: `read` saw to it, and `without` keeps them one)
  const hooks: Record<string, unknown> = { ...(clean.hooks as Record<string, unknown>|undefined || {}) };
  for (const { event, group } of groups) hooks[event] = [...(Array.isArray(hooks[event]) ? hooks[event] : []), group];
  return { ...clean, hooks };
}

/**
 * A hook where it stands, as a text that is the same for the same hook in the same place: under
 * its event, for the tools its group names, with its fields in whatever order they are written.
 */
const written = (event: string, group: {matcher?: unknown}, hook: object) => JSON.stringify([event, typeof group.matcher === 'string' ? group.matcher : null, Object.entries(hook).sort(([a], [b]) => (a < b ? -1 : 1))]);

/** Whether the settings have exactly these hooks of ours, and no other of ours (and so need no change). */
function has(settings: Record<string, unknown>, groups: Groups): boolean {
  const found: string[] = [];
  for (const [event, itsGroups] of Object.entries(isRecord(settings.hooks) ? settings.hooks : {})) {
    for (const group of Array.isArray(itsGroups) ? itsGroups : []) {
      if (!isRecord(group) || !Array.isArray(group.hooks)) continue;
      for (const hook of group.hooks.filter(isOurs)) found.push(written(event, group, hook));
    }
  }
  const wanted = groups.map(({ event, group }) => written(event, group, group.hooks[0])).sort();
  found.sort();
  return found.length === wanted.length && found.every((text, index) => text === wanted[index]);
}

/** Whether the settings have any hook of ours at all. */
const hasAny = (settings: Record<string, unknown>) => isRecord(settings.hooks) && Object.values(settings.hooks).some(groups => Array.isArray(groups)
  && groups.some(group => isRecord(group) && Array.isArray(group.hooks) && group.hooks.some(isOurs)));

/**
 * Writes the file with what `change` makes of it; nothing is written when that is what it says already.
 * Claude Code writes this file too: if it has changed between our reading and our writing, the change
 * is made again on what it says now.
 */
function rewrite(file: string, change: (settings: Record<string, unknown>) => Record<string, unknown>) {
  for (let attempt = 1; ; attempt++) {
    const { raw, settings } = read(file);
    const changed = change(settings);
    if (changed === settings) return;
    // (written as the file was: with its indent, and with the line break at its end if it had one)
    const indent = raw === null ? null : /\n([ \t]+)"/.exec(raw);
    const text = `${JSON.stringify(changed, null, indent ? indent[1] : 2)}${raw === null || raw.endsWith('\n') ? '\n' : ''}`;
    let now;
    try {
      now = fs.readFileSync(file, 'utf8');
    } catch (err) {
      now = null;
    }
    if (now !== raw) {
      if (attempt >= 5) throw new HooksError(`Файл настроек Claude Code ${file} всё время меняет другая программа: изменение не внесено.`);
      continue;
    }
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      replaceFile(file, text);
    } catch (err) {
      throw new HooksError(`Файл настроек Claude Code ${file} не удалось записать (${(err as NodeJS.ErrnoException).code || (err as Error).message}).`);
    }
    return;
  }
}

/**
 * Puts the hooks in, in place of whatever hooks of ours were there.
 * @param file the settings file of Claude Code
 * @param how the node that runs Агентоград, and its program
 * @param also `questions`: the hook that holds the agents' questions for Telegram as well
 * @throws {HooksError}
 */
function install(file: string, how: {node: string, program: string, platform?: string}, also?: {questions?: boolean}) {
  const groups = groupsFor(how, also);
  rewrite(file, settings => (has(settings, groups) ? settings : withHooks(settings, groups)));
}

/**
 * Takes our hooks out, wherever their program was.
 * @param file the settings file of Claude Code
 * @throws {HooksError}
 */
function remove(file: string) {
  rewrite(file, settings => (hasAny(settings) ? without(settings) : settings));
}

/**
 * @param also as for `install`
 * @returns whether the hooks are in, as they would be put in now
 * @throws {HooksError}
 */
function installed(file: string, how: {node: string, program: string, platform?: string}, also?: {questions?: boolean}): boolean {
  return has(read(file).settings, groupsFor(how, also));
}

export { install, remove, installed, hookFor, askHookFor, gitBash, HooksError, WAIT, EVENTS, ASK, ASK_EVENT, ASK_TOOL };
