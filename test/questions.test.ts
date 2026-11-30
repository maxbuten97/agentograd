/**
 * The questions agents ask their people with variants to choose from, put to them in Telegram as
 * well as in the window of the session, and the first answer taken:
 *
 *   the box        server/letterbox.ts   a question held by its asker, and the answer beside it;
 *   the asker      server/asker.ts       the hook Claude Code starts when the window is about to show a question;
 *   the hook       server/claudeHooks.ts the third hook of ours in the settings of Claude Code;
 *   the collector  server/collector.ts   the question on the agent's sheet; server/mailroom.ts brings the answer;
 *   the relay      relay/sanitize.ts, relay/notifier.ts, relay/asks.ts, relay/bot.ts: the message with its
 *                  buttons, what is chosen, and the answer on its way back.
 *
 * Nothing here touches the settings of Claude Code or the home of whoever runs the tests.
 */

import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';

import { letterboxAt } from '../server/letterbox.ts';
import { hold, followerOf, itemsOf, answersTo, decisionOf, HOLD_MS } from '../server/asker.ts';
import { install, remove, installed, hookFor, askHookFor, HooksError, WAIT, EVENTS, ASK, ASK_EVENT, ASK_TOOL } from '../server/claudeHooks.ts';
import { setLetters, lettersNow } from '../server/letters.ts';
import { createMailroom } from '../server/mailroom.ts';
import { outgoing } from '../server/collector.ts';
import { createPost } from '../relay/post.ts';
import { cleanFacts } from '../relay/sanitize.ts';
import { createNotifier } from '../relay/notifier.ts';
import { loadTown } from '../relay/town.ts';
import { createAsks, choose, toggle, settle, own, complete, OWN_MAX } from '../relay/asks.ts';
import { createBot } from '../relay/bot.ts';
import { Threads } from '../relay/threads.ts';
import { Hub } from '../relay/hub.ts';
import { Store } from '../relay/store.ts';
import { createCodes } from '../relay/codes.ts';
import { ROOT, environment, removeFolder, pause } from '../testkit/programs.ts';
import type { Activity, Fact, Kind, Question, QuestionItem, Sheet } from '../types/facts.ts';
import type { Fetch } from '../types/fetch.ts';
import type { Letter } from '../relay/post.ts';
import type { Entry } from '../server/jsonl.ts';

/** What Telegram is asked for, as far as these tests read it (the same request has the fields of its method only). */
type Markup = { inline_keyboard: Array<Array<{ text: string; callback_data: string }>>; force_reply?: boolean };
type Params = { chat_id: string; message_id: number; text: string; reply_markup: Markup };
type Taken = { id: number } & Params;
/** What the bot is handed from Telegram (the product types only what the bot reads of it: a message here has more). */
type Update = Parameters<ReturnType<typeof createBot>['handle']>[0];

const SESSION = '0a1b2c3d-1111-4222-8333-444455556666';
const OTHER = 'ffffffff-1111-4222-8333-444455556666';

let sandbox: string;
let folders = 0;
const folder = (name: string) => {
  const dir = path.join(sandbox, `${name}-${++folders}`);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
};
before(() => { sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'agentograd-questions-')); });
after(() => removeFolder(sandbox));

const until = async <T>(what: () => T, ms = 5000) => {
  for (const deadline = Date.now() + ms; Date.now() < deadline;) {
    const found = await what();
    if (found) return found;
    await pause(10);
  }
  return null;
};

/** What an agent calls AskUserQuestion with: one thing asked, two, or one where several variants may be chosen. */
const COLOUR: QuestionItem = { question: 'Какой цвет выбрать?', header: 'Цвет', multiSelect: false, options: [{ label: 'Красный', description: 'Тёплый, яркий.' }, { label: 'Синий', description: 'Спокойный.' }] };
const SIZE: QuestionItem = { question: 'Какой размер?', header: 'Размер', multiSelect: false, options: [{ label: 'Малый', description: 'Малый размер' }, { label: 'Большой', description: 'Большой размер' }] };
const CHECKS: QuestionItem = { question: 'Какие проверки запустить?', header: 'Проверки', multiSelect: true, options: [{ label: 'Тесты', description: 'Запустить тесты' }, { label: 'Линтер', description: 'Запустить линтер' }, { label: 'Сборка', description: 'Собрать проект' }] };
const input = (...questions: unknown[]) => ({ questions });

// ---------------------------------------------------------------------------------------------
// On the computer
// ---------------------------------------------------------------------------------------------

describe('the box: a question held by its asker, and the answer beside it', () => {
  function scene({ living = [7, 50] } = {}) {
    let now = 1e12;
    const alive = new Set(living);
    const box = letterboxAt(folder('box'), { clock: () => now, isAlive: pid => alive.has(pid) });
    box.open();
    return { box, alive, pass: (ms: number) => { now += ms; } };
  }
  const items = itemsOf(input(COLOUR))!;

  test('a question is held while its asker is there, and known by a key', () => {
    const { box, alive } = scene();
    assert.equal(box.asked(SESSION), null);
    const key = box.ask(SESSION, { pid: 7, claude: 50, items });
    assert.match(key, /^[A-Za-z0-9_-]{4,40}$/);
    assert.deepEqual(box.asked(SESSION), { key, items });
    assert.equal(box.asking(SESSION, key), true);
    assert.equal(box.asked(OTHER), null, 'of that session, and of no other');
    assert.equal(box.asked('../not-a-session'), null);
    // the asker is gone (Claude Code ended it: the person answered in the window), or its session is
    alive.delete(7);
    assert.equal(box.asked(SESSION), null);
    alive.add(7);
    alive.delete(50);
    assert.equal(box.asked(SESSION), null);
    alive.add(50);
    assert.deepEqual(box.asked(SESSION), { key, items });
    // a box that is closed holds no question for anybody
    box.close();
    assert.equal(box.asked(SESSION), null);
  });

  test('an answer is put beside the question it is to, and taken by its asker: its mark says so', () => {
    const { box } = scene();
    assert.equal(box.answer(SESSION, 'no-such-key', { id: 'ans-1', answers: ['Красный'] }), false, 'no question is held: an answer is put nowhere');
    const key = box.ask(SESSION, { pid: 7, claude: 50, items });
    assert.equal(box.answered(SESSION, key), null);
    assert.equal(box.answer(SESSION, 'another-key', { id: 'ans-1', answers: ['Красный'] }), false, 'an answer to another question');
    assert.equal(box.stateOf(SESSION, 'ans-1'), 'gone');
    assert.equal(box.answer(SESSION, key, { id: 'ans-1', answers: ['Красный'] }), true);
    assert.equal(box.stateOf(SESSION, 'ans-1'), 'waiting');
    assert.deepEqual(box.answered(SESSION, key), { id: 'ans-1', answers: ['Красный'] });
    assert.equal(box.answered(SESSION, 'another-key'), null);
    // (a waiter of the session takes letters, and never an answer)
    assert.deepEqual(box.waiting(SESSION), []);
    assert.equal(box.take(SESSION, 'ans-1'), false);
    assert.equal(box.takeAnswer(SESSION, 'ans-1'), true);
    assert.equal(box.takeAnswer(SESSION, 'ans-1'), false, 'taken once');
    box.unask(SESSION, key);
    assert.equal(box.stateOf(SESSION, 'ans-1'), 'taken', 'the asker has left with its answer, and the mark says so');
    assert.equal(box.answered(SESSION, key), null);
    assert.equal(box.asked(SESSION), null);
    assert.deepEqual(fs.readdirSync(path.join(box.root, SESSION)), ['ans-1.taken']);
    assert.equal(fs.readFileSync(path.join(box.root, SESSION, 'ans-1.taken'), 'utf8'), '', 'what was answered does not stay on the disk');
    box.drop(SESSION, 'ans-1');
    assert.deepEqual(fs.readdirSync(path.join(box.root, SESSION)), []);
    assert.throws(() => box.answer(SESSION, key, { id: '../x', answers: ['Красный'] }), RangeError);
  });

  test('a file that calls itself an answer and names itself by a number is no answer', () => {
    const { box } = scene();
    const key = box.ask(SESSION, { pid: 7, claude: 50, items });
    // (nobody writes such a file: a name is a text. Taken for an answer, the number would be handed on as the name it is not)
    fs.writeFileSync(path.join(box.root, SESSION, '12345.answer'), JSON.stringify({ id: 12345, key, answers: ['Красный'], at: 1e12 }));
    assert.equal(box.answered(SESSION, key), null);
    // (the same file with its name written as a text is one)
    fs.writeFileSync(path.join(box.root, SESSION, '12345.answer'), JSON.stringify({ id: '12345', key, answers: ['Красный'], at: 1e12 }));
    assert.deepEqual(box.answered(SESSION, key), { id: '12345', answers: ['Красный'] });
  });

  test('an answer nobody took is taken back: of the asker and the collector, one gets it', () => {
    const { box, alive } = scene();
    const key = box.ask(SESSION, { pid: 7, claude: 50, items });
    assert.equal(box.answer(SESSION, key, { id: 'ans-1', answers: ['Синий'] }), true);
    // the asker gives its question up (it was answered in the window): the answer stays for the collector to see
    box.unask(SESSION, key);
    assert.equal(box.asked(SESSION), null);
    assert.equal(box.stateOf(SESSION, 'ans-1'), 'waiting');
    assert.equal(box.withdraw(SESSION, 'ans-1'), true);
    assert.equal(box.stateOf(SESSION, 'ans-1'), 'gone');
    assert.equal(box.takeAnswer(SESSION, 'ans-1'), false, 'withdrawn: nobody takes it after it was said to be lost');
    assert.equal(box.withdraw(SESSION, 'ans-1'), false);
    // taken a moment before the collector would withdraw it: it is not withdrawn, and its mark is there
    const again = box.ask(SESSION, { pid: 7, claude: 50, items });
    box.answer(SESSION, again, { id: 'ans-2', answers: ['Синий'] });
    assert.equal(box.takeAnswer(SESSION, 'ans-2'), true);
    assert.equal(box.withdraw(SESSION, 'ans-2'), false);
    assert.equal(box.stateOf(SESSION, 'ans-2'), 'taken');
    // (an asker that is gone holds nothing: an answer to its question is put nowhere)
    alive.delete(7);
    assert.equal(box.answer(SESSION, again, { id: 'ans-3', answers: ['Синий'] }), false);
    assert.equal(box.stateOf(SESSION, 'ans-3'), 'gone');
  });

  test('a new question in a session takes the place of the old one, and an answer to the old one is no answer to it', () => {
    const { box } = scene();
    const first = box.ask(SESSION, { pid: 7, claude: 50, items });
    box.answer(SESSION, first, { id: 'ans-1', answers: ['Красный'] });
    const second = box.ask(SESSION, { pid: 7, claude: 50, items });
    assert.notEqual(second, first);
    assert.equal(box.asking(SESSION, first), false);
    assert.equal(box.answered(SESSION, second), null);
    box.unask(SESSION, first); // (whoever held the first leaves: it takes nothing of the second with it)
    assert.deepEqual(box.asked(SESSION), { key: second, items });
    // (answers are told apart by the question they name, however many wait)
    box.answer(SESSION, second, { id: 'ans-2', answers: ['Синий'] });
    assert.deepEqual(box.answered(SESSION, second), { id: 'ans-2', answers: ['Синий'] });
    assert.deepEqual(box.answered(SESSION, first), { id: 'ans-1', answers: ['Красный'] }, 'there still, for the collector to take back');
  });

  test('the folder of a session in which a question is held, or an answer is not settled, is not swept away', () => {
    const { box, alive } = scene();
    const key = box.ask(SESSION, { pid: 7, claude: 50, items });
    box.sweep();
    assert.ok(box.asked(SESSION), 'nobody waits for letters there, but a question is held');
    box.answer(SESSION, key, { id: 'ans-1', answers: ['Красный'] });
    alive.delete(7);
    box.sweep();
    assert.equal(fs.existsSync(path.join(box.root, SESSION)), true, 'the collector has not settled the answer yet');
    box.withdraw(SESSION, 'ans-1');
    box.sweep();
    assert.equal(fs.existsSync(path.join(box.root, SESSION)), false);
  });
});

