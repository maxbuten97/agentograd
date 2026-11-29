// The gist of an agent's report, from the transcript to the message of the bot:
//   server/digest.ts        what the gist of a text is
//   server/sessionState.ts  which text of a turn it is the gist of (`report` of the fact sheet)
//   server/redact.ts        whether it leaves the computer (only when asked: the collector's --digest)
//   relay/sanitize.ts       what a relay accepts as one
//   relay/notifier.ts       where it stands in the message about a finished turn
//
// Nothing leaves this computer here: the collector is started in a home directory of its own, with
// the relay played by a function.

import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { inWords } from '../testkit/words.ts';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

import serverConfig from '../server/config.ts';
import { digestOf, DIGEST_MAX } from '../server/digest.ts';
import { createState, applyEntry, toFact } from '../server/sessionState.ts';
import { noReport, hear } from '../server/turnReport.ts';
import { recapOf } from '../server/toolCatalog.ts';
import { SessionWatcher } from '../server/watcher.ts';
import { redactFacts, LEVELS } from '../server/redact.ts';
import { cleanFacts } from '../relay/sanitize.ts';
import { Hub } from '../relay/hub.ts';
import { createNotifier } from '../relay/notifier.ts';
import { loadTown } from '../relay/town.ts';
import { ROOT } from '../testkit/modules.ts';
import { wire } from '../testkit/wire.ts';
import { REAL_SETTINGS, NOT_REDIRECTED, environment, snapshot } from '../testkit/programs.ts';
import { SHOP, iso, prompt, request, call, says, thinks, result } from '../testkit/transcript.ts';
import type { Identity, Sheet } from '../types/facts.ts';
import type { Entry } from '../server/jsonl.ts';

const SEC = 1000;
const MIN = 60 * SEC;
const RECAP_TOOL = 'mcp__ccd_turn__wrap_up';

// ---------------------------------------------------------------------------------------------
// The gist of a text
// ---------------------------------------------------------------------------------------------

