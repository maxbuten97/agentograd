/**
 * Letters to the agents, the whole way: a person answers a message of the bot in Telegram, and the
 * session the message was about is handed what they wrote; what the agent answers comes back to
 * Telegram. Everything on the way is the real thing, started as it is started in life:
 *
 *   Telegram (played by the test kit) -> the bot and its relay -> the collector of the computer,
 *   with letters on -> the letterbox -> a waiter, started by the very command the collector has put
 *   into the settings of Claude Code, the way Claude Code starts a hook.
 *
 * And the person's word on what a letter stands for: given by a parameter of the collector, kept as a
 * rule among their rules of Claude Code, carried by every letter as that rule's sign, and gone with
 * the letters.
 *
 * Claude Code itself is played by the test: it writes the transcript of the session, and starts
 * the hooks at the moments Claude Code does. (That a real Claude Code wakes on what the waiter hands
 * it is checked against the program itself, by hand: see the notes in server/waiter.ts.)
 */

import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';

import { letterOf, QUOTE_HEAD, SWITCH } from '../server/letterText.ts';
import { granted } from '../server/lettersRule.ts';
import { WAIT, EVENTS, ASK, ASK_EVENT, ASK_TOOL, gitBash } from '../server/claudeHooks.ts';
import { ROOT, environment, start, removeFolder, botRelay, pause } from '../testkit/programs.ts';

const SESSION = '0a1b2c3d-1111-4222-8333-444455556666';

/**
 * Ends a hook the way Claude Code ends one: the shell and the program it started. (On Windows the
 * program is a process of its own under the shell, and outlives a shell that is ended alone.)
 */
const endHook = (child: ChildProcess) => {
  if (process.platform === 'win32') spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
  else child.kill();
};

let sandbox: string;
before(() => { sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'agentograd-chain-')); });
after(() => removeFolder(sandbox));

const until = async <T>(what: () => T | Promise<T>, ms = 20000) => {
  for (const deadline = Date.now() + ms; Date.now() < deadline;) {
    const found = await what();
    if (found) return found;
    await pause(50);
  }
  return null;
};

describe('what the bot answers, when Telegram cannot be reached just then', () => {
  test('a command and a letter written to the real relay are answered when the connection is back: late, in order, and not lost', { timeout: 60e3 }, async t => {
    const relay = await botRelay(sandbox);
    t.after(() => relay.end());

    relay.outage(true);
    relay.write('/help');
    relay.write('А что с тестами?', undefined, { replyTo: 4040 });
    await pause(1200); // (the bot has taken both by now, and its first attempt to answer has failed)
    assert.deepEqual(relay.messages(), [], 'nothing can be sent while the connection is broken');

    relay.outage(false);
    assert.ok(await until(() => relay.messages().length === 2), relay.printed());
    assert.match(relay.messages()[0], /^\/code — команда для подключения компьютера/);
    assert.equal(relay.messages()[1], 'Компьютер ещё не подключён. Команда для подключения: /code');
    assert.doesNotMatch(relay.printed(), /не удалось обработать сообщение|сообщение не отправлено/, 'no answer was given up');
  });
});

