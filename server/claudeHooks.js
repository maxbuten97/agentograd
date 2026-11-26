'use strict';

/**
 * The hooks that let the sessions of Claude Code take letters: two entries in the settings file of
 * Claude Code (~/.claude/settings.json), put there when the person turns letters on and taken out
 * when they turn them off. Each starts the waiter (server/waiter.js) in the background:
 *
 *   SessionStart   so that a session can be written to as soon as it is opened;
 *   Stop           so that it can be written to again after every turn.
 *
 * Both are `asyncRewake` hooks: Claude Code does not wait for them, and one that ends with code 2
 * wakes the session with what it wrote. They are given as long as a waiter waits.
 *
 * And, where the person wants the questions of their agents in Telegram as well, a third:
 *
 *   PermissionRequest of the tool AskUserQuestion   it starts the asker (server/asker.js), which
 *                  holds the question for whoever answers it from Telegram, while Claude Code shows
 *                  it in the window of the session as it always does. It is given as long as a
 *                  question is held.
 *
 * Nothing else in that file is touched, and a file that cannot be read as settings is left exactly
 * as it is: it is Claude Code's own, and a mistake in it is not ours to "repair".
 */

const fs = require('fs');
const path = require('path');
const { whileBusy, replaceFile } = require('./files');
const { WAIT_MS } = require('./waiter');
const { HOLD_MS } = require('./asker');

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
 * @param {Record<string, string|undefined>} [env]
 * @returns {string|null} the file; null when this computer has none
 */