describe('the gist of a report', () => {
  test('a short report is its own gist', () => {
    assert.equal(digestOf('Готово. Форма входа починена, тесты зелёные.'), 'Готово. Форма входа починена, тесты зелёные.');
    assert.equal(digestOf('  Готово  '), 'Готово');
    assert.equal(digestOf('Fixed the login form.\nAll 12 tests pass.'), 'Fixed the login form. All 12 tests pass.', 'lines of one paragraph are one line');
  });

  test('what is no text has no gist', () => {
    for (const none of [undefined, null, 5, 0, true, ['Готово'], { text: 'Готово' }, '', '   ', '\n\n\n', '```\nconst a = 1;\n```', '## Итог', '---', '| a | b |\n|---|---|\n| 1 | 2 |']) {
      assert.equal(digestOf(none), null, JSON.stringify(none));
    }
    // marks and nothing else tell nothing, however many of them there are
    for (const marks of ['…', '. . . .', '...', '-', '- \n- \n- ', '— — —', '?!', '>', '> > >', '. '.repeat(5000), '* * *', '👍', '✅ ✅']) {
      assert.equal(digestOf(marks), null, JSON.stringify(marks.slice(0, 20)));
    }
    assert.equal(digestOf('✅ Готово'), '✅ Готово');
    assert.equal(digestOf('42'), '42');
  });

  test('half a character left in the text by a cut is not passed on', () => {
    const half = String.fromCharCode(0xD83D);
    const gist = digestOf(`Готово ${half} и дальше.`)!;
    assert.equal(gist, gist.toWellFormed());
    assert.match(gist, /^Готово . и дальше\.$/u);
    assert.equal(digestOf(`${'я'.repeat(399)}😀`), digestOf(`${'я'.repeat(399)}😀`)!.toWellFormed(), 'nor made by its own cut');
  });

  test('the gist is the opening of the report: the details under it are left out', () => {
    const report = [
      'Готово. Погода теперь настраивается сама, у вас стоит Томск, и всё перезапущено на новом коде.',
      '',
      '**Как устроена погода**',
      '- Если город не назван, сервер берёт город часового пояса.',
      '- `--city auto` возвращает город пояса.',
      '',
      '**Что нашло ревью**',
      '- Утечка места через восход и закат.',
    ].join('\n');
    assert.equal(digestOf(report), 'Готово. Погода теперь настраивается сама, у вас стоит Томск, и всё перезапущено на новом коде.');
  });

  test('an opening that says too little is followed by what comes next', () => {
    assert.equal(digestOf('Готово.\n\nФорма входа больше не теряет пароль: поле очищалось при каждой перерисовке.\n\nПодробности ниже.'),
      'Готово.\nФорма входа больше не теряет пароль: поле очищалось при каждой перерисовке.');
    assert.equal(digestOf('## Итог\n\nСделано:\n\n- починил вход\n- добавил тесты\n- обновил README'), 'Сделано:\n• починил вход\n• добавил тесты\n• обновил README');
  });

  test('markup is taken off: what is left is what would be read', () => {
    assert.equal(digestOf('Поправил **два файла**: `login.js` и [форму](https://example.test/form?x=1), _как просили_.'), 'Поправил два файла: login.js и форму, как просили.');
    assert.equal(digestOf('# Отчёт\n\n> Починил ~~старый~~ вход.\n\n```js\nconst secret = 1;\n```'), 'Починил старый вход.');
    assert.equal(digestOf('1. первое\n2) второе\n* третье\n+ четвёртое'), '• первое\n• второе\n• третье\n• четвёртое');
    assert.equal(digestOf('- пункт,\n  который продолжается\n- второй'), '• пункт, который продолжается\n• второй');
    assert.equal(digestOf('Смотрите <b>здесь</b>: <https://example.test/a>.<br>'), 'Смотрите здесь: https://example.test/a.');
    assert.equal(digestOf('![схема](a.png) Схема обновлена.'), 'схема Схема обновлена.');
    // what only looks like markup stays: names with underscores, sums with stars
    assert.equal(digestOf('Переменная max_turn_ms и выражение 2 * 3 * 4 не тронуты.'), 'Переменная max_turn_ms и выражение 2 * 3 * 4 не тронуты.');
    // a table and a rule are no text; neither is a fence left open
    assert.equal(digestOf('Итоги в таблице.\n\n| файл | строк |\n|---|---|\n| a.js | 10 |\n\n---\n\n```\nне закрыто'), 'Итоги в таблице.');
  });

  test('a heading names what follows and is not part of the gist; a sentence in bold is', () => {
    assert.equal(digestOf('## Что сделано\n\nПочинил вход.'), 'Починил вход.');
    assert.equal(digestOf('**Что сделано**\n\nПочинил вход.'), 'Починил вход.');
    assert.equal(digestOf('__Тесты:__\n\nвсе зелёные.'), 'все зелёные.');
    assert.equal(digestOf('**Готово: вход починен.**\n\nПодробности ниже, их много, и они заняли бы всё сообщение целиком, если бы попали сюда.'), 'Готово: вход починен.\nПодробности ниже, их много, и они заняли бы всё сообщение целиком, если бы попали сюда.');
  });

  test('sentences are taken whole: the gist ends where one ends, not in the middle', () => {
    const sentence = (n: number) => `Предложение номер ${n} рассказывает о сделанном довольно подробно и занимает место.`;
    const long = Array.from({ length: 12 }, (_, i) => sentence(i + 1)).join(' ');
    const gist = digestOf(long)!;
    assert.ok(gist.length <= DIGEST_MAX && gist.length > DIGEST_MAX - sentence(1).length - 1, `${gist.length} characters`);
    assert.ok(gist.endsWith('место.'), gist.slice(-30));
    assert.equal(gist, Array.from({ length: gist.split('место.').length - 1 }, (_, i) => sentence(i + 1)).join(' '));
    // an abbreviation is not the end of a sentence: the gist does not stop at it as if a thought were finished
    assert.equal(digestOf('Починил вход, т. е. форму и её проверку. Тесты зелёные.', 45), 'Починил вход, т. е. форму и её проверку.');
    assert.equal(digestOf('Починил вход, т. е. форму и её проверку. Тесты зелёные.', 30), 'Починил вход, т. е. форму и…');
    // (a sentence may begin with a figure — "Готово. 414 тестов зелёные." — so a full stop before a figure ends one)
    assert.equal(digestOf('Готово. 414 тестов зелёные. Остальное ниже.', 30), 'Готово. 414 тестов зелёные.');
    // a list is taken item by item
    assert.equal(digestOf('- первый пункт\n- второй пункт\n- третий пункт', 30), '• первый пункт\n• второй пункт');
  });

  test('a first sentence too long by itself is given as far as it goes, cut between words', () => {
    const endless = `Сделано ${'очень '.repeat(200)}много`;
    const gist = digestOf(endless)!;
    assert.ok(gist.length <= DIGEST_MAX && gist.length > DIGEST_MAX - 10, `${gist.length} characters`);
    assert.ok(gist.endsWith('очень…'), gist.slice(-20));
    assert.equal(digestOf('Сверхдлинноесловобезпробелов'.repeat(40))!.length, DIGEST_MAX);
    assert.ok(digestOf(`${'я'.repeat(398)}😀😀`)!.length <= DIGEST_MAX);
    assert.equal(digestOf('Одно. Два. Три.', 5), 'Одно.');
    assert.equal(digestOf('Одиннадцать', 5), 'Один…');
  });

  test('a gist is a few lines, however short they are', () => {
    const items = Array.from({ length: 30 }, (_, i) => `- п${i + 1}`).join('\n');
    assert.deepEqual(digestOf(items)!.split('\n'), ['• п1', '• п2', '• п3', '• п4', '• п5', '• п6']);
  });

  test('a gist is 400 characters at most, as the person is told, and a relay takes the longest one whole', () => {
    assert.equal(DIGEST_MAX, 400);
    const longest = digestOf(`${'Слово '.repeat(200)}и конец.`)!;
    assert.ok(longest.length > 390 && longest.length <= 400, `${longest.length} characters`);
    const tallest = digestOf(Array.from({ length: 30 }, (_, i) => `- ${'пункт '.repeat(9)}${i}`).join('\n'))!;
    assert.equal(tallest.split('\n').length, 6);
    for (const gist of [longest, tallest]) {
      const sheet = { id: 's', role: 'main', phase: 'done', ended: 'completed', lastEventAt: 5, pending: [], recent: [], report: gist };
      assert.equal(cleanFacts(wire([sheet]), 0)![0].report, gist);
    }
  });

  test('whatever the text, the gist is a few short plain lines', () => {
    const random = (() => { let seed = 20261124; return () => ((seed = (seed * 1103515245 + 12345) >>> 0) / 2 ** 32); })();
    const parts = ['Готово.', '**важно**', '`код`', '- пункт', '1. шаг', '## Заголовок', '', '```', '| a | b |', '> цитата', 'Обычное предложение о работе.', '[ссылка](https://x.test)', 'слово', '---', '😀', 'т. е.', '<b>тег</b>', '__Итог__', 'очень '.repeat(40)];
    let gists = 0;
    for (let round = 0; round < 600; round++) {
      // a report of lines, as reports are written; and the same pieces run together in one line, as nobody writes
      const asLines = random() < 0.7;
      const report = Array.from({ length: 1 + Math.floor(random() * 25) }, () => parts[Math.floor(random() * parts.length)]).join(asLines ? '\n' : ' ');
      const gist = digestOf(report);
      if (gist === null) continue;
      gists++;
      assert.ok(gist.length > 0 && gist.length <= DIGEST_MAX, `${gist.length} characters of: ${report}`);
      const lines = gist.split('\n');
      assert.ok(lines.length <= 6, report);
      for (const line of lines) assert.ok(line === line.trim() && line.length > 0 && !/\s{2}/.test(line), JSON.stringify(line));
      // (marks have a meaning where they stand as marks: at the beginning of a line, or around words)
      if (asLines) assert.doesNotMatch(gist, /```|\*\*|__|^#{1,6}\s|^\||^>|<b>/m, report);
      // (a gist is plain text: read as a report in its turn, it loses nothing but its line breaks)
      assert.equal(digestOf(gist)!.replace(/\n/g, ' '), gist.replace(/\n/g, ' '), JSON.stringify(gist));
    }
    assert.ok(gists > 400, `only ${gists} of the texts had a gist`);
  });
});

// ---------------------------------------------------------------------------------------------
// Which text of a turn it is the gist of
// ---------------------------------------------------------------------------------------------

const recapCall = (ms: number, id: string, toolId: string, recap: string) => call(ms, id, toolId, RECAP_TOOL, { recap });

const AGENT: Identity = { id: 'session-1', role: 'main', parentId: null, title: null, agentType: null, finished: false };
function sheetOf(entries: Entry[], identity = AGENT) {
  const state = createState();
  for (const entry of entries) applyEntry(state, entry);
  return toFact(state, identity);
}
const reportOf = (entries: Entry[], identity?: Identity) => sheetOf(entries, identity).report;

/** A turn that edits a file, sums itself up and says its last words. */
const WORKED = [prompt(0), request(100), call(1000, 'm1', 't1', 'Edit', { file_path: `${SHOP}\\login.js` }), result(2000, 't1'), request(2100)];
const RECAP = 'Форма входа починена: пароль больше не теряется. Тесты зелёные, в браузере проверено.';
const LAST_WORDS = 'Готово. Форма входа больше не теряет пароль.\n\n**Что было**\n\n- поле очищалось при перерисовке';

describe('the report of a turn', () => {
  test('the summing-up tool is known by its name, and its recap is text', () => {
    assert.equal(recapOf(RECAP_TOOL, { recap: RECAP }), RECAP);
    for (const [name, input] of [[RECAP_TOOL, {}], [RECAP_TOOL, { recap: '' }], [RECAP_TOOL, { recap: '   ' }], [RECAP_TOOL, { recap: 5 }], [RECAP_TOOL, null], [RECAP_TOOL, undefined],
      [RECAP_TOOL, { summary: RECAP }], ['mcp__other__wrap_up', { recap: RECAP }], ['wrap_up', { recap: RECAP }], ['Edit', { recap: RECAP }], ['constructor', { recap: RECAP }]] as Array<[string, unknown]>) {
      assert.equal(recapOf(name, input), null, `${name} ${JSON.stringify(input)}`);
    }
  });

  test('a turn that ends with its last words reports the gist of them', () => {
    const sheet = sheetOf([...WORKED, says(3000, 'm2', LAST_WORDS)]);
    assert.deepEqual([sheet.phase, sheet.ended], ['done', 'completed']);
    assert.equal(sheet.report, 'Готово. Форма входа больше не теряет пароль.\n• поле очищалось при перерисовке');
    assert.equal(reportOf([...WORKED, says(3000, 'm2', 'Fixed.', 'stop_sequence')]), 'Fixed.', 'however the message says it is the last');
  });

  test('where the agent summed the turn up itself, its recap is the report, not the opening of its last words', () => {
    const entries = [...WORKED, recapCall(3000, 'm2', 't2', RECAP), result(3100, 't2'), request(3200), says(4000, 'm3', LAST_WORDS)];
    assert.equal(reportOf(entries), RECAP);
    // the agent ticks off its plan in the same message as it sums up: in whichever order the two are written
    const plan = (ms: number, id: string) => call(ms, id, 'p1', 'mcp__ccd_turn__update_plan', { advance: true });
    for (const together of [[recapCall(3000, 'm2', 't2', RECAP), plan(3001, 'm2')], [plan(3000, 'm2'), recapCall(3001, 'm2', 't2', RECAP)]]) {
      assert.equal(reportOf([...WORKED, ...together, result(3100, 't2'), result(3101, 'p1'), request(3200), says(4000, 'm3', LAST_WORDS)]), RECAP);
    }
    // a recap is cut like any text when it is long
    const long = `${'Сделано многое. '.repeat(60)}Конец.`;
    const report = reportOf([...WORKED, recapCall(3000, 'm2', 't2', long), result(3100, 't2'), request(3200), says(4000, 'm3', 'Готово.')])!;
    assert.ok(report.length <= DIGEST_MAX && report.startsWith('Сделано многое. Сделано многое.') && report.endsWith('многое.'), report!);
  });

  test('work that goes on after the summing-up is not in it: then the last words are the report', () => {
    const entries = [
      ...WORKED, recapCall(3000, 'm2', 't2', RECAP), result(3100, 't2'), request(3200),
      call(4000, 'm3', 't3', 'Bash', { command: 'npm test' }), result(5000, 't3'), request(5100),
      says(6000, 'm4', 'Тесты упали, откатил правку.'),
    ];
    assert.equal(reportOf(entries), 'Тесты упали, откатил правку.');
    // a second summing-up is the one that counts
    const again = [...entries.slice(0, -1), recapCall(6000, 'm4', 't4', 'Правка откачена: тесты с ней падали.'), result(6100, 't4'), request(6200), says(7000, 'm5', 'Подробности ниже.')];
    assert.equal(reportOf(again), 'Правка откачена: тесты с ней падали.');
  });

  test('a turn that runs has no report, and a new turn begins without the report of the last', () => {
    assert.equal(reportOf(WORKED), null);
    assert.equal(reportOf([...WORKED, says(3000, 'm2', 'Сейчас посмотрю тесты.', 'tool_use')]), null, 'words on the way are not a report');
    const done = [...WORKED, recapCall(3000, 'm2', 't2', RECAP), result(3100, 't2'), request(3200), says(4000, 'm3', LAST_WORDS)];
    assert.equal(reportOf(done), RECAP);
    // a prompt nothing follows changes nothing; once the model takes it up, the old report is gone
    assert.equal(reportOf([...done, prompt(60000, 'Ещё вопрос')]), RECAP);
    assert.equal(reportOf([...done, prompt(60000, 'Ещё вопрос'), request(60100)]), null);
    assert.equal(reportOf([...done, prompt(60000, 'Ещё вопрос'), request(60100), says(62000, 'm9', 'Ответ на вопрос.')]), 'Ответ на вопрос.', 'and the next turn reports its own, not the recap of the one before');
  });

  test('a turn that was stopped, or broke off, reports nothing', () => {
    const stopped = [...WORKED, says(3000, 'm2', 'Начал править…', 'tool_use'), { type: 'user', timestamp: iso(4000), message: { role: 'user', content: '[Request interrupted by user]' } }];
    assert.deepEqual([sheetOf(stopped).ended, sheetOf(stopped).report], ['interrupted', null]);
    const afterWords = [...WORKED, says(3000, 'm2', 'Готово.'), prompt(5000), request(5100), { type: 'user', timestamp: iso(6000), message: { role: 'user', content: '[Request interrupted by user]' } }];
    assert.deepEqual([sheetOf(afterWords).ended, sheetOf(afterWords).report], ['interrupted', null]);
    // what the harness writes in the agent's name about a failed request is no word of the agent's
    const refused = { ...says(3000, 'm2', 'API Error: 529 overloaded'), isApiErrorMessage: true, error: 'server_error' };
    assert.deepEqual([sheetOf([...WORKED, refused]).ended, sheetOf([...WORKED, refused]).report], ['error', null]);
    const recapThenError = [...WORKED, recapCall(3000, 'm2', 't2', RECAP), result(3100, 't2'), request(3200), { ...says(4000, 'm3', 'API Error: 529 overloaded'), isApiErrorMessage: true, error: 'server_error' }];
    assert.equal(reportOf(recapThenError), null);
  });

  test('what the harness writes in the agent\'s name is not the agent\'s report', () => {
    // (an answer nobody asked for is closed by the harness with a line of its own)
    const synthetic = (ms: number, text: string) => {
      const entry = says(ms, 'm-synthetic', text, 'stop_sequence');
      return { ...entry, message: { ...entry.message, model: '<synthetic>' } };
    };
    const sheet = sheetOf([...WORKED, synthetic(3000, 'No response requested.')]);
    assert.deepEqual([sheet.phase, sheet.ended, sheet.report], ['done', 'completed', null]);
    assert.equal(sheet.model, 'claude-fable-5-2', 'nor is it the model of the session');
    // the agent's own last words stand when such a line follows them
    assert.equal(reportOf([...WORKED, says(3000, 'm2', 'Форма входа починена.'), synthetic(4000, 'No response requested.')]), 'Форма входа починена.');
  });

  test('a message written as several lines is one message: its texts together are the last words', () => {
    const entries = [...WORKED, thinks(3000, 'm2'), says(3001, 'm2', 'Готово.'), says(3002, 'm2', 'Форма входа больше не теряет пароль, тесты зелёные и в браузере проверено.')];
    assert.equal(reportOf(entries), 'Готово.\nФорма входа больше не теряет пароль, тесты зелёные и в браузере проверено.');
    // a line that only thinks says nothing: whatever was said stays
    assert.equal(reportOf([...WORKED, says(3000, 'm2', 'Готово.'), thinks(3001, 'm2')]), 'Готово.');
    assert.equal(reportOf([...WORKED, thinks(3000, 'm2')]), null, 'a turn that ended without a word reports nothing');
    // ... also when it said something on its way: words before more work are not the last words
    const onTheWay = [
      prompt(0), request(100), says(500, 'm1', 'Сейчас посмотрю тесты.', 'tool_use'), call(501, 'm1', 't1', 'Bash', { command: 'npm test' }), result(2000, 't1'), request(2100),
      thinks(3000, 'm2'),
    ];
    assert.deepEqual([sheetOf(onTheWay).phase, sheetOf(onTheWay).report], ['done', null]);
  });

  test('a turn that goes on after its end and ends again reports its newest last words', () => {
    const first = [...WORKED, says(3000, 'm2', 'Жду помощника.')];
    assert.equal(reportOf(first), 'Жду помощника.');
    // the harness feeds something back (no prompt of anybody's), the model works on and ends again
    const goesOn = [...first, request(30000), call(31000, 'm3', 't3', 'Read', { file_path: `${SHOP}\\report.md` })];
    assert.equal(reportOf(goesOn), null, 'while it works again, there is no report');
    assert.equal(reportOf([...goesOn, result(32000, 't3'), request(32100), says(33000, 'm4', 'Помощник закончил: всё чисто.')]), 'Помощник закончил: всё чисто.');
  });

  test('a compaction of an idle session is no turn: the report of the last turn stays', () => {
    const done = [...WORKED, recapCall(3000, 'm2', 't2', RECAP), result(3100, 't2'), request(3200), says(4000, 'm3', LAST_WORDS)];
    const compacted = [...done, prompt(600000, '/compact'), request(600100), { type: 'system', subtype: 'compact_boundary', timestamp: iso(630000) }];
    const sheet = sheetOf(compacted);
    assert.deepEqual([sheet.phase, sheet.ended, sheet.report], ['done', 'completed', RECAP]);
    assert.equal(sheet.endId, sheetOf(done).endId, 'the same end of the same turn');
  });

  test('a helper has no report: its last words are its hand-over to its agent', () => {
    const entries = [...WORKED, says(3000, 'm2', 'Нашёл три вызова.')];
    assert.equal(reportOf(entries, { ...AGENT, id: 'session-1/agent-7', role: 'sub', parentId: 'session-1' }), null);
    assert.equal(reportOf(entries), 'Нашёл три вызова.');
  });

  test('only the beginning of very long last words is kept', () => {
    const last = says(3000, 'm2', `Начало отчёта.\n\n${'Подробность. '.repeat(50000)}`);
    // (the one who keeps the words is asked how much it keeps: server/turnReport.ts)
    const kept = hear(noReport(), last.message, [], true).words!.text;
    assert.ok(kept.length <= 6000, `${kept.length} characters are kept`);
    assert.equal(reportOf([...WORKED, last])!.split('\n')[0], 'Начало отчёта.');
  });
});

// ---------------------------------------------------------------------------------------------
// From the transcript to the message of the bot
// ---------------------------------------------------------------------------------------------

describe('the gist on its way to Telegram', () => {
  const SESSION = '55555555-5555-4555-8555-555555555555';
  let projectsDir: string;
  let base: number;
  let notifierDeps: Parameters<typeof createNotifier>[0];

  before(async () => {
    projectsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentograd-digest-'));
    base = Date.now() - 3 * MIN;
    notifierDeps = { ...(await loadTown()), minTurnMs: 30 * SEC };
  });

  after(() => {
    fs.rmSync(projectsDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  /**
   * A session on disk, read by a collector at two moments: while its turn runs, and when it is over.
   * @returns the fact sheets at the two moments
   */
  function readTwice(lastEntries: Array<[number, Entry]>): {running: Sheet[], over: Sheet[], endedAt: number} {
    const stamp = (ms: number) => new Date(base + ms).toISOString();
    const at = (ms: number, entry: Entry) => ({ ...entry, timestamp: stamp(ms) });
    const file = path.join(projectsDir, 'C--work-shop', `${SESSION}.jsonl`);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const write = (entries: Entry[]) => fs.writeFileSync(file, entries.map(entry => `${JSON.stringify(entry)}\n`).join(''));
    const head = [
      { type: 'custom-title', customTitle: 'Починить форму входа' },
      at(0, prompt(0)), at(100, request(0)), at(1000, call(0, 'm1', 't1', 'Edit', { file_path: `${SHOP}\\login.js` })), at(60000, result(0, 't1')), at(60100, request(0)),
    ];
    write(head);
    const watcher = new SessionWatcher({ ...serverConfig, projectsDir });
    const middle = base + 61 * SEC;
    watcher.discover(middle);
    watcher.poll();
    const running = watcher.snapshot(middle);
    const endedAt = base + 2 * MIN;
    write([...head, ...lastEntries.map(([ms, entry]) => at(ms, entry))]);
    watcher.discover(endedAt);
    watcher.poll();
    return { running, over: watcher.snapshot(endedAt), endedAt };
  }

  /** What the bot is told to say when a relay takes in the two reports of a collector at this level. */
  function messagesAt(level: string, also: Parameters<typeof redactFacts>[2], lastEntries: Array<[number, Entry]>, { watched = false }: { watched?: boolean } = {}) {
    const { running, over, endedAt } = readTwice(lastEntries);
    const hub = new Hub({ offlineMs: 45e3, keepMs: 12 * 3600e3, maxViewersPerUser: 4, maxMachinesPerUser: 4 });
    const notifier = inWords(createNotifier(notifierDeps));
    const receive = (facts: Sheet[], now: number) => {
      hub.accept('501', 'pc-1', cleanFacts(wire(redactFacts(facts, level, also)), 0)!, now);
      return notifier.review('501', hub.view('501', now).agents, now, { watched });
    };
    assert.deepEqual(receive(running, base + 61 * SEC), [], 'a turn that runs is no news');
    return receive(over, endedAt + SEC);
  }

  const WITH_RECAP: Array<[number, Entry]> = [[115000, recapCall(0, 'm2', 't2', RECAP)], [116000, result(0, 't2')], [116100, request(0)], [120000, says(0, 'm3', LAST_WORDS)]];
  const WORDS_ONLY: Array<[number, Entry]> = [[120000, says(0, 'm3', LAST_WORDS)]];

  test('the collector reads the report of a finished turn from the transcript', () => {
    const { running, over } = readTwice(WITH_RECAP);
    assert.deepEqual([running[0].phase, running[0].report], ['thinking', null]);
    assert.deepEqual([over[0].phase, over[0].ended, over[0].report], ['done', 'completed', RECAP]);
    assert.equal(readTwice(WORDS_ONLY).over[0].report, 'Готово. Форма входа больше не теряет пароль.\n• поле очищалось при перерисовке');
  });

  test('asked to send the gist, the collector sends it at every level, and the bot says it under the news of the turn', () => {
    assert.deepEqual(messagesAt('names', { digest: true }, WITH_RECAP), [`✅ shop: ход закончен за 2 мин\nДействий: 2 · файлов: 1\n\n${RECAP}`]);
    assert.deepEqual(messagesAt('none', { digest: true }, WITH_RECAP), [`✅ Агент: ход закончен за 2 мин\nДействий: 2 · файлов: 1\n\n${RECAP}`]);
    assert.deepEqual(messagesAt('full', { digest: true }, WITH_RECAP), [`✅ shop: ход закончен за 2 мин\nДействий: 2 · файлов: 1\nПочинить форму входа\n\n${RECAP}`]);
    assert.deepEqual(messagesAt('names', { digest: true }, WORDS_ONLY), ['✅ shop: ход закончен за 2 мин\nДействий: 1 · файлов: 1\n\nГотово. Форма входа больше не теряет пароль.\n• поле очищалось при перерисовке']);
  });

  test('not asked, it sends no word of the report, at any level: the message is as it was', () => {
    for (const level of LEVELS) {
      for (const also of [undefined, {}, { digest: false }]) {
        const [message] = messagesAt(level, also, WITH_RECAP) as [string];
        assert.match(message, /^✅ .+: ход закончен за 2 мин\nДействий: 2 · файлов: 1/, level);
        assert.doesNotMatch(message, /пароль|Тесты зелёные|Готово/, `${level}, ${JSON.stringify(also)}`);
      }
    }
    const { over } = readTwice(WITH_RECAP);
    for (const level of LEVELS) assert.doesNotMatch(JSON.stringify(redactFacts(over, level)), /пароль|Тесты зелёные/, level);
  });

  test('the gist does not change when the bot speaks: a town that is being watched gets no message, with a gist or without', () => {
    assert.deepEqual(messagesAt('names', { digest: true }, WITH_RECAP, { watched: true }), []);
    assert.deepEqual(messagesAt('names', {}, WITH_RECAP, { watched: true }), []);
  });

  test('a turn broken by an API error is told without a gist, whatever was summed up before', () => {
    const broken: Array<[number, Entry]> = [[115000, recapCall(0, 'm2', 't2', RECAP)], [116000, result(0, 't2')], [116100, request(0)], [120000, { ...says(0, 'm3', 'API Error: 529'), isApiErrorMessage: true, error: 'server_error' }]];
    const [message] = messagesAt('names', { digest: true }, broken) as [string];
    assert.match(message, /^⚠️ shop: ход прерван ошибкой API/);
    assert.doesNotMatch(message, /пароль/);
  });
});

// ---------------------------------------------------------------------------------------------
// The collector's switch
// ---------------------------------------------------------------------------------------------

describe('the collector and --digest', () => {

  const SESSION = '66666666-6666-4666-8666-666666666666';
  let sandbox: string;
  let real: ReturnType<typeof snapshot>;
  let homes = 0;

  before(() => {
    sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'agentograd-digest-home-'));
    real = snapshot(REAL_SETTINGS);
  });

  after(() => {
    fs.rmSync(sandbox, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    assert.deepEqual(snapshot(REAL_SETTINGS), real, `${REAL_SETTINGS} was touched`);
  });

  /** A home directory of its own, with one session in it whose turn ended a minute ago with a recap and last words. */
  function homeWithSession() {
    const home = path.join(sandbox, `home-${++homes}`);
    const file = path.join(home, '.claude', 'projects', 'C--work-shop', `${SESSION}.jsonl`);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const start = Date.now() - 3 * MIN;
    const at = (ms: number, entry: Entry) => ({ ...entry, timestamp: new Date(start + ms).toISOString() });
    const entries = [
      at(0, prompt(0)), at(100, request(0)), at(1000, call(0, 'm1', 't1', 'Edit', { file_path: `${SHOP}\\login.js` })), at(60000, result(0, 't1')), at(60100, request(0)),
      at(115000, recapCall(0, 'm2', 't2', RECAP)), at(116000, result(0, 't2')), at(116100, request(0)), at(120000, says(0, 'm3', LAST_WORDS)),
    ];
    fs.writeFileSync(file, entries.map(entry => `${JSON.stringify(entry)}\n`).join(''));
    return home;
  }

  /** The home of a program started here; its clock is in no place, so the collector asks no weather service anything. */
  const inHome = (home: string) => environment(home, { TZ: 'UTC' });

  /** The collector, run for a moment with the relay played by a function; prints what it pushed, what it said and what it saved. */
  const COLLECTOR = `
    const path = require('path');
    const home = process.argv[1];
    const settings = require(path.join(process.cwd(), 'server', 'settings.ts'));
    if (!settings.SETTINGS_FILE.startsWith(home + path.sep)) process.exit(${NOT_REDIRECTED});
    const pushes = [];
    const asked = [];
    globalThis.fetch = async (url, options = {}) => {
      asked.push(new URL(String(url)).hostname);
      if (options.body) pushes.push(JSON.parse(options.body));
      return { ok: true, status: 200, json: async () => ({ ok: true }) };
    };
    const lines = [];
    console.log = line => lines.push(String(line));
    console.error = line => lines.push(String(line));
    require(path.join(process.cwd(), 'server', 'collector.ts')).main(JSON.parse(process.argv[2]));
    setTimeout(() => {
      process.stdout.write(JSON.stringify({ pushes, asked: [...new Set(asked)], lines, saved: settings.readSettings() }));
      process.exit(0);
    }, 1500);
  `;
  const PAIRED = ['--code', 'ag1.test.1.code', '--server', 'http://relay.example.test'];

  function run(t: test.TestContext, home: string, args: string[]) {
    const result = spawnSync(process.execPath, ['-e', COLLECTOR, home, JSON.stringify(args)], { env: inHome(home), cwd: ROOT, encoding: 'utf8', timeout: 60000, windowsHide: true });
    if (result.status === NOT_REDIRECTED) {
      t.skip('the home directory of the started program could not be redirected');
      return null;
    }
    assert.equal(result.status, 0, `status ${result.status}\nstdout: ${result.stdout}\nstderr: ${result.stderr}`);
    return JSON.parse(result.stdout);
  }
  const reportsIn = (out: { pushes: Array<{ agents: Array<{ report: string | null }> }> }) => out.pushes.flatMap(push => push.agents).map(agent => agent.report);

  test('without --digest no word of a report leaves the computer, at any level', t => {
    for (const level of ['none', 'names', 'full']) {
      const out = run(t, homeWithSession(), [...PAIRED, '--detail', level]);
      if (!out) return;
      assert.ok(out.pushes.length >= 1 && out.pushes[0].agents.length === 1, JSON.stringify(out.lines));
      assert.deepEqual([...new Set(reportsIn(out))], [null], level);
      assert.doesNotMatch(JSON.stringify(out.pushes), /пароль|Тесты зелёные/, level);
      assert.equal('digest' in out.saved, false);
      assert.deepEqual(out.asked, ['relay.example.test']);
    }
  });

  test('--digest sends the gist with the sheet of the finished turn; it is remembered until --no-digest', t => {
    const home = homeWithSession();
    const on = run(t, home, [...PAIRED, '--digest']);
    if (!on) return;
    assert.deepEqual([...new Set(reportsIn(on))], [RECAP]);
    assert.equal(on.saved.digest, true);
    assert.ok(on.lines.some((line: string) => /выжимка/.test(line) && /--no-digest/.test(line)), on.lines.join('\n'));
    // the report is all that is added: at this level the title of the session still stays at home
    assert.equal(on.pushes[0].agents[0].title, null);
    assert.deepEqual(on.asked, ['relay.example.test'], 'the gist is made on the computer: nobody is asked to make it');

    const again = run(t, home, []);
    assert.deepEqual([...new Set(reportsIn(again))], [RECAP], 'the next run sends it without being told again');

    const off = run(t, home, ['--no-digest']);
    assert.deepEqual([...new Set(reportsIn(off))], [null]);
    assert.equal('digest' in off.saved, false);
    assert.equal(off.lines.some((line: string) => /выжимка/.test(line)), false);
    assert.deepEqual([...new Set(reportsIn(run(t, home, [])))], [null]);

    // at the level of no names the gist is sent as the agent wrote it, when it is asked for
    const none = run(t, homeWithSession(), [...PAIRED, '--detail', 'none', '--digest']);
    assert.deepEqual([...new Set(reportsIn(none))], [RECAP]);
    assert.equal(none.pushes[0].agents[0].project, null);
  });

  test('the usage names the switch, and both of its sides together are a mistake', () => {
    const home = path.join(sandbox, `home-${++homes}`);
    fs.mkdirSync(home);
    const started = (args: string[]) => spawnSync(process.execPath, [path.join(ROOT, 'collector.ts'), ...args], { env: inHome(home), cwd: ROOT, encoding: 'utf8', timeout: 60000, windowsHide: true });
    const help = started(['--help']);
    assert.equal(help.status, 0);
    for (const flag of ['--digest', '--no-digest']) assert.ok(help.stdout.includes(flag), flag);
    const both = started([...PAIRED, '--digest', '--no-digest']);
    assert.equal(both.status, 2);
    assert.match(both.stderr, /--digest и --no-digest/);
    for (const args of [['--digest=yes'], ['--no-digest=1']]) assert.equal(started([...PAIRED, ...args]).status, 2, args.join(' '));
    assert.deepEqual(fs.readdirSync(home), [], 'nothing was written');
    const server = spawnSync(process.execPath, [path.join(ROOT, 'server.ts'), '--digest'], { env: inHome(home), cwd: ROOT, encoding: 'utf8', timeout: 60000, windowsHide: true });
    assert.equal(server.status, 2, 'the local server sends nothing anywhere: it has no such switch');
  });
});