describe('the asker: what it can hold, and what it tells Claude Code', () => {
  test('a question with its variants is held as it was asked', () => {
    assert.deepEqual(itemsOf(input(COLOUR)), [COLOUR]);
    assert.deepEqual(itemsOf(input(COLOUR, CHECKS)), [COLOUR, CHECKS]);
    // (what the tool adds besides — previews, notes — is no part of what is put to the person elsewhere)
    assert.deepEqual(itemsOf({ questions: [{ ...COLOUR, options: COLOUR.options.map(option => ({ ...option, preview: '<b>x</b>' })) }], metadata: { source: 'x' } }), [COLOUR]);
    assert.deepEqual(itemsOf(input({ question: 'Да или нет?', options: [{ label: 'Да' }, { label: 'Нет' }] })), [{ question: 'Да или нет?', header: null, multiSelect: false, options: [{ label: 'Да', description: null }, { label: 'Нет', description: null }] }]);
  });

  test('what is no such question is left to the window', () => {
    for (const none of [
      null, undefined, 'text', [], {}, { questions: 'x' }, { questions: [] }, input(COLOUR, COLOUR, COLOUR, COLOUR, COLOUR),
      input({ ...COLOUR, question: '' }), input({ ...COLOUR, question: 5 }), input({ ...COLOUR, question: 'я'.repeat(1001) }),
      input({ ...COLOUR, options: [] }), input({ ...COLOUR, options: 'x' }), input({ ...COLOUR, options: Array.from({ length: 9 }, (unused, index) => ({ label: `v${index}` })) }),
      input({ ...COLOUR, options: [{ label: '' }, { label: 'Синий' }] }), input({ ...COLOUR, options: [{ description: 'no name' }] }), input({ ...COLOUR, options: [null] }),
      // two variants of one name, two questions of the same words: the answer could not be told
      input({ ...COLOUR, options: [{ label: 'Да' }, { label: 'Да' }] }), input(COLOUR, { ...SIZE, question: COLOUR.question }),
    ]) assert.equal(itemsOf(none), null, JSON.stringify(none));
  });

  test('an answer is one text to each thing asked', () => {
    const items = itemsOf(input(COLOUR, CHECKS));
    assert.deepEqual(answersTo(items!, ['Красный', 'Тесты, Линтер']), ['Красный', 'Тесты, Линтер']);
    assert.deepEqual(answersTo(items!, ['  своими словами  ', 'x']), ['своими словами', 'x']);
    for (const none of [null, undefined, 'Красный', [], ['Красный'], ['Красный', ''], ['Красный', '   '], ['Красный', 5], ['Красный', 'x', 'y'], ['я'.repeat(2001), 'x']]) {
      assert.equal(answersTo(items!, none), null, JSON.stringify(none));
    }
  });

  test('Claude Code is told to go on with what was asked and the answers, in ASCII alone', () => {
    const asked = { ...input(COLOUR, CHECKS), metadata: { source: 'x' } };
    const text = decisionOf(asked, itemsOf(asked)!, ['Красный', 'Тесты, Линтер']);
    assert.match(text, /^[\x20-\x7e]+$/, 'a shell between the hook and Claude Code reads no letter of it in a code page of its own');
    assert.deepEqual(JSON.parse(text), {
      hookSpecificOutput: {
        hookEventName: 'PermissionRequest',
        decision: { behavior: 'allow', updatedInput: { ...asked, answers: { 'Какой цвет выбрать?': 'Красный', 'Какие проверки запустить?': 'Тесты, Линтер' } } },
      },
    });
  });
});

describe('the asker holds a question', () => {
  function scene({ living = [1, 50], holdMs }: { living?: number[]; holdMs?: number } = {}) {
    let now = 1e12;
    const alive = new Set(living);
    const isAlive = (pid: number) => alive.has(pid);
    const box = letterboxAt(folder('box'), { clock: () => now, isAlive });
    const items = itemsOf(input(COLOUR))!;
    const asker = (session = SESSION, more = {}) => hold({ box, session, claude: 50, items, pid: 1, clock: () => now, isAlive, lookMs: 5, holdMs, ...more });
    return { box, asker, alive, items, pass: (ms: number) => { now += ms; } };
  }

  test('where letters are not taken it holds nothing', async () => {
    const { box, asker } = scene();
    assert.equal(await asker(), null);
    assert.equal(fs.existsSync(path.join(box.root, SESSION)), false);
    box.open();
    assert.equal(await asker('../not-a-session'), null);
  });

  test('it leaves with the answer the moment one is there, and leaves nothing behind', async () => {
    const { box, asker, items } = scene();
    box.open();
    const holding = asker();
    const held = (await until(() => box.asked(SESSION)))!;
    assert.deepEqual(held.items, items);
    assert.equal(box.answer(SESSION, held.key, { id: 'ans-1', answers: ['Синий'] }), true);
    assert.deepEqual(await holding, ['Синий']);
    assert.equal(box.asked(SESSION), null);
    assert.equal(box.stateOf(SESSION, 'ans-1'), 'taken');
  });

  test('an answer the collector took back a moment before is not its answer: it holds the question still', async () => {
    const { box, asker } = scene();
    box.open();
    const real = box.takeAnswer;
    // (the collector withdraws the answer between the asker's reading it and taking it)
    box.takeAnswer = (session, id) => {
      box.takeAnswer = real;
      assert.equal(box.withdraw(session, id), true);
      return real.call(box, session, id);
    };
    const holding = asker();
    const held = (await until(() => box.asked(SESSION)))!;
    box.answer(SESSION, held.key, { id: 'ans-1', answers: ['Синий'] });
    await until(() => box.stateOf(SESSION, 'ans-1') === 'gone');
    await pause(30);
    assert.ok(box.asked(SESSION), 'no answer was taken: the question is held on');
    box.answer(SESSION, held.key, { id: 'ans-2', answers: ['Красный'] });
    assert.deepEqual(await holding, ['Красный']);
  });

  test('what is put beside its question and is no answer to it is not taken for one', async () => {
    const { box, asker } = scene();
    box.open();
    const holding = asker();
    const held = (await until(() => box.asked(SESSION)))!;
    box.answer(SESSION, held.key, { id: 'ans-1', answers: ['Красный', 'и ещё что-то'] }); // (more answers than things asked)
    await pause(40);
    assert.ok(box.asked(SESSION), 'it holds the question still');
    assert.equal(box.stateOf(SESSION, 'ans-1'), 'waiting', 'and has not taken that: the collector takes it back');
    box.withdraw(SESSION, 'ans-1');
    box.answer(SESSION, held.key, { id: 'ans-2', answers: ['Красный'] });
    assert.deepEqual(await holding, ['Красный']);
  });

  test('it leaves without a word when another question comes, when letters are turned off, when its session is gone, and when it has held long enough', async () => {
    for (const leave of ['another', 'closed', 'session', 'time']) {
      const { box, asker, alive, pass, items } = scene({ holdMs: 1000 });
      box.open();
      const holding = asker();
      const held = (await until(() => box.asked(SESSION)))!;
      if (leave === 'another') box.ask(SESSION, { pid: 50, claude: 50, items });
      if (leave === 'closed') box.close();
      if (leave === 'session') alive.delete(50);
      if (leave === 'time') pass(1000);
      assert.equal(await holding, null, leave);
      box.open();
      // (one that leaves for good takes its question away; one that is replaced leaves the question of the other)
      assert.equal(Boolean(box.asked(SESSION)), leave === 'another', leave);
      assert.equal(box.asking(SESSION, held.key), false, leave);
    }
    assert.ok(HOLD_MS >= 3600e3, 'a question can be answered hours after it was asked');
  });
});

/** A line of a transcript: the agent calls AskUserQuestion (as a part of the answer `message` of the model). */
const callOf = (id: string, toolInput: unknown, message = `msg-${id}`) => ({ type: 'assistant', uuid: `u-${id}`, message: { id: message, role: 'assistant', content: [{ type: 'tool_use', id, name: 'AskUserQuestion', input: toolInput }] } });
/** The result of a call is written: the person has answered in the window. */
const resultOf = (id: string) => ({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: 'Your questions have been answered.' }] } });
/** A transcript of a session of the test's own, in which the agent has just asked. */
function transcriptWith(toolInput: unknown, before: Entry[] = []) {
  const file = path.join(folder('transcript'), `${SESSION}.jsonl`);
  const lines = [{ type: 'user', message: { role: 'user', content: 'Покрась кнопку' } }, ...before, callOf('toolu_ask_1', toolInput)];
  fs.writeFileSync(file, lines.map(line => `${JSON.stringify(line)}\n`).join(''));
  return file;
}