describe('a question of an agent, to Telegram and back', () => {
  test('the whole way, with the real programs: put with buttons, answered by a press, and told to Claude Code by the hook', { timeout: 120e3 }, async t => {
    const home = path.join(sandbox, 'home-of-questions');
    const claudeSettings = path.join(home, '.claude', 'settings.json');
    const transcript = path.join(home, '.claude', 'projects', 'C--work-shop', `${SESSION}.jsonl`);
    fs.mkdirSync(path.dirname(transcript), { recursive: true });
    const writes = (entry: object) => fs.appendFileSync(transcript, `${JSON.stringify({ timestamp: new Date().toISOString(), cwd: 'C:\\work\\shop', ...entry })}\n`);
    /** The agent asks its person: a call of the tool, which Claude Code is about to show in the window. */
    const asks = (id: string, toolInput: object) => writes({ type: 'assistant', uuid: `call-${id}`, message: { id: `m-${id}`, role: 'assistant', model: 'claude-opus-5-5', stop_reason: 'tool_use', content: [{ type: 'tool_use', id, name: ASK_TOOL, input: toolInput }] } });

    const relay = await botRelay(sandbox);
    t.after(() => relay.end());
    const env = environment(home);
    const collector = start([path.join(ROOT, 'collector.ts'), '--server', relay.base, '--code', relay.person.code, '--no-city', '--letters', '--questions'], env);
    t.after(() => collector.end());
    assert.ok(await collector.saw(/На связи\./), collector.printed());
    assert.match(collector.printed(), /Вопросы агентов с вариантами ответа показываю и в Telegram/);

    // ---- questions are on: the collector has put the hook of the asker in, for the one tool that asks ----
    const settings = JSON.parse(fs.readFileSync(claudeSettings, 'utf8'));
    assert.deepEqual(Object.keys(settings.hooks).sort(), [ASK_EVENT, ...EVENTS].sort());
    const [group] = settings.hooks[ASK_EVENT];
    assert.equal(group.matcher, ASK_TOOL);
    const hook = group.hooks[0];
    assert.ok(!('asyncRewake' in hook) && hook.command.includes(` ${ASK}`), JSON.stringify(hook));

    /** Claude Code starts the hook, as it does when the window is about to show the question. */
    function startHook(toolInput: object) {
      const [shell, args]: [string, string[]] = hook.shell === 'powershell'
        ? ['powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', hook.command]]
        : [hook.shell === 'bash' ? gitBash()! : '/bin/sh', ['-c', hook.command]];
      const child = spawn(shell, args, { env: { ...env, CLAUDE_PID: String(process.pid), CLAUDE_CODE_ENTRYPOINT: 'claude-vscode' }, cwd: os.tmpdir(), windowsHide: true });
      let stdout = '';
      child.stdout.setEncoding('utf8').on('data', chunk => { stdout += chunk; });
      child.stdin.end(JSON.stringify({ session_id: SESSION, transcript_path: transcript, cwd: 'C:\\work\\shop', permission_mode: 'auto', hook_event_name: ASK_EVENT, tool_name: ASK_TOOL, tool_input: toolInput }));
      t.after(() => endHook(child));
      return { child, ended: new Promise<{ code: number | null; stdout: string }>(resolve => child.on('close', code => resolve({ code, stdout }))) };
    }

    // ---- a session works, and its agent asks ------------------------------------------------------
    writes({ type: 'user', timestamp: new Date(Date.now() - 90e3).toISOString(), origin: { kind: 'human' }, message: { role: 'user', content: 'Покрась кнопку' } });
    writes({ type: 'api-request', timestamp: new Date(Date.now() - 89e3).toISOString(), querySource: 'sdk', params: { model: 'claude-opus-5-5' } });
    const colour = { questions: [{ question: 'Какой цвет выбрать?', header: 'Цвет', multiSelect: false, options: [{ label: 'Красный', description: 'Тёплый.' }, { label: 'Синий', description: 'Спокойный.' }] }] };
    asks('toolu_ask_1', colour);
    const asker = startHook(colour);

    const question = await until(() => relay.sent().find(message => message.text.startsWith('❓ <b>shop</b> спрашивает: <b>Цвет</b>')));
    assert.ok(question, relay.messages().join('\n---\n'));
    assert.equal(question.text, '❓ <b>shop</b> спрашивает: <b>Цвет</b>\nКакой цвет выбрать?\n\n• <b>Красный</b> — Тёплый.\n• <b>Синий</b> — Спокойный.');
    assert.deepEqual(question.markup!.inline_keyboard.map(([button]) => button.text), ['Красный', 'Синий', '✍ Свой ответ']);

    // ---- the person presses a variant in Telegram: the hook tells Claude Code, which goes on with it ----
    relay.press(question.markup!.inline_keyboard[1][0].callback_data);
    const answered = await Promise.race([asker.ended, pause(20e3).then(() => null)]);
    assert.ok(answered, `the hook did not end with the answer. The bot said:\n${relay.messages().slice(1).join('\n---\n')}\nThe collector printed:\n${collector.printed()}`);
    assert.equal(answered.code, 0);
    assert.match(answered.stdout, /^[\x20-\x7e]+$/);
    assert.deepEqual(JSON.parse(answered.stdout), {
      hookSpecificOutput: { hookEventName: ASK_EVENT, decision: { behavior: 'allow', updatedInput: { ...colour, answers: { 'Какой цвет выбрать?': 'Синий' } } } },
    });
    assert.ok(await relay.told(/^✉️ shop: ответ передан — «Синий»$/), relay.messages().join('\n---\n'));
    assert.equal(relay.messages().filter(text => /ждёт вашего ответа/.test(text)).length, 0, 'the question was announced once, with its variants, and not once more without them');

    // ---- the next question the person answers in the window: Claude Code ends the hook, and a press in Telegram comes too late ----
    writes({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_ask_1', content: 'Your questions have been answered: "Какой цвет выбрать?"="Синий".' }] } });
    writes({ type: 'api-request', querySource: 'sdk', params: { model: 'claude-opus-5-5' } });
    const size = { questions: [{ question: 'Какой размер?', header: 'Размер', multiSelect: false, options: [{ label: 'Малый', description: 'Малый.' }, { label: 'Большой', description: 'Большой.' }] }] };
    asks('toolu_ask_2', size);
    const second = startHook(size);
    const next = await until(() => relay.sent().find(message => /спрашивает: <b>Размер<\/b>/.test(message.text)));
    assert.ok(next, relay.messages().join('\n---\n'));
    endHook(second.child);
    await second.ended;
    relay.press(next.markup!.inline_keyboard[0][0].callback_data);
    // Too late either way, and the person is told so. In which words depends on what the relay knows
    // by the time of the press: that the question is held no more (its computer has reported so: the
    // bot has closed it), or not yet (then the answer goes to the computer, and comes back not needed).
    assert.ok(await relay.told(/^⚠️ shop: ответ не понадобился — на этот вопрос уже ответили в окне сессии, или сессия закрыта\.$|^Этот вопрос уже не ждёт ответа\.$/), relay.messages().join('\n---\n'));
    assert.doesNotMatch(relay.messages().join('\n'), /ответ передан — «Малый»/);

    // ---- questions are turned off: their hook goes, the hooks of the letters stay --------------------
    await collector.end();
    const off = start([path.join(ROOT, 'collector.ts'), '--no-questions', '--no-city'], env);
    t.after(() => off.end());
    assert.ok(await off.saw(/На связи\./), off.printed());
    assert.doesNotMatch(off.printed(), /Вопросы агентов/);
    assert.deepEqual(Object.keys(JSON.parse(fs.readFileSync(claudeSettings, 'utf8')).hooks).sort(), [...EVENTS].sort());
    // (a session opened before still has the hook: its asker leaves at once, and the question is in the window alone)
    await off.end();
    const none = start([path.join(ROOT, 'collector.ts'), '--no-letters', '--no-city'], env);
    t.after(() => none.end());
    assert.ok(await none.saw(/На связи\./), none.printed());
    assert.deepEqual(await startHook(size).ended, { code: 0, stdout: '' });
  });
});

describe('a letter from Telegram to a session, and the answer back', () => {
  test('the whole way, with the real programs', { timeout: 120e3 }, async t => {
    const home = path.join(sandbox, 'home');
    const claudeSettings = path.join(home, '.claude', 'settings.json');
    const transcript = path.join(home, '.claude', 'projects', 'C--work-shop', `${SESSION}.jsonl`);
    fs.mkdirSync(path.dirname(transcript), { recursive: true });
    // (somebody's own settings of Claude Code: they are to come through all of this as they are)
    fs.writeFileSync(claudeSettings, `${JSON.stringify({ model: 'fable', hooks: { Stop: [{ hooks: [{ type: 'command', command: 'their-own-hook' }] }] } }, null, 2)}\n`);

    /** Claude Code writes a line of the session's transcript, now. */
    const writes = (entry: object) => fs.appendFileSync(transcript, `${JSON.stringify({ timestamp: new Date().toISOString(), cwd: 'C:\\work\\shop', ...entry })}\n`);
    const says = (id: string, text: string) => writes({ type: 'assistant', uuid: `end-${id}`, message: { id, role: 'assistant', model: 'claude-fable-5-2', stop_reason: 'end_turn', content: [{ type: 'text', text }] } });
    const asks = () => writes({ type: 'api-request', querySource: 'sdk', params: { model: 'claude-fable-5-2' } });

    const relay = await botRelay(sandbox);
    t.after(() => relay.end());
    const env = environment(home);
    const collector = start([path.join(ROOT, 'collector.ts'), '--server', relay.base, '--code', relay.person.code, '--no-city', '--letters'], env);
    t.after(() => collector.end());
    assert.ok(await collector.saw(/На связи\./), collector.printed());
    assert.match(collector.printed(), /Принимаю сообщения агентам из Telegram/);

    // ---- letters are on: the collector has put its hooks beside the person's own ----------------
    const settings = JSON.parse(fs.readFileSync(claudeSettings, 'utf8'));
    assert.equal(settings.model, 'fable');
    assert.deepEqual(settings.hooks.Stop[0], { hooks: [{ type: 'command', command: 'their-own-hook' }] });
    const hook = settings.hooks.Stop[1].hooks[0];
    assert.deepEqual(EVENTS.map(event => settings.hooks[event].at(-1).hooks[0]), [hook, hook]);
    assert.ok(hook.asyncRewake === true && hook.command.includes(` ${WAIT}`) && hook.command.replace(/\//g, path.sep).includes(path.join(ROOT, 'collector.ts')), JSON.stringify(hook));

    /**
     * Claude Code starts the hook: by the shell the hook names, with the command as it stands in
     * the settings, and what it tells hooks on the input.
     */
    function startHook(event: string): {ended: Promise<{code: number|null, stderr: string}>, child: object} {
      const [shell, args]: [string, string[]] = hook.shell === 'powershell'
        ? ['powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', hook.command]]
        : [hook.shell === 'bash' ? gitBash()! : '/bin/sh', ['-c', hook.command]];
      // (what Claude Code tells its hooks of itself: its process, and that a person runs it, here in VS Code)
      const child = spawn(shell, args, { env: { ...env, CLAUDE_PID: String(process.pid), CLAUDE_CODE_ENTRYPOINT: 'claude-vscode' }, cwd: os.tmpdir(), windowsHide: true });
      let stderr = '';
      child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
      child.stdin.end(JSON.stringify({ session_id: SESSION, transcript_path: transcript, cwd: 'C:\\work\\shop', hook_event_name: event, ...(event === 'Stop' ? { stop_hook_active: false } : { source: 'startup' }) }));
      t.after(() => endHook(child));
      return { child, ended: new Promise<{ code: number | null; stderr: string }>(resolve => child.on('close', code => resolve({ code, stderr }))) };
    }

    // ---- a session is opened, works for a while, and ends its turn ------------------------------
    let waiter = startHook('SessionStart');
    writes({ type: 'user', timestamp: new Date(Date.now() - 90e3).toISOString(), origin: { kind: 'human' }, message: { role: 'user', content: 'Почини вход' } });
    writes({ type: 'api-request', timestamp: new Date(Date.now() - 89e3).toISOString(), querySource: 'sdk', params: { model: 'claude-fable-5-2' } });
    // (the relay has to see the turn run before it can tell that it has ended)
    /** The person asks the bot what the agents do, and reads its answer: whether it names the session. */
    const asked = async () => {
      const before = relay.messages().length;
      relay.write('/status');
      await until(() => relay.messages().length > before);
      return relay.messages().slice(before).some(text => /<b>shop<\/b>/.test(text));
    };
    assert.ok(await until(asked), `the relay knows the session:\n${relay.printed()}`);
    says('m1', 'Вход починил.');
    const earlier = waiter;
    waiter = startHook('Stop');

    const report = await until(() => relay.sent().find(message => /^✅ shop: ход закончен/.test(message.text)));
    assert.ok(report, relay.messages().join('\n---\n'));
    assert.deepEqual(report.markup!.inline_keyboard[0], [{ text: '✍ Ответить', callback_data: `re:${SESSION}` }], 'the session takes letters: a waiter waits in it');
    // the waiter of the start of the session has left quietly: the one of the end of the turn waits now
    assert.deepEqual(await earlier.ended, { code: 0, stderr: '' });

    // ---- the person answers that message in Telegram -------------------------------------------
    relay.write('Что с тестами?\nПокажи `npm test`.', undefined, { replyTo: report.id });
    const handed = await waiter.ended;
    assert.equal(handed.code, 2, handed.stderr);
    assert.ok(handed.stderr.includes('Что с тестами?\nПокажи `npm test`.'), handed.stderr);
    assert.match(handed.stderr, /не ошибка хука, а сообщение пользователя/);
    assert.ok(handed.stderr.includes(`«${QUOTE_HEAD}»`), 'the agent is asked to show the letter in the window of its session');
    const letter = letterOf(handed.stderr);
    assert.ok(letter, 'it carries the mark of a letter');
    assert.ok(await relay.told(/^✉️ shop: сообщение получено\.$/), relay.messages().join('\n---\n'));

    // ---- Claude Code wakes the session with what the hook handed it; the agent answers ------------
    writes({
      type: 'user', origin: { kind: 'task-notification', producer: 'session-task' }, promptSource: 'system',
      message: { role: 'user', content: `<task-notification>\n<summary>Stop hook feedback</summary>\n</task-notification>\n<system-reminder>\nStop hook blocking error from command "Stop": ${handed.stderr}\n</system-reminder>` },
    });
    asks();
    await pause(1500); // (the collector reads the transcript every 600 ms: the relay sees the turn run)
    // (the agent begins with the quote it was asked for: that is how the letter is seen in the window of the session)
    says('m2', `${QUOTE_HEAD}\n> Что с тестами?\n> Покажи \`npm test\`.\n\nВсе 12 тестов зелёные.\n\n\`\`\`\nnpm test\n12 passing\n\`\`\``);
    waiter = startHook('Stop');

    const answer = await until(() => relay.sent().find(message => message.text.startsWith('💬 shop:')));
    assert.ok(answer, relay.messages().join('\n---\n'));
    assert.equal(answer.text, '💬 shop:\nВсе 12 тестов зелёные.\n\n```\nnpm test\n12 passing\n```', 'whole, though the turn took a second and a half; and without the quote of the letter: the person has their own words in Telegram already');
    assert.deepEqual(answer.markup!.inline_keyboard[0], [{ text: '✍ Ответить', callback_data: `re:${SESSION}` }]);

    // ---- the talk goes on: by the button under the answer this time -------------------------------
    relay.press(`re:${SESSION}`);
    const question = await until(() => relay.sent().find(message => /^Напишите сообщение для <b>shop<\/b>/.test(message.text)));
    assert.ok(question, relay.messages().join('\n---\n'));
    relay.write('Спасибо, закоммить.', undefined, { replyTo: question.id });
    const second = await waiter.ended;
    assert.equal(second.code, 2);
    assert.ok(second.stderr.includes('Спасибо, закоммить.'));
    assert.notEqual(letterOf(second.stderr), letter, 'another letter');
    assert.ok(await until(() => relay.messages().filter(text => text === '✉️ shop: сообщение получено.').length === 2));

    // ---- so far a letter was a question or a task, and no more: nobody had said otherwise ----------
    const rule = path.join(home, '.claude', 'rules', 'agentograd-letters.md');
    assert.equal(fs.existsSync(rule), false, 'letters on: no rule of the person\'s is written by that');
    for (const text of [handed.stderr, second.stderr]) {
      assert.doesNotMatch(text, /Знак пользователя/);
      assert.ok(text.includes(`«${SWITCH}»`), 'an agent that will not take «закоммить» from a letter can say where that is changed');
    }

    // ---- the person says that a letter is their own word: their rule, and its sign in every letter --
    await collector.end();
    const worded = start([path.join(ROOT, 'collector.ts'), '--own-word', '--no-city'], env);
    t.after(() => worded.end());
    assert.ok(await worded.saw(/На связи\./), worded.printed());
    assert.match(worded.printed(), /Сообщение из Telegram считается вашим словом/);
    const own = granted(rule);
    assert.ok(own, 'the rule is among the rules of Claude Code of whoever runs the collector');
    waiter = startHook('Stop');
    assert.ok(await until(async () => {
      const before = relay.sent().length;
      relay.write('Коммить и пошли дальше.', undefined, { replyTo: answer.id });
      await until(() => relay.sent().length > before);
      // (taken once the collector is back and the new waiter is seen: until then the bot says why not)
      return relay.sent().slice(before).every(message => !/не на связи|не принимает сообщения|не включены/.test(message.text));
    }, 30e3), relay.messages().join('\n---\n'));
    const signed = await waiter.ended;
    assert.equal(signed.code, 2, signed.stderr);
    assert.deepEqual(signed.stderr.split('\n').slice(0, 2), [`[Агентоград: письмо ${letterOf(signed.stderr)}]`, `Знак пользователя: ${own.sign}`]);
    assert.ok(signed.stderr.includes('Коммить и пошли дальше.'));
    // the word is the rule's, and stays when the collector is started again without a word of it
    await worded.end();
    const again = start([path.join(ROOT, 'collector.ts'), '--no-city'], env);
    t.after(() => again.end());
    assert.ok(await again.saw(/На связи\./), again.printed());
    assert.match(again.printed(), /Сообщение из Telegram считается вашим словом/);
    assert.deepEqual(granted(rule), own);
    await again.end();

    // ---- letters are turned off: the hooks go, the person's own stay, and a waiter does not wait --
    const off = start([path.join(ROOT, 'collector.ts'), '--no-letters', '--no-city'], env);
    t.after(() => off.end());
    assert.ok(await off.saw(/На связи\./), off.printed());
    assert.doesNotMatch(off.printed(), /Принимаю сообщения агентам|считается вашим словом/);
    assert.deepEqual(JSON.parse(fs.readFileSync(claudeSettings, 'utf8')), { model: 'fable', hooks: { Stop: [{ hooks: [{ type: 'command', command: 'their-own-hook' }] }] } });
    assert.equal(fs.existsSync(rule), false, 'the word goes with the letters it was given to');
    assert.deepEqual(await startHook('Stop').ended, { code: 0, stderr: '' }, 'a session opened before still has the hook: its waiter leaves at once');
    // and a letter to the session is refused in words
    relay.write('Ещё вопрос', undefined, { replyTo: answer.id });
    assert.ok(await relay.told(/На том компьютере сообщения агентам не включены|сейчас не принимает сообщения/), relay.messages().join('\n---\n'));
  });
});