function gitBash(env = process.env) {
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
 * @param {object} how
 * @param {string} how.node the node that runs Агентоград
 * @param {string} how.program its program (server/program.js)
 * @param {string} [how.platform]
 * @param {boolean} [how.bash] whether Claude Code has a bash to run the hook by (on Windows: whether Git is there)
 */
function hookFor(how) {
  return { type: 'command', asyncRewake: true, timeout: Math.round(WAIT_MS / 1000), ...runs(how, WAIT) };
}

/**
 * The hook that starts the asker: an ordinary one, which Claude Code waits for (beside the question
 * it shows in the window) and whose answer it takes. Run by the same shell as the waiter, for the
 * same reason: it stays for as long as its question is not answered.
 * @param {Parameters<typeof hookFor>[0]} how
 */
function askHookFor(how) {
  return { type: 'command', timeout: Math.round(HOLD_MS / 1000), ...runs(how, ASK) };
}

/**
 * By which shell, and with what command, the program of Агентоград is started as `what` (a waiter, an asker).
 * @param {Parameters<typeof hookFor>[0]} how
 * @param {string} what
 */
function runs({ node, program, platform = process.platform, bash = platform !== 'win32' || gitBash() !== null }, what) {
  if (!bash) {
    const quoted = text => `'${text.replace(/'/g, "''")}'`;
    return { shell: 'powershell', command: `& ${quoted(node)} ${quoted(program)} ${what}${AS_THE_WAITER_ENDED}` };
  }
  // (to bash a backslash is no part of a path: the paths of Windows are written with the other slash)
  const quoted = text => `'${(platform === 'win32' ? text.replace(/\\/g, '/') : text).replace(/'/g, "'\\''")}'`;
  return { ...(platform === 'win32' ? { shell: 'bash' } : {}), command: `${quoted(node)} ${quoted(program)} ${what}` };
}

/**
 * Our hooks as they stand in the settings: each in a group of its own, under its event.
 * @param {Parameters<typeof hookFor>[0]} how
 * @param {{questions?: boolean}} [also] `questions`: the asker as well
 * @returns {Array<{event: string, group: {matcher?: string, hooks: object[]}}>} `matcher`: the tool a group is
 *          for, where it is for one; `hooks`: its hooks, each as the settings file has it
 */
function groupsFor(how, { questions = false } = {}) {
  const wait = hookFor(how);
  return [
    ...EVENTS.map(event => ({ event, group: { hooks: [wait] } })),
    ...(questions ? [{ event: ASK_EVENT, group: { matcher: ASK_TOOL, hooks: [askHookFor(how)] } }] : []),
  ];
}

/** Whether a hook of the settings file is one of ours: wherever its program is, or was. */
function isOurs(hook) {
  if (!hook || typeof hook !== 'object' || typeof hook.command !== 'string') return false;
  const trimmed = hook.command.trimEnd();
  const command = trimmed.endsWith(AS_THE_WAITER_ENDED) ? trimmed.slice(0, -AS_THE_WAITER_ENDED.length) : trimmed;
  return command.endsWith(` ${WAIT}`) || command.endsWith(` ${ASK}`);
}

const isRecord = value => Boolean(value) && typeof value === 'object' && !Array.isArray(value);

/**
 * @param {string} file the settings file of Claude Code
 * @returns {{raw: string|null, settings: Record<string, unknown>}} the file as it is (null: there is none), and
 *          what it says: a record, with a record for its `hooks` where it has any; the rest is whatever is there
 * @throws {HooksError} when it cannot be read as settings
 */
function read(file) {
  let raw;
  try {
    raw = whileBusy(() => fs.readFileSync(file, 'utf8'));
  } catch (err) {
    if (err.code === 'ENOENT') return { raw: null, settings: {} };
    throw new HooksError(`Файл настроек Claude Code ${file} не читается (${err.code || err.message}).`);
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
function without(settings) {
  if (!isRecord(settings.hooks)) return settings;
  const hooks = {};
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
function withHooks(settings, groups) {
  const clean = without(settings);
  const hooks = { ...(clean.hooks || {}) };
  for (const { event, group } of groups) hooks[event] = [...(Array.isArray(hooks[event]) ? hooks[event] : []), group];
  return { ...clean, hooks };
}

/**
 * A hook where it stands, as a text that is the same for the same hook in the same place: under
 * its event, for the tools its group names, with its fields in whatever order they are written.
 */
const written = (event, group, hook) => JSON.stringify([event, typeof group.matcher === 'string' ? group.matcher : null, Object.entries(hook).sort(([a], [b]) => (a < b ? -1 : 1))]);

/** Whether the settings have exactly these hooks of ours, and no other of ours (and so need no change). */
function has(settings, groups) {
  const found = [];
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
const hasAny = settings => isRecord(settings.hooks) && Object.values(settings.hooks).some(groups => Array.isArray(groups)
  && groups.some(group => isRecord(group) && Array.isArray(group.hooks) && group.hooks.some(isOurs)));

/**
 * Writes the file with what `change` makes of it; nothing is written when that is what it says already.
 * Claude Code writes this file too: if it has changed between our reading and our writing, the change
 * is made again on what it says now.
 */
function rewrite(file, change) {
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
      throw new HooksError(`Файл настроек Claude Code ${file} не удалось записать (${err.code || err.message}).`);
    }
    return;
  }
}

/**
 * Puts the hooks in, in place of whatever hooks of ours were there.
 * @param {string} file the settings file of Claude Code
 * @param {{node: string, program: string, platform?: string}} how the node that runs Агентоград, and its program
 * @param {{questions?: boolean}} [also] `questions`: the hook that holds the agents' questions for Telegram as well
 * @throws {HooksError}
 */
function install(file, how, also) {
  const groups = groupsFor(how, also);
  rewrite(file, settings => (has(settings, groups) ? settings : withHooks(settings, groups)));
}

/**
 * Takes our hooks out, wherever their program was.
 * @param {string} file the settings file of Claude Code
 * @throws {HooksError}
 */
function remove(file) {
  rewrite(file, settings => (hasAny(settings) ? without(settings) : settings));
}

/**
 * @param {{questions?: boolean}} [also] as for `install`
 * @returns {boolean} whether the hooks are in, as they would be put in now
 * @throws {HooksError}
 */
function installed(file, how, also) {
  return has(read(file).settings, groupsFor(how, also));
}

module.exports = { install, remove, installed, hookFor, askHookFor, gitBash, HooksError, WAIT, EVENTS, ASK, ASK_EVENT, ASK_TOOL };