describe('the asker follows the transcript of its session to see its question answered elsewhere', () => {
  const items = itemsOf(input(COLOUR))!;
  const write = (file: string, ...lines: Entry[]) => fs.appendFileSync(file, lines.map(line => `${JSON.stringify(line)}\n`).join(''));

  test('while the question waits it has not moved on; the result of its call, the person\'s next words, or the model\'s next answer mean it has', () => {
    for (const [what, later, moved] of [
      ['the result of the call', [resultOf('toolu_ask_1')], true],
      ['the person stopped the turn', [{ type: 'user', message: { role: 'user', content: '[Request interrupted by user]' } }], true],
      ['the person wrote something else', [{ type: 'user', origin: { kind: 'human' }, message: { role: 'user', content: 'Не надо, отмена' } }], true],
      ['the next answer of the model', [{ type: 'assistant', message: { id: 'msg-next', role: 'assistant', content: [{ type: 'text', text: 'Дальше.' }] } }], true],
      // what does not mean that: other calls of the same answer of the model and their results, notes of Claude Code, helpers
      ['another call of the same answer', [{ type: 'assistant', message: { id: 'msg-toolu_ask_1', role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_other', name: 'Read', input: {} }] } }], false],
      ['the result of another call', [resultOf('toolu_other')], false],
      ['a note Claude Code makes', [{ type: 'system', subtype: 'informational' }, { type: 'attachment', attachment: {} }, { type: 'user', isMeta: true, message: { role: 'user', content: 'reminder' } }], false],
      ['a helper at work', [{ type: 'assistant', isSidechain: true, message: { id: 'side', role: 'assistant', content: [] } }], false],
      ['nothing', [], false],
    ] as Array<[string, Entry[], boolean]>) {
      const file = transcriptWith(input(COLOUR));
      const follower = followerOf(file, items!)!;
      assert.equal(follower.movedOn(), false, `${what}: the call is there, and nothing after it`);
      write(file, ...later);
      assert.equal(follower.movedOn(), moved, what);
      assert.equal(follower.movedOn(), moved, `${what}: and it stays so`);
    }
  });

  test('the call is told by the words of its questions; it is the last such call that is followed', () => {
    // the same question was asked, and answered, earlier in the session
    const file = transcriptWith(input(COLOUR), [callOf('toolu_old', input(COLOUR), 'msg-old'), resultOf('toolu_old'), { type: 'assistant', message: { id: 'msg-between', role: 'assistant', content: [{ type: 'text', text: 'Спрошу ещё раз.' }] } }]);
    const follower = followerOf(file, items!)!;
    assert.equal(follower.movedOn(), false);
    write(file, resultOf('toolu_old'));
    assert.equal(follower.movedOn(), false, 'the result of the earlier call is not the result of this one');
    write(file, resultOf('toolu_ask_1'));
    assert.equal(follower.movedOn(), true);
    // (however Claude Code has ordered the fields of what is asked: the event names them in another order than the transcript)
    const reordered = { questions: [{ options: COLOUR.options, multiSelect: false, header: COLOUR.header, question: COLOUR.question }] };
    assert.equal(followerOf(transcriptWith(reordered), items!)!.movedOn(), false);
  });

  test('a line is read when it is whole, and only the end of a long transcript is looked through', () => {
    const file = transcriptWith(input(COLOUR));
    const follower = followerOf(file, items!)!;
    const line = JSON.stringify(resultOf('toolu_ask_1'));
    fs.appendFileSync(file, line.slice(0, 40));
    assert.equal(follower.movedOn(), false, 'half a line says nothing yet');
    fs.appendFileSync(file, `${line.slice(40)}\n`);
    assert.equal(follower.movedOn(), true);

    // a long session: the call is among the last things written, and the reading begins in the middle of a line
    const long = path.join(folder('transcript'), `${SESSION}.jsonl`);
    const filler = `${JSON.stringify({ type: 'assistant', message: { id: 'old', role: 'assistant', content: [{ type: 'text', text: 'я'.repeat(300) }] } })}\n`;
    fs.writeFileSync(long, filler.repeat(40) + `${JSON.stringify(callOf('toolu_ask_1', input(COLOUR)))}\n`);
    const tail = followerOf(long, items!, { tailBytes: 2000 })!;
    assert.equal(tail.movedOn(), false);
    write(long, resultOf('toolu_ask_1'));
    assert.equal(tail.movedOn(), true);

    // (the end that is looked through begins exactly with the line of the call: that line is whole, and is read)
    let now = 1e12;
    const callLine = `${JSON.stringify(callOf('toolu_ask_1', input(COLOUR)))}\n`;
    const exact = path.join(folder('transcript'), `${SESSION}.jsonl`);
    fs.writeFileSync(exact, filler.repeat(3) + callLine);
    const edge = followerOf(exact, items!, { tailBytes: Buffer.byteLength(callLine), clock: () => now, findMs: 1000 })!;
    now += 5000;
    assert.equal(edge.movedOn(), false, 'the call is found: it is followed, however long the question waits');
    write(exact, resultOf('toolu_ask_1'));
    assert.equal(edge.movedOn(), true);

    // a line that comes in two parts, cut inside a letter (a letter of the question is two bytes)
    const cut = path.join(folder('transcript'), `${SESSION}.jsonl`);
    fs.writeFileSync(cut, '');
    const split = followerOf(cut, items!, { clock: () => now, findMs: 1000 })!;
    const bytes = Buffer.from(callLine);
    const inside = bytes.indexOf(Buffer.from('Какой')) + 3;
    fs.appendFileSync(cut, bytes.subarray(0, inside));
    assert.equal(split.movedOn(), false);
    fs.appendFileSync(cut, bytes.subarray(inside));
    now += 5000;
    assert.equal(split.movedOn(), false, 'the call is read whole, with every letter of its question');
    write(cut, resultOf('toolu_ask_1'));
    assert.equal(split.movedOn(), true);
  });

  test('what is in the transcript when the asker is started is the past: a call of the same words answered by then is an earlier one', () => {
    // (the agent asks the same again, and the call of this time is not written yet when the hook is started)
    let now = 1e12;
    const file = path.join(folder('transcript'), `${SESSION}.jsonl`);
    fs.writeFileSync(file, '');
    write(file, callOf('toolu_old', input(COLOUR), 'msg-old'), resultOf('toolu_old'));
    const follower = followerOf(file, items!, { clock: () => now, findMs: 1000 })!;
    assert.equal(follower.movedOn(), false, 'the earlier call is not the one to follow');
    now += 500;
    write(file, callOf('toolu_ask_1', input(COLOUR)));
    assert.equal(follower.movedOn(), false);
    now += 5000;
    assert.equal(follower.movedOn(), false, 'the call of this time is written, and followed');
    write(file, resultOf('toolu_ask_1'));
    assert.equal(follower.movedOn(), true);
    // (and where the call of this time never comes, the question cannot be followed)
    const other = path.join(folder('transcript'), `${SESSION}.jsonl`);
    fs.writeFileSync(other, '');
    write(other, callOf('toolu_old', input(COLOUR), 'msg-old'), resultOf('toolu_old'));
    const never = followerOf(other, items!, { clock: () => now, findMs: 1000 })!;
    assert.equal(never.movedOn(), false);
    now += 1000;
    assert.equal(never.movedOn(), true);
  });

  test('a session that cannot be followed: no transcript, or no such call in it in time', () => {
    for (const none of [undefined, null, '', 5, path.join(sandbox, 'no-such-transcript.jsonl')]) assert.equal(followerOf(none, items!), null, String(none));
    let now = 1e12;
    const file = path.join(folder('transcript'), `${SESSION}.jsonl`);
    fs.writeFileSync(file, `${JSON.stringify({ type: 'user', message: { role: 'user', content: 'Привет' } })}\n`);
    const follower = followerOf(file, items!, { clock: () => now, findMs: 1000 })!;
    assert.equal(follower.movedOn(), false, 'the call may be written a moment after the hook is started');
    now += 999;
    assert.equal(follower.movedOn(), false);
    now += 1;
    assert.equal(follower.movedOn(), true, 'not there in time: nothing would tell when the question is answered');
    // the call comes in time, though late: it is followed from then on
    const late = path.join(folder('transcript'), `${SESSION}.jsonl`);
    fs.writeFileSync(late, '');
    const waiting = followerOf(late, items!, { clock: () => now, findMs: 1000 })!;
    now += 500;
    assert.equal(waiting.movedOn(), false);
    write(late, callOf('toolu_ask_1', input(COLOUR)));
    now += 5000;
    assert.equal(waiting.movedOn(), false);
    // the transcript is removed: so is its session
    fs.rmSync(late);
    assert.equal(waiting.movedOn(), true);
  });

  test('the asker that holds a question leaves when it has moved on, and takes no answer that came after', async () => {
    const box = letterboxAt(folder('box'), { isAlive: () => true });
    box.open();
    let moved = false;
    const holding = hold({ box, session: SESSION, claude: null, items, pid: 1, lookMs: 5, movedOn: () => moved });
    const held = (await until(() => box.asked(SESSION)))!;
    moved = true;
    box.answer(SESSION, held.key, { id: 'ans-1', answers: ['Красный'] }); // (pressed in Telegram a moment after the window had answered)
    assert.equal(await holding, null);
    assert.equal(box.asked(SESSION), null);
    assert.equal(box.stateOf(SESSION, 'ans-1'), 'waiting', 'not taken: the collector sees that nobody will, and says so');
  });
});

describe('the asker as the program Claude Code starts', () => {
  /** Starts the asker as a hook is started: what Claude Code tells a hook comes on its input. */
  function startAsker(lettersDir: string, told: string, more: Record<string, string> = {}) {
    const child = spawn(process.execPath, [path.join(ROOT, 'collector.ts'), ASK], {
      env: environment(folder('home'), { AGENTOGRAD_LETTERS_DIR: lettersDir, CLAUDE_CODE_ENTRYPOINT: 'claude-vscode', ...more }), cwd: os.tmpdir(), windowsHide: true,
    });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8').on('data', chunk => { stdout += chunk; });
    child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
    child.stdin.end(told);
    return { child, ended: new Promise<{ code: number | null; stdout: string; stderr: string }>(resolve => child.on('close', code => resolve({ code, stdout, stderr }))) };
  }
  /**
   * What Claude Code tells the hook of the event (as 2.1.332 does: the session, its transcript and what
   * is asked, and not which call it is). The transcript is one of the test's own, with the call in it.
   */
  const told = (toolInput: unknown, more = {}) => JSON.stringify({
    session_id: SESSION, transcript_path: transcriptWith(toolInput), cwd: 'C:\\work', permission_mode: 'auto', hook_event_name: 'PermissionRequest', tool_name: 'AskUserQuestion', tool_input: toolInput, ...more,
  });

  test('it holds the question in the box and, answered there, tells Claude Code the answer on stdout with code 0', async t => {
    const dir = folder('box');
    const box = letterboxAt(dir);
    box.open();
    const asked = input(COLOUR, CHECKS);
    const asker = startAsker(dir, told(asked));
    t.after(() => asker.child.kill());
    const held = (await until(() => box.asked(SESSION), 10000))!;
    assert.ok(held, 'the asker holds the question');
    assert.deepEqual(held.items, [COLOUR, CHECKS]);
    assert.equal(box.answer(SESSION, held.key, { id: 'ans-1', answers: ['Синий', 'Тесты, Сборка'] }), true);
    const { code, stdout, stderr } = await asker.ended;
    assert.deepEqual([code, stderr], [0, '']);
    assert.match(stdout, /^[\x20-\x7e]+$/);
    assert.deepEqual(JSON.parse(stdout).hookSpecificOutput, {
      hookEventName: 'PermissionRequest',
      decision: { behavior: 'allow', updatedInput: { ...asked, answers: { 'Какой цвет выбрать?': 'Синий', 'Какие проверки запустить?': 'Тесты, Сборка' } } },
    });
    assert.equal(box.asked(SESSION), null);
    assert.deepEqual(fs.readdirSync(path.join(dir, SESSION)), ['ans-1.taken'], 'the mark of the answer it took is all that is left: the collector tells the relay of it');
  });

  test('answered in the window: it sees the turn go on in the transcript, and leaves without a word', async t => {
    const dir = folder('box');
    const box = letterboxAt(dir);
    box.open();
    const asked = input(COLOUR);
    const transcript = transcriptWith(asked);
    const asker = startAsker(dir, told(asked, { transcript_path: transcript }));
    t.after(() => asker.child.kill());
    const held = (await until(() => box.asked(SESSION), 10000))!;
    assert.ok(held, 'the asker holds the question');
    // (Claude Code writes the result of the call: the person has chosen in the window. It does not end the hook.)
    fs.appendFileSync(transcript, `${JSON.stringify(resultOf('toolu_ask_1'))}\n`);
    assert.deepEqual(await asker.ended, { code: 0, stdout: '', stderr: '' });
    assert.equal(box.asked(SESSION), null);
    assert.deepEqual(fs.readdirSync(path.join(dir, SESSION)), [], 'and what it held is cleared away by itself');
  });

  test('a question whose session cannot be followed is not held at all', async () => {
    const dir = folder('box');
    letterboxAt(dir).open();
    for (const transcript of ['no-such-file.jsonl', undefined, 5]) {
      assert.deepEqual(await startAsker(dir, told(input(COLOUR), { transcript_path: transcript })).ended, { code: 0, stdout: '', stderr: '' }, String(transcript));
    }
    assert.deepEqual(fs.readdirSync(dir), ['open']);
  });

  test('it leaves quietly, and at once, where there is nothing for it to hold', async () => {
    const dir = folder('box');
    // letters are off
    assert.deepEqual(await startAsker(dir, told(input(COLOUR))).ended, { code: 0, stdout: '', stderr: '' });
    const box = letterboxAt(dir);
    box.open();
    for (const [what, given, more] of [
      ['another tool', told(input(COLOUR), { tool_name: 'Bash' }), {}],
      ['a question it cannot hold', told({ questions: [] }), {}],
      ['no session', told(input(COLOUR), { session_id: '../x' }), {}],
      ['nothing it can read', 'not json', {}],
      // (a run of a program: nobody is there to answer from anywhere, and the run is not to be held up)
      ['a session nobody keeps open', told(input(COLOUR)), { CLAUDE_CODE_ENTRYPOINT: 'sdk-cli' }],
    ] as Array<[string, string, Record<string, string>]>) {
      assert.deepEqual(await startAsker(dir, given, more).ended, { code: 0, stdout: '', stderr: '' }, what);
    }
    assert.deepEqual(fs.readdirSync(dir), ['open'], 'and it has written nothing');
  });

  test('the usage of the collector names the switch; without the letters it is a mistake that changes nothing', () => {
    const home = folder('home');
    const started = (args: string[]) => spawnSync(process.execPath, [path.join(ROOT, 'collector.ts'), ...args], { env: environment(home, { TZ: 'UTC' }), cwd: ROOT, encoding: 'utf8', timeout: 60000, windowsHide: true });
    const help = started(['--help']);
    assert.equal(help.status, 0);
    for (const said of ['--questions', '--no-questions', 'кто\n                     первый']) assert.ok(help.stdout.includes(said), said);
    const paired = ['--code', 'ag1.test.1.code', '--server', 'http://relay.example.test', '--no-city'];
    const alone = started([...paired, '--questions']);
    assert.equal(alone.status, 2, alone.stderr);
    assert.match(alone.stderr, /--questions действует только вместе с сообщениями агентам: добавьте --letters/);
    assert.equal(started([...paired, '--letters', '--questions', '--no-questions']).status, 2);
    assert.equal(fs.existsSync(path.join(home, '.claude')), false);
  });
});

describe('the hook of the asker in the settings of Claude Code', () => {
  const HOW = { node: 'C:\\Program Files\\nodejs\\node.exe', program: 'C:\\Агентоград\\collector.ts', platform: 'win32', bash: true };
  const fileIn = (dir: string) => path.join(dir, '.claude', 'settings.json');
  const read = (file: string) => JSON.parse(fs.readFileSync(file, 'utf8'));

  test('an ordinary hook of PermissionRequest for the tool AskUserQuestion, given as long as a question is held', () => {
    const hook = askHookFor(HOW);
    assert.deepEqual(hook, { type: 'command', timeout: HOLD_MS / 1000, shell: 'bash', command: `'C:/Program Files/nodejs/node.exe' 'C:/Агентоград/collector.ts' ${ASK}` });
    assert.equal('asyncRewake' in hook, false, 'Claude Code waits for it, beside the question it shows in the window: its answer is taken');
    assert.deepEqual([ASK_EVENT, ASK_TOOL], ['PermissionRequest', 'AskUserQuestion']);
    assert.notEqual(ASK, WAIT);
    // (a Windows without Git: by PowerShell, which ends as the program ended)
    assert.equal(askHookFor({ ...HOW, bash: false }).command, `& 'C:\\Program Files\\nodejs\\node.exe' 'C:\\Агентоград\\collector.ts' ${ASK}; exit $LASTEXITCODE`);
  });

  test('put in beside the hooks of the letters when questions are wanted, and taken out when they are not', () => {
    const file = fileIn(folder('home'));
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const theirs = { hooks: [{ type: 'command', command: 'their-own-hook' }] };
    // (whatever else the person keeps there — their rules for the check of the mode `auto`, say — is not ours to touch)
    const own = { model: 'fable', autoMode: { environment: ['$defaults', 'their own words'], allow: ['$defaults', 'their own exception'] } };
    fs.writeFileSync(file, JSON.stringify({ ...own, hooks: { PermissionRequest: [{ matcher: 'Bash', ...theirs }], Stop: [theirs] } }, null, 2));

    install(file, HOW, { questions: true });
    const settings = read(file);
    assert.deepEqual([Object.keys(settings), settings.autoMode], [['model', 'autoMode', 'hooks'], own.autoMode]);
    assert.deepEqual(Object.keys(settings.hooks), ['PermissionRequest', 'Stop', 'SessionStart']);
    assert.deepEqual(settings.hooks.PermissionRequest, [{ matcher: 'Bash', ...theirs }, { matcher: ASK_TOOL, hooks: [askHookFor(HOW)] }], 'for that one tool, beside whatever else the person has there');
    assert.deepEqual(EVENTS.map(event => settings.hooks[event].at(-1)), [{ hooks: [hookFor(HOW)] }, { hooks: [hookFor(HOW)] }]);
    assert.equal(installed(file, HOW, { questions: true }), true);
    assert.equal(installed(file, HOW), false, 'in, but not as they would be put in without the questions');
    const before = fs.readFileSync(file, 'utf8');
    install(file, HOW, { questions: true });
    assert.equal(fs.readFileSync(file, 'utf8'), before, 'put in twice: nothing is written');

    // questions are wanted no more: the asker goes, the waiters stay
    install(file, HOW);
    assert.deepEqual(read(file).hooks.PermissionRequest, [{ matcher: 'Bash', ...theirs }]);
    assert.deepEqual([installed(file, HOW), installed(file, HOW, { questions: true })], [true, false]);

    // letters are off: every hook of ours goes, wherever it is; the person's own stay
    install(file, HOW, { questions: true });
    remove(file);
    assert.deepEqual(read(file), { ...own, hooks: { PermissionRequest: [{ matcher: 'Bash', ...theirs }], Stop: [theirs] } });
  });

  test('a hook of ours for other tools, or at another event, is not what is wanted: put right', () => {
    const file = fileIn(folder('home'));
    fs.mkdirSync(path.dirname(file), { recursive: true });
    // (as a hand, or an older version, might have left it: the asker for every tool, and at an event of its own)
    fs.writeFileSync(file, JSON.stringify({ hooks: { PermissionRequest: [{ hooks: [askHookFor(HOW)] }], PreToolUse: [{ matcher: ASK_TOOL, hooks: [askHookFor(HOW)] }] } }));
    assert.equal(installed(file, HOW, { questions: true }), false);
    install(file, HOW, { questions: true });
    const settings = read(file);
    assert.equal('PreToolUse' in settings.hooks, false);
    assert.deepEqual(settings.hooks.PermissionRequest, [{ matcher: ASK_TOOL, hooks: [askHookFor(HOW)] }]);
    assert.equal(installed(file, HOW, { questions: true }), true);
  });

  test('letters with questions: on, both kinds of hooks are in; without the letters, neither', () => {
    const home = folder('home');
    const place = { claudeSettings: fileIn(home), claudeRule: path.join(home, '.claude', 'rules', 'agentograd-letters.md'), lettersDir: path.join(home, '.agentograd', 'letters'), node: process.execPath, program: path.join(ROOT, 'collector.ts') };
    setLetters(true, place, { questions: true });
    assert.deepEqual(Object.keys(read(place.claudeSettings).hooks).sort(), ['PermissionRequest', 'SessionStart', 'Stop']);
    assert.equal(lettersNow(place, { questions: true }).on, true);
    assert.equal(lettersNow(place).on, false, 'the hooks are not as a person without questions would have them');
    setLetters(true, place);
    assert.deepEqual(Object.keys(read(place.claudeSettings).hooks).sort(), ['SessionStart', 'Stop']);
    setLetters(true, place, { questions: true });
    setLetters(false, place, { questions: true });
    assert.deepEqual(read(place.claudeSettings), {});
    fs.writeFileSync(place.claudeSettings, '{ broken');
    assert.throws(() => setLetters(true, place, { questions: true }), HooksError);
  });
});

describe('the collector: the question on the sheet of its agent', () => {
  const sheet = (id: string, more: Partial<Sheet> = {}) => ({ id, role: 'main', parentId: null, title: 'Title', agentType: null, finished: false, project: 'shop', branch: 'main', activity: null, pending: [] as Activity[], recent: [] as Activity[], report: null, letter: null, answer: null, ...more } as Sheet);
  const question = { key: 'Qk3_x-9Zq1ab', items: [COLOUR] };

  test('where questions are held for Telegram, an agent that holds one is sent with it; a helper never', () => {
    const facts = [sheet(SESSION), sheet(OTHER), sheet(`${SESSION}/agent-1`, { role: 'sub', parentId: SESSION })];
    const sent = outgoing(facts, { detail: 'none' }, () => true, session => (session === SESSION ? question : null));
    assert.deepEqual(sent.map(fact => [fact.asksHere, fact.question]), [[true, question], [true, null], [false, null]]);
    assert.equal(sent[0].project, null, 'at the level of no names the question goes all the same: it was asked for');
  });

  test('where they are not, nothing of a question leaves the computer', () => {
    for (const sent of [outgoing([sheet(SESSION)], { detail: 'full' }, () => true), outgoing([sheet(SESSION)], { detail: 'full' }, () => true, null), outgoing([sheet(SESSION)], { detail: 'full' }, null)]) {
      assert.deepEqual([sent[0].asksHere, sent[0].question], [false, null]);
    }
  });
});

describe('the mailroom brings the answer to a question', () => {
  const PERSON = '4242';
  const MACHINE = 'pc-1';
  function office({ living = [7] } = {}) {
    const alive = new Set(living);
    const box = letterboxAt(folder('box'), { isAlive: pid => alive.has(pid) });
    box.open();
    const outcomes: string[] = [];
    const post = createPost({ outcome: (userId, letter, outcome) => outcomes.push(`${letter.text}: ${outcome}`), holdMs: 80 });
    const fetch: Fetch = async (url, options) => {
      const body = JSON.parse(options!.body!);
      return { ok: true, status: 200, json: async () => ({ letters: await post.ask(PERSON, body.machine, body) }) };
    };
    const mailroom = createMailroom({ server: 'http://relay.test', code: 'the-code', machine: MACHINE, box, fetch, pace: { retryMs: 40, lookMs: 10, waitingAfterMs: 120, keepMs: 600, answerWaitMs: 150 }, say: () => {} });
    const answer = (key: string, answers: string[], text = answers.join('; ')) => post.send(PERSON, MACHINE, { agent: SESSION, name: 'shop', text, question: { key, answers } });
    return { box, post, mailroom, answer, outcomes, alive };
  }
  const items = itemsOf(input(COLOUR))!;

  test('put beside the question that is held, taken by the asker, and the relay is told: once', async t => {
    const { box, mailroom, answer, outcomes } = office();
    t.after(() => mailroom.stop());
    mailroom.start();
    const key = box.ask(SESSION, { pid: 7, claude: null, items });
    answer(key, ['Красный']);
    const given = (await until(() => box.answered(SESSION, key)))!;
    assert.deepEqual(given.answers, ['Красный']);
    assert.deepEqual(outcomes, [], 'not taken yet: nothing is said');
    // (the asker takes it, tells Claude Code, and leaves)
    assert.equal(box.takeAnswer(SESSION, given.id), true);
    box.unask(SESSION, key);
    assert.ok(await until(() => outcomes.length === 1), outcomes.join(' | '));
    await pause(120);
    assert.deepEqual(outcomes, ['Красный: taken']);
    assert.deepEqual(fs.readdirSync(path.join(box.root, SESSION)), [], 'the relay has heard: the mark goes too');
    assert.deepEqual(mailroom.asked(SESSION), null);
  });

  test('taken while the collector was not there: started anew, it finds the mark, and says taken', async t => {
    const { box, post, answer, outcomes } = office();
    const mailroomAt = () => createMailroom({ server: 'http://relay.test', code: 'the-code', machine: MACHINE, box, fetch: async (url, options) => {
      const body = JSON.parse(options!.body!);
      return { ok: true, status: 200, json: async () => ({ letters: await post.ask(PERSON, body.machine, body) }) };
    }, pace: { retryMs: 40, lookMs: 10, answerWaitMs: 150 }, say: () => {} });
    const first = mailroomAt();
    first.start();
    const key = box.ask(SESSION, { pid: 7, claude: null, items });
    answer(key, ['Красный']);
    const given = (await until(() => box.answered(SESSION, key)))!;
    first.stop();
    await pause(30);
    box.takeAnswer(SESSION, given.id);
    box.unask(SESSION, key);
    assert.deepEqual(outcomes, []);
    // (the relay names the letter again: it has not heard what became of it)
    const second = mailroomAt();
    t.after(() => second.stop());
    second.start();
    assert.ok(await until(() => outcomes.length === 1), outcomes.join(' | '));
    await pause(120);
    assert.deepEqual(outcomes, ['Красный: taken']);
    assert.deepEqual(fs.readdirSync(path.join(box.root, SESSION)), []);
  });

  test('taken by the asker a moment before it would be taken back: it is not said to be lost', async t => {
    const { box, mailroom, answer, outcomes } = office();
    t.after(() => mailroom.stop());
    const key = box.ask(SESSION, { pid: 7, claude: null, items });
    // (the asker takes its answer between the collector's look at it and the taking back)
    const withdraw = box.withdraw;
    box.withdraw = (session, id) => {
      box.takeAnswer(session, id);
      return withdraw.call(box, session, id);
    };
    mailroom.start();
    answer(key, ['Красный']);
    assert.ok(await until(() => outcomes.length === 1, 3000), outcomes.join(' | '));
    assert.deepEqual(outcomes, ['Красный: taken']);
  });

  test('an answer to a question nobody holds any more is not needed, and is put nowhere', async t => {
    const { box, mailroom, answer, outcomes, alive } = office();
    t.after(() => mailroom.stop());
    mailroom.start();
    // no question at all (the person answered in the window, and Claude Code has ended the asker)
    answer('Qk3_x-9Zq1ab', ['Красный'], 'нет вопроса');
    // another question is held there by now
    const key = box.ask(SESSION, { pid: 7, claude: null, items });
    answer('another-key-1', ['Красный'], 'другой вопрос');
    // what is no answer: to more things than can be asked, of no words
    answer(key, ['a', 'b', 'c', 'd', 'e'], 'слишком много');
    answer(key, [''], 'пусто');
    assert.ok(await until(() => outcomes.length === 4), outcomes.join(' | '));
    assert.deepEqual(outcomes.sort(), ['другой вопрос: nobody', 'нет вопроса: nobody', 'пусто: nobody', 'слишком много: nobody']);
    assert.equal(box.answered(SESSION, key), null);
    assert.deepEqual(mailroom.asked(SESSION), { key, items }, 'the question that is held is held still');

    // the asker goes while its answer is beside it: the window was first
    answer(key, ['Синий'], 'окно успело раньше');
    await until(() => box.answered(SESSION, key));
    alive.delete(7);
    assert.ok(await until(() => outcomes.includes('окно успело раньше: nobody')), outcomes.join(' | '));
    await pause(120);
    assert.deepEqual(fs.readdirSync(path.join(box.root, SESSION)), ['question.json'], 'the answer nobody took does not stay (what an asker that was ended left is nobody\'s question, and goes with its session)');
    assert.equal(mailroom.asked(SESSION), null);

    // the asker gives the question up itself (it has seen the turn go on) while an answer is on its way
    alive.add(7);
    const next = box.ask(SESSION, { pid: 7, claude: null, items });
    answer(next, ['Синий'], 'и снова окно');
    await until(() => box.answered(SESSION, next));
    box.unask(SESSION, next);
    assert.ok(await until(() => outcomes.includes('и снова окно: nobody')), outcomes.join(' | '));
    await pause(120);
    assert.deepEqual(fs.readdirSync(path.join(box.root, SESSION)), []);
  });

  test('an asker that is there and does not take its answer is as good as gone', async t => {
    const { box, mailroom, answer, outcomes } = office();
    t.after(() => mailroom.stop());
    mailroom.start();
    const key = box.ask(SESSION, { pid: 7, claude: null, items });
    answer(key, ['Красный']);
    assert.ok(await until(() => outcomes.length === 1, 3000), outcomes.join(' | '));
    assert.deepEqual(outcomes, ['Красный: nobody']);
  });
});

// ---------------------------------------------------------------------------------------------
// At the relay
// ---------------------------------------------------------------------------------------------

const T0 = 1800000000000;
const SEC = 1000;
const call = (kind: Kind, tool: string, at: number, detail: string | null = null): Activity => ({ id: `${tool}@${at}`, kind, tool, detail, detailType: detail === null ? null : 'text', at, failed: false });
const sheet = (overrides: Partial<Fact> = {}) => ({
  id: SESSION, role: 'main', parentId: null, title: 'Корзина V3', agentType: null, finished: false, project: 'shop', branch: 'main', model: 'claude-opus-5-5',
  entrypoint: 'claude-vscode', phase: 'thinking', ended: null, error: null, activity: null, pending: [] as Activity[], apiRetry: null, lastEventAt: T0, turnStartedAt: T0, recent: [] as Activity[],
  turn: { calls: 1, failed: 0, files: 0 }, report: null, takesLetters: true, letter: null, answer: null, asksHere: false, question: null, ...overrides,
} as Fact);
/** An agent that has asked its person a question, and waits. */
const asking = (at: number, overrides: Partial<Fact> = {}) => {
  const asked = call('ask', 'AskUserQuestion', at);
  return sheet({ phase: 'tool', pending: [asked], activity: asked, recent: [asked], lastEventAt: at, ...overrides });
};
const QUESTION: Question = { key: 'Qk3_x-9Zq1ab', items: [COLOUR] };

describe('what of a question comes through from a collector', () => {
  const wire = (value: unknown) => JSON.parse(JSON.stringify(value));
  const cleaned = (overrides?: object) =>cleanFacts(wire([asking(T0, { asksHere: true, question: QUESTION, ...overrides })]), 0)![0];

  test('all of it, for an agent whose computer says that it holds such questions', () => {
    assert.deepEqual([cleaned().asksHere, cleaned().question], [true, QUESTION]);
    assert.deepEqual(cleaned({ question: { key: QUESTION.key, items: [COLOUR, CHECKS], more: 'x' } }).question, { key: QUESTION.key, items: [COLOUR, CHECKS] });
    // not of a helper, and not from a computer that does not say it holds questions
    assert.deepEqual([cleaned({ role: 'sub', parentId: OTHER }).asksHere, cleaned({ role: 'sub', parentId: OTHER }).question], [false, null]);
    for (const asksHere of [false, undefined, 'yes', 1]) assert.deepEqual([cleaned({ asksHere }).asksHere, cleaned({ asksHere }).question], [false, null], String(asksHere));
    assert.deepEqual([cleaned({ question: null }).asksHere, cleaned({ question: null }).question], [true, null]);
  });

  test('a question that is not all there is no question', () => {
    const variant = { ...COLOUR };
    for (const question of [
      'text', 5, [], {}, { key: 'x', items: [variant] }, { key: '../x/../x', items: [variant] }, { key: QUESTION.key }, { key: QUESTION.key, items: [] }, { key: QUESTION.key, items: 'x' },
      { key: QUESTION.key, items: [variant, variant, variant, variant, variant] }, { key: QUESTION.key, items: [null] }, { key: QUESTION.key, items: [{ ...variant, question: '' }] },
      { key: QUESTION.key, items: [{ ...variant, question: 5 }] }, { key: QUESTION.key, items: [{ ...variant, options: [] }] }, { key: QUESTION.key, items: [{ ...variant, options: 'x' }] },
      { key: QUESTION.key, items: [{ ...variant, options: [{ label: '' }] }] }, { key: QUESTION.key, items: [{ ...variant, options: [{ label: 'Да' }, { label: 'Да' }] }] },
      { key: QUESTION.key, items: [{ ...variant, options: Array.from({ length: 9 }, (unused, index) => ({ label: `v${index}` })) }] },
      // (one part that is whole does not make a question of the rest)
      { key: QUESTION.key, items: [variant, { ...variant, options: [] }] },
    ]) assert.equal(cleaned({ question }).question, null, JSON.stringify(question));
  });

  test('its words are cut to size, and nothing in them but what is there to be read', () => {
    const long = 'я'.repeat(5000);
    const { items: [item] } = cleaned({ question: { key: QUESTION.key, items: [{ question: `${long}`, header: long, multiSelect: 'yes', options: [{ label: 'Да', description: long }, { label: 'Нет', description: 5 }] }] } }).question!;
    assert.deepEqual([item.question.length <= 1000, item.header!.length <= 80, item.options[0].description!.length <= 600], [true, true, true]);
    assert.equal(item.multiSelect, false, 'only a plain yes is a yes');
    assert.deepEqual(item.options[1], { label: 'Нет', description: null });
    // the lines of a question stay lines; nothing else of a control does
    assert.equal(cleaned({ question: { key: QUESTION.key, items: [{ ...COLOUR, question: 'Первая строка.\nВторая\tстрока.\u0007' }] } }).question!.items[0].question, 'Первая строка.\nВторая строка.');
  });
});

describe('the name of a variant goes back to the agent as its answer', () => {
  const wire = (value: unknown) => JSON.parse(JSON.stringify(value));
  const withNames = (names: string[]) => cleanFacts(wire([asking(T0, { asksHere: true, question: { key: QUESTION.key, items: [{ ...COLOUR, options: names.map(label => ({ label, description: null })) }] } })]), 0)![0].question;
  const char = (code: number) => String.fromCharCode(code);

  test('a name the relay would have to rewrite makes no question: the agent would be answered with another name than its own', () => {
    for (const name of ['я'.repeat(201), `б${char(0x202e)}в`, `б${char(0)}в`, `б${char(10)}в`, `б${char(9)}в`, 'б  в', ' б', 'б ', `б${char(0xa0)}в`]) {
      assert.equal(withNames([name, 'Нет']), null, JSON.stringify(name));
    }
  });

  test('a name of one line and plain spaces comes through as it is, to the letter', () => {
    const names = ['Да, конечно', 'Вариант №2 (быстрый)', 'ёмодзи 🙂 тоже', '<b>не разметка</b>', 'x'.repeat(200)];
    assert.deepEqual(withNames(names)!.items[0].options.map(option => option.label), names);
  });

  test('what the asker of the computer holds is what the relay puts to the person: the same parts, the same names', () => {
    const asked = input(COLOUR, CHECKS, { question: 'Да или нет?', options: [{ label: 'Да' }, { label: 'Нет' }] });
    const items = itemsOf(asked)!;
    assert.deepEqual(cleanFacts(wire([asking(T0, { asksHere: true, question: { key: QUESTION.key, items } })]), 0)![0].question, { key: QUESTION.key, items });
  });
});

describe('the notifier: an agent that asks is announced with its question, where its computer holds it', () => {
  let deps: Awaited<ReturnType<typeof loadTown>>;
  before(async () => { deps = await loadTown(); });
  const notifier = () => createNotifier({ ...deps, minTurnMs: 30 * SEC });
  const unwatched = { watched: false };

  test('with the question, at once, and once', () => {
    const it = notifier();
    const news = it.review('u', [asking(T0, { asksHere: true, question: QUESTION })], T0 + SEC, unwatched);
    assert.equal(news.length, 1);
    assert.deepEqual(news[0].ask, { ...QUESTION, name: 'shop' });
    assert.deepEqual([news[0].agent, news[0].text.split('\n')[0]], [SESSION, '❓ shop: ждёт вашего ответа'], 'what is said where the question cannot be put with buttons');
    assert.deepEqual(it.review('u', [asking(T0, { asksHere: true, question: QUESTION })], T0 + 20 * SEC, unwatched), []);
  });

  test('the question comes a moment after the sheet shows that the agent asks: it is waited for, and nothing is said twice', () => {
    const it = notifier();
    assert.deepEqual(it.review('u', [asking(T0, { asksHere: true })], T0 + 500, unwatched), [], 'the variants are on their way');
    assert.deepEqual(it.review('u', [asking(T0, { asksHere: true })], T0 + 2 * SEC, unwatched), []);
    const news = it.review('u', [asking(T0, { asksHere: true, question: QUESTION })], T0 + 2500, unwatched);
    assert.deepEqual(news.map(one => one.ask), [{ ...QUESTION, name: 'shop' }]);
    assert.deepEqual(it.review('u', [asking(T0, { asksHere: true, question: QUESTION })], T0 + 30 * SEC, unwatched), []);
  });

  test('it does not come (the question is in the window alone): the agent is announced without it, late but not never', () => {
    const it = notifier();
    assert.deepEqual(it.review('u', [asking(T0, { asksHere: true })], T0 + 500, unwatched), []);
    assert.deepEqual(it.review('u', [asking(T0, { asksHere: true })], T0 + 3500, unwatched), []);
    const news = it.review('u', [asking(T0, { asksHere: true })], T0 + 5 * SEC, unwatched);
    assert.deepEqual(news.map(one => [one.text, 'ask' in one]), [['❓ shop: ждёт вашего ответа', false]]);
    // and if the question does come after that, it is not announced a second time
    assert.deepEqual(it.review('u', [asking(T0, { asksHere: true, question: QUESTION })], T0 + 6 * SEC, unwatched), []);
    // the next question of the same agent is waited for anew
    assert.deepEqual(it.review('u', [asking(T0 + 60 * SEC, { asksHere: true })], T0 + 61 * SEC, unwatched), []);
    assert.equal(it.review('u', [asking(T0 + 60 * SEC, { asksHere: true, question: QUESTION })], T0 + 62 * SEC, unwatched).length, 1);
  });

  test('the question is held no more (answered in the window, or the turn stopped): that it is over is told once, for the buttons to go', () => {
    const it = notifier();
    it.review('u', [asking(T0, { asksHere: true, question: QUESTION })], T0 + SEC, unwatched);
    // the person answered in the window: the agent works on, and its computer holds no question
    assert.deepEqual(it.review('u', [sheet({ asksHere: true, lastEventAt: T0 + 2 * SEC })], T0 + 3 * SEC, unwatched), [{ agent: SESSION, askOver: QUESTION.key }]);
    assert.deepEqual(it.review('u', [sheet({ asksHere: true, lastEventAt: T0 + 2 * SEC })], T0 + 4 * SEC, unwatched), []);
    // a question that was announced without its variants has no buttons to take away
    const plain = notifier();
    plain.review('u', [asking(T0)], T0 + SEC, unwatched);
    assert.deepEqual(plain.review('u', [sheet({ lastEventAt: T0 + 2 * SEC })], T0 + 3 * SEC, unwatched), []);
    // the session is gone, and its question with it
    const gone = notifier();
    gone.review('u', [asking(T0, { asksHere: true, question: QUESTION })], T0 + SEC, unwatched);
    assert.deepEqual(gone.review('u', [], T0 + 3 * SEC, unwatched), [{ agent: SESSION, askOver: QUESTION.key }]);
    assert.deepEqual(gone.review('u', [], T0 + 4 * SEC, unwatched), []);
    // the agent asks the next thing: the old question is over before the new one is put
    const next = notifier();
    next.review('u', [asking(T0, { asksHere: true, question: QUESTION })], T0 + SEC, unwatched);
    const news = next.review('u', [asking(T0 + 10 * SEC, { asksHere: true, question: { key: 'Other-key-1', items: [SIZE] } })], T0 + 11 * SEC, unwatched);
    assert.deepEqual(news.map(one => one.askOver || one.ask!.key), [QUESTION.key, 'Other-key-1']);
  });

  test('a computer that holds no questions is not waited for; and two sessions of a project ask under their own names', () => {
    const it = notifier();
    assert.deepEqual(it.review('u', [asking(T0)], T0 + 500, unwatched).map(one => one.text), ['❓ shop: ждёт вашего ответа']);
    const two = notifier();
    const news = two.review('u', [asking(T0, { asksHere: true, question: QUESTION }), asking(T0, { id: OTHER, title: 'Проверка оплаты', asksHere: true, question: { key: 'Other-key-1', items: [SIZE] } })], T0 + SEC, unwatched);
    assert.deepEqual(news.map(one => one.ask!.name), ['shop · Корзина V3', 'shop · Проверка оплаты']);
  });
});

describe('the questions the bot has open', () => {
  test('a question is known to its person by a short name, shown by messages, and closed', () => {
    let now = 1e12;
    const asks = createAsks({ clock: () => now, keepMs: 1000 });
    const ask = asks.put('777', { agent: SESSION, key: 'k-1', name: 'shop', items: [COLOUR, CHECKS] });
    assert.match(ask.short, /^[A-Za-z0-9_-]{8}$/);
    assert.deepEqual([ask.answers, ask.picked.map(set => set.size)], [[null, null], [0, 0]]);
    assert.equal(asks.of('777', ask.short), ask);
    assert.equal(asks.of('888', ask.short), null, 'nobody else\'s');
    assert.equal(asks.of('777', 'no-such-1'), null);
    asks.shown(ask, 101, 0);
    asks.shown(ask, 102, 1);
    assert.equal(asks.isOpen(ask), true);
    assert.equal(asks.held('777', SESSION, 'k-1'), ask, 'found by what its computer knows it by');
    assert.deepEqual([asks.held('888', SESSION, 'k-1'), asks.held('777', OTHER, 'k-1'), asks.held('777', SESSION, 'k-9')], [null, null, null]);
    assert.deepEqual(asks.byMessage('777', 102), { ask, item: 1 });
    assert.equal(asks.byMessage('888', 102), null);
    assert.equal(asks.byMessage('777', 999), null);
    // put again (the notifier forgot that it had announced it): what was open of it is open no more
    const again = asks.put('777', { agent: SESSION, key: 'k-1', name: 'shop', items: [COLOUR, CHECKS] });
    assert.equal(asks.of('777', ask.short), null);
    assert.equal(asks.byMessage('777', 102), null);
    asks.shown(ask, 103, 0); // (a message of the old one, delivered late, shows nothing)
    assert.equal(asks.byMessage('777', 103), null);
    assert.deepEqual([asks.isOpen(ask), asks.isOpen(again), asks.held('777', SESSION, 'k-1')], [false, true, again]);
    asks.close(again);
    assert.equal(asks.of('777', again.short), null);
    assert.deepEqual([asks.isOpen(again), asks.held('777', SESSION, 'k-1')], [false, null]);
    // a question nobody answered for a day is waited for no more
    const old = asks.put('777', { agent: SESSION, key: 'k-2', name: 'shop', items: [COLOUR] });
    asks.shown(old, 201, 0);
    now += 1000;
    assert.equal(asks.of('777', old.short), null);
    assert.equal(asks.byMessage('777', 201), null);
    const mine = asks.put('777', { agent: SESSION, key: 'k-3', name: 'shop', items: [COLOUR] });
    asks.forget('777');
    assert.equal(asks.of('777', mine.short), null);
  });

  test('a variant is chosen, several are marked and settled, or the person answers in words of their own', () => {
    const ask = createAsks().put('777', { agent: SESSION, key: 'k-1', name: 'shop', items: [COLOUR, CHECKS, SIZE] });
    assert.equal(complete(ask), false);
    assert.deepEqual([choose(ask, 0, 1), ask.answers[0]], [true, 'Синий']);
    assert.deepEqual([choose(ask, 0, 5), choose(ask, 9, 0), choose(ask, 1, 0)], [false, false, false], 'no such variant, no such part, a part where several are marked');
    assert.deepEqual([settle(ask, 1), ask.answers[1]], [false, null], 'nothing marked is no answer');
    assert.deepEqual([toggle(ask, 1, 2), toggle(ask, 1, 0), toggle(ask, 1, 1), toggle(ask, 1, 1)], [true, true, true, true]);
    assert.deepEqual([toggle(ask, 0, 0), toggle(ask, 1, 7)], [false, false]);
    assert.deepEqual([settle(ask, 1), ask.answers[1]], [true, 'Тесты, Сборка'], 'in the order they were offered, whatever the order they were marked in');
    assert.equal(toggle(ask, 1, 1), false, 'answered: marked no more');
    assert.deepEqual([own(ask, 2, '   '), own(ask, 2, 'я'.repeat(OWN_MAX + 1)), own(ask, 2, 5), own(ask, 7, 'x')], [false, false, false, false]);
    assert.deepEqual([own(ask, 2, '  Средний, которого нет в списке  '), ask.answers[2]], [true, 'Средний, которого нет в списке']);
    assert.equal(complete(ask), true);
  });
});

describe('the bot puts a question to its person, and takes their answer', () => {
  const LIMITS = { offlineMs: 45e3, keepMs: 3600e3, maxViewersPerUser: 4, maxMachinesPerUser: 4 };
  const PACE = { gapMs: 1, retryMs: [2, 4], keepMs: 60e3, pollRetryMs: 2, pollRetryMaxMs: 8 };

  /**
   * A bot with a post and a memory of its messages; one person (777) has started it. `sent` are the messages Telegram took.
   * @param options.silentSince a bot before this one could not get through to the person from that
   *        moment on: this one owes them a word on what they missed
   */
  function office(t: test.TestContext, { silentSince = null }: { silentSince?: number | null } = {}) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentograd-asks-'));
    const store = new Store(dir);
    store.ensure('777', Date.now());
    store.update('777', { started: true });
    if (silentSince !== null) store.silent('777', silentSince);
    const hub = new Hub(LIMITS);
    const threads = new Threads(dir);
    const calls: Array<{ method: string; params: Params }> = [];
    const taken: Taken[] = [];
    const api = async (method: string, params?: object) => {
      if (method === 'getUpdates') {
        await pause(2);
        return [];
      }
      calls.push({ method, params } as { method: string; params: Params });
      if (method === 'sendMessage') {
        taken.push({ id: 101 + taken.length, ...params } as Taken);
        return { message_id: taken.at(-1)!.id };
      }
      return method === 'getMe' ? { username: 'test_bot' } : true;
    };
    let bot: ReturnType<typeof createBot> | null = null;
    const post = createPost({ outcome: (userId, letter, outcome) => bot!.settled(userId, letter, outcome) });
    bot = createBot({
      api, config: { publicUrl: 'https://agents.example.com', miniAppReady: true }, store, codes: createCodes(store.secret()), hub, admit: () => 'ok',
      forget: () => {}, statusOf: () => 'ждёт ответа', dayLines: () => null, post, threads, pace: PACE,
    });
    t.after(() => {
      bot.stop();
      post.stop();
      store.flush();
      threads.flush();
      fs.rmSync(dir, { recursive: true, force: true });
    });
    const handed = async (update: Update) => {
      await bot.handle(update);
      await bot.idle();
    };
    return {
      bot, store, hub, post, calls,
      sent: () => [...taken],
      texts: () => taken.map(message => message.text),
      /** The person's computer reports its agents. */
      report: (agents: Fact[], { machine = 'pc-1', at = Date.now() } = {}) => hub.accept('777', machine, agents, at, { letters: true }),
      /** The notifier's news of an agent that asks reaches the bot. */
      async asked(question: Question = QUESTION,{ agent = SESSION, name = 'shop' } = {}) {
        bot.notify('777', { text: `❓ ${name}: ждёт вашего ответа`, agent, reply: true, direct: false, ask: { ...question, name } });
        await bot.idle();
      },
      press: (data: string, { message = 101 } = {}) => handed({ update_id: 1, callback_query: { id: 'q-1', from: { id: 777 }, data, message: { message_id: message, chat: { id: 777, type: 'private' } } } } as Update),
      say: (text: string, { replyTo }: { replyTo?: number } = {}) => handed({ update_id: 1, message: { message_id: 5000, from: { id: 777 }, chat: { id: 777, type: 'private' }, text, ...(replyTo ? { reply_to_message: { message_id: replyTo } } : {}) } } as Update),
      /** What waits for a computer of the person: the answers on their way among it. */
      letters: (machine = 'pc-1') => post.ask('777', machine, {}),
      edits: () => calls.filter(one => one.method === 'editMessageReplyMarkup').map(one => one.params),
    };
  }
  const buttons = (message: Params) => message.reply_markup.inline_keyboard.map(([button]) => [button.text, button.callback_data.replace(/^(q\w):[^:]+/, '$1:*')]);
  const shortOf = (message: Params) =>/^q\w:([^:]+)/.exec(message.reply_markup.inline_keyboard[0][0].callback_data)![1];

  test('a message with what is asked and what each variant means, a button for each variant and one for an answer in words', async t => {
    const { report, asked, sent } = office(t);
    report([asking(Date.now(), { asksHere: true, question: QUESTION })]);
    await asked();
    assert.equal(sent().length, 1);
    assert.equal(sent()[0].text, '❓ <b>shop</b> спрашивает: <b>Цвет</b>\nКакой цвет выбрать?\n\n• <b>Красный</b> — Тёплый, яркий.\n• <b>Синий</b> — Спокойный.');
    assert.deepEqual(buttons(sent()[0]), [['Красный', 'qa:*:0:0'], ['Синий', 'qa:*:0:1'], ['✍ Свой ответ', 'qo:*:0']]);
    for (const [button] of sent()[0].reply_markup.inline_keyboard) assert.ok(Buffer.byteLength(button.callback_data) <= 64, button.callback_data);
  });

  test('what an agent wrote is shown as text, whatever is in it; and a question too long for a message goes without the meanings', async t => {
    const { asked, sent } = office(t);
    await asked({ key: 'k-html-1', items: [{ question: 'a < b && <b>c</b>?', header: null, multiSelect: false, options: [{ label: '<i>да</i>', description: '& > <' }, { label: 'нет', description: null }] }] }, { name: 'shop <b>' });
    assert.equal(sent()[0].text, '❓ <b>shop &lt;b&gt;</b> спрашивает\na &lt; b &amp;&amp; &lt;b&gt;c&lt;/b&gt;?\n\n• <b>&lt;i&gt;да&lt;/i&gt;</b> — &amp; &gt; &lt;\n• <b>нет</b>');
    const wordy = Array.from({ length: 8 }, (unused, index) => ({ label: `Вариант ${index} ${'x'.repeat(180)}`, description: 'я'.repeat(600) }));
    await asked({ key: 'k-long-1', items: [{ question: 'я'.repeat(1000), header: 'Много', multiSelect: false, options: wordy }] });
    assert.ok(sent()[1].text.length <= 3800, String(sent()[1].text.length));
    assert.doesNotMatch(sent()[1].text, / — я/);
    assert.equal(sent()[1].reply_markup.inline_keyboard.length, 9);
    assert.ok(sent()[1].reply_markup.inline_keyboard.every(([button]) => button.text.length <= 60));
  });

  test('a variant is pressed: the answer goes to the computer of the agent as the answer to that question, and the person is told what became of it', async t => {
    const { bot, report, asked, press, sent, texts, letters, edits } = office(t);
    report([asking(Date.now(), { asksHere: true, question: QUESTION })]);
    await asked();
    await press(`qa:${shortOf(sent()[0])}:0:1`);
    const [letter] = await letters();
    assert.deepEqual({ agent: letter.agent, question: letter.question }, { agent: SESSION, question: { key: QUESTION.key, answers: ['Синий'] } });
    assert.deepEqual(edits(), [{ chat_id: '777', message_id: 101, reply_markup: { inline_keyboard: [] } }], 'the buttons are taken away: it is not answered twice');
    assert.equal(sent().length, 1, 'nothing is said until the computer says what became of the answer');

    bot.settled('777', { name: 'shop', agent: SESSION, text: '«Синий»', question: letter.question! } as Letter, 'taken');
    await bot.idle();
    assert.equal(texts().at(-1), '✉️ shop: ответ передан — «Синий»');
    // pressed again (the buttons were still on another screen): it waits for no answer any more
    await press(`qa:${shortOf(sent()[0])}:0:0`);
    assert.equal(texts().at(-1), 'Этот вопрос уже не ждёт ответа.');
    assert.equal((await letters()).length, 1);
    // what became of it, when it was not needed or lost
    bot.settled('777', { name: 'shop', agent: SESSION, text: '«Синий»', question: letter.question! } as Letter, 'nobody');
    bot.settled('777', { name: 'shop', agent: SESSION, text: '«Синий»', question: letter.question! } as Letter, 'lost');
    await bot.idle();
    assert.deepEqual(texts().slice(-2), [
      '⚠️ shop: ответ не понадобился — на этот вопрос уже ответили в окне сессии, или сессия закрыта.',
      '⚠️ shop: ответ не передан — компьютер перестал отвечать.',
    ]);
  });

  test('several variants are marked on the buttons themselves, and sent when the marking is done', async t => {
    const { report, asked, press, sent, texts, letters, edits } = office(t);
    const question = { key: 'k-multi-1', items: [CHECKS] };
    report([asking(Date.now(), { asksHere: true, question })]);
    await asked(question);
    assert.match(sent()[0].text, /Можно выбрать несколько: отметьте нужные и нажмите «Готово»\.$/);
    assert.deepEqual(buttons(sent()[0]), [['☐ Тесты', 'qm:*:0:0'], ['☐ Линтер', 'qm:*:0:1'], ['☐ Сборка', 'qm:*:0:2'], ['✅ Готово', 'qd:*:0'], ['✍ Свой ответ', 'qo:*:0']]);
    const short = shortOf(sent()[0]);
    await press(`qd:${short}:0`);
    assert.equal(texts().at(-1), 'Отметьте хотя бы один вариант или напишите свой ответ.');
    await press(`qm:${short}:0:2`);
    await press(`qm:${short}:0:0`);
    assert.deepEqual(edits().at(-1)!.reply_markup.inline_keyboard.map(([button]) => button.text), ['☑ Тесты', '☐ Линтер', '☑ Сборка', '✅ Готово', '✍ Свой ответ']);
    await press(`qm:${short}:0:2`);
    assert.deepEqual(edits().at(-1)!.reply_markup.inline_keyboard.map(([button]) => button.text).slice(0, 3), ['☑ Тесты', '☐ Линтер', '☐ Сборка']);
    await press(`qm:${short}:0:1`);
    assert.deepEqual(await letters(), [], 'marking sends nothing');
    await press(`qd:${short}:0`);
    assert.deepEqual((await letters()).map(letter => letter.question), [{ key: 'k-multi-1', answers: ['Тесты, Линтер'] }]);
  });

  test('an answer in the person\'s own words: by the button, or by answering the message of the question', async t => {
    const { report, asked, press, say, sent, texts, letters } = office(t);
    report([asking(Date.now(), { asksHere: true, question: QUESTION })]);
    await asked();
    await press(`qo:${shortOf(sent()[0])}:0`);
    assert.equal(texts().at(-1), 'Напишите свой ответ на вопрос «Какой цвет выбрать?» ответом на это сообщение.');
    assert.equal(sent().at(-1)!.reply_markup.force_reply, true);
    await say('я'.repeat(2001), { replyTo: sent().at(-1)!.id });
    assert.equal(texts().at(-1), 'Слишком длинно: ответ на вопрос может быть до 2000 знаков.');
    await say('  Зелёный, которого нет в списке  ', { replyTo: 102 });
    assert.deepEqual((await letters()).map(letter => letter.question), [{ key: QUESTION.key, answers: ['Зелёный, которого нет в списке'] }]);

    // another question: the person answers its message straight away
    const second = { key: 'k-second-1', items: [SIZE] };
    report([asking(Date.now(), { asksHere: true, question: second })]);
    await asked(second);
    await say('Средний', { replyTo: sent().at(-1)!.id });
    assert.deepEqual((await letters()).map(letter => letter.question!.answers), [['Зелёный, которого нет в списке'], ['Средний']]);
    // an answer to a message of a question that is closed is a letter to that agent, as an answer to any message about it
    await say('А ещё вот что', { replyTo: sent().at(-1)!.id });
    assert.deepEqual((await letters()).map(letter => [letter.text, letter.question]).at(-1), ['А ещё вот что', undefined]);
  });

  test('several things asked at once: a message for each, answered in any order, sent when all are', async t => {
    const { report, asked, press, sent, texts, letters } = office(t);
    const question = { key: 'k-two-1', items: [COLOUR, SIZE, CHECKS] };
    report([asking(Date.now(), { asksHere: true, question })]);
    await asked(question);
    assert.deepEqual(sent().map(message => message.text.split('\n')[0]), ['❓ <b>shop</b> спрашивает (1 из 3): <b>Цвет</b>', '❓ <b>shop</b> спрашивает (2 из 3): <b>Размер</b>', '❓ <b>shop</b> спрашивает (3 из 3): <b>Проверки</b>']);
    const short = shortOf(sent()[0]);
    await press(`qa:${short}:1:0`, { message: 102 });
    assert.equal(texts().at(-1), 'Принято: «Малый». Осталось ответить на вопросов: 2.');
    await press(`qa:${short}:0:0`, { message: 101 });
    assert.equal(texts().at(-1), 'Принято: «Красный». Осталось ответить на один вопрос.');
    assert.deepEqual(await letters(), []);
    await press(`qm:${short}:2:1`, { message: 103 });
    await press(`qd:${short}:2`, { message: 103 });
    const [letter] = await letters();
    assert.deepEqual(letter.question, { key: 'k-two-1', answers: ['Красный', 'Малый', 'Линтер'] }, 'in the order the things were asked');
    assert.equal(letter.text, '«Красный», «Малый», «Линтер»');
  });

  test('an answer that has nowhere to go is not sent, and the person is told why', async t => {
    const { report, asked, press, sent, texts, letters } = office(t);
    // the window was first: the agent's sheet shows no such question any more
    report([asking(Date.now(), { asksHere: true, question: QUESTION })]);
    await asked();
    report([sheet({ asksHere: true })]);
    await press(`qa:${shortOf(sent().at(-1)!)}:0:0`, { message: sent().at(-1)!.id });
    assert.equal(texts().at(-1), '⚠️ shop: ответ не понадобился — на этот вопрос уже ответили в окне сессии, или сессия закрыта.');
    // another question is held there by now
    report([asking(Date.now(), { asksHere: true, question: QUESTION })]);
    await asked();
    report([asking(Date.now(), { asksHere: true, question: { key: 'Newer-key-1', items: [SIZE] } })]);
    await press(`qa:${shortOf(sent().at(-1)!)}:0:0`, { message: sent().at(-1)!.id });
    assert.match(texts().at(-1)!, /ответ не понадобился/);
    // the computer has fallen silent, or the session is gone from the town
    report([asking(Date.now(), { asksHere: true, question: QUESTION })], { at: Date.now() - 60e3 });
    await asked();
    await press(`qa:${shortOf(sent().at(-1)!)}:0:0`, { message: sent().at(-1)!.id });
    assert.equal(texts().at(-1), 'Компьютер, на котором работает shop, не на связи: ответ не передан.');
    await asked(QUESTION, { agent: 'gone-long-ago' });
    await press(`qa:${shortOf(sent().at(-1)!)}:0:0`, { message: sent().at(-1)!.id });
    assert.equal(texts().at(-1), 'Этой сессии уже нет в городке: ответ не передан.');
    assert.deepEqual(await letters(), [], 'none of them went anywhere');
    // (a button that is none of a question, or of nobody's: nothing, or what is said of a question that is closed)
    await press('qa:nosuchkey1:0:0');
    assert.equal(texts().at(-1), 'Этот вопрос уже не ждёт ответа.');
    const before = sent().length;
    await press('qx:whatever:0:0');
    await press('qa:short:x:y');
    assert.equal(sent().length, before);
  });

  test('answered in the window of the session: the buttons in Telegram go without a word', async t => {
    const { bot, report, asked, press, sent, texts, letters, edits } = office(t);
    const question = { key: 'k-two-1', items: [COLOUR, SIZE] };
    report([asking(Date.now(), { asksHere: true, question })]);
    await asked(question);
    const short = shortOf(sent()[0]);
    // (of another agent, of another question, of no agent: nothing happens)
    for (const news of [{ agent: OTHER, askOver: 'k-two-1' }, { agent: SESSION, askOver: 'another-key' }, { agent: null as never, askOver: 'k-two-1' }]) bot.notify('777', news);
    await bot.idle();
    assert.deepEqual(edits(), []);
    bot.notify('777', { agent: SESSION, askOver: 'k-two-1' });
    await bot.idle();
    assert.deepEqual(edits().map(edit => [edit.message_id, edit.reply_markup.inline_keyboard.length]), [[101, 0], [102, 0]]);
    assert.equal(sent().length, 2, 'nothing is said');
    // (pressed all the same, on a screen that still shows the buttons)
    await press(`qa:${short}:0:0`);
    assert.equal(texts().at(-1), 'Этот вопрос уже не ждёт ответа.');
    assert.deepEqual(await letters(), []);
  });

  test('a question that is over before Telegram has shown it: what is on its way loses its buttons, the rest is not sent', async t => {
    const { bot, sent, edits } = office(t);
    bot.notify('777', { text: '❓ shop: ждёт вашего ответа', agent: SESSION, reply: true, direct: false, ask: { key: 'k-fast-1', items: [COLOUR, SIZE], name: 'shop' } });
    bot.notify('777', { agent: SESSION, askOver: 'k-fast-1' });
    await bot.idle();
    assert.deepEqual(sent().map(message => message.text.split('\n')[0]), ['❓ <b>shop</b> спрашивает (1 из 2): <b>Цвет</b>'], 'the part that was being sent already');
    assert.deepEqual(edits(), [{ chat_id: '777', message_id: 101, reply_markup: { inline_keyboard: [] } }]);
  });

  test('a question that is over before the person is told what they missed: the rest of it reaches them, and they are owed nothing more', async t => {
    // (Telegram could not be reached for a while: the person is owed a word on what they missed)
    const { bot, store, texts } = office(t, { silentSince: Date.now() - 5000 });
    assert.notEqual(bot.gapOf('777', Date.now()), null);
    const missed = '🔌 Не было связи с Telegram 12 мин. Что было за это время:\n\n✅ api: ход закончен';
    bot.catchUp('777', [
      { text: missed, agent: null, reply: false, direct: false },
      { text: '❓ shop: ждёт вашего ответа', agent: SESSION, reply: false, direct: false, ask: { key: 'k-late-1', items: [COLOUR], name: 'shop' } },
    ]);
    // the question is answered in the window of the session before its turn to be sent has come
    bot.notify('777', { agent: SESSION, askOver: 'k-late-1' });
    await bot.idle();
    assert.deepEqual(texts(), [missed], 'the question is not shown any more');
    assert.equal(store.get('777')!.silentSince, undefined, 'what there was to tell has been told');
    assert.equal(bot.gapOf('777', Date.now()), null, 'it is not told again');
  });

  test('a bot that takes no letters says that the agent waits, in words, as it always did', async t => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentograd-asks-'));
    const store = new Store(dir);
    const taken: Array<Partial<Params> | undefined> = [];
    const bot = createBot({
      api: async (method, params) => {
        if (method === 'sendMessage') taken.push(params as Partial<Params>);
        return method === 'getMe' ? { username: 'test_bot' } : method === 'getUpdates' ? [] : { message_id: 1 };
      },
      config: { publicUrl: 'https://agents.example.com', miniAppReady: false }, store, codes: createCodes(store.secret()), hub: new Hub(LIMITS), admit: () => 'ok',
      forget: () => {}, statusOf: () => '', dayLines: () => null, pace: PACE,
    });
    t.after(() => {
      bot.stop();
      store.flush();
      fs.rmSync(dir, { recursive: true, force: true });
    });
    store.ensure('777', Date.now());
    store.update('777', { started: true, notify: true });
    bot.notify('777', { text: '❓ shop: ждёт вашего ответа', agent: SESSION, reply: false, direct: false, ask: { ...QUESTION, name: 'shop' } });
    await bot.idle();
    assert.deepEqual(taken.map(message => [message!.text, message!.reply_markup]), [['❓ shop: ждёт вашего ответа', undefined]]);
  });
});
