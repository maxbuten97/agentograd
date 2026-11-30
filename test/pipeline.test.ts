/**
 * The modules together, in the order the data travels:
 *   transcripts -> SessionWatcher -> redactFacts -> (JSON) -> cleanFacts -> Hub -> notifier
 * The fact sheets here are not written by hand: they come from the collector's own reading of
 * transcript files, so these tests show what the relay does with what a real collector sends.
 */

import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { inWords } from '../testkit/words.ts';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import serverConfig from '../server/config.ts';
import { SessionWatcher } from '../server/watcher.ts';
import { classifyTool } from '../server/toolCatalog.ts';
import { redactFacts, LEVELS } from '../server/redact.ts';
import { outgoing } from '../server/collector.ts';
import { cleanFacts } from '../relay/sanitize.ts';
import { Hub } from '../relay/hub.ts';
import { createNotifier } from '../relay/notifier.ts';
import { loadTown } from '../relay/town.ts';
import { wire } from '../testkit/wire.ts';
import type { Fact, Sheet } from '../types/facts.ts';

const SEC = 1000;
const MIN = 60 * SEC;
const HUB_LIMITS = { offlineMs: 45e3, keepMs: 12 * 3600e3, maxViewersPerUser: 4, maxMachinesPerUser: 4 };
const unwatched = { watched: false };

const ASKING = '11111111-1111-4111-8111-111111111111';
const FINISHED = '22222222-2222-4222-8222-222222222222';
const SUPERVISING = '33333333-3333-4333-8333-333333333333';
const RETRYING = '44444444-4444-4444-8444-444444444444';
const QUESTION = 'Какую базу данных использовать: PostgreSQL или SQLite?';
const SHOP = 'C:\\Users\\ivan\\projects\\shop';

const kindOf = (message: string) => (
  message.startsWith('❓') ? 'question'
    : message.startsWith('🔐') ? 'approval'
      : message.startsWith('✅') ? 'finished'
        : message.startsWith('⚠') ? 'error'
          : `unknown: ${message}`
);
const kinds = (messages: Array<string | undefined> | undefined) => (messages as string[]).map(kindOf);

let projectsDir: string;
/** The moment the transcripts below start at: two minutes before the tests run. */
let base: number;
let now: number;
/** Fact sheets as the collector reads them from the transcripts. */
let facts: Sheet[];
let notifierDeps: Parameters<typeof createNotifier>[0];

/** Writes the transcripts of four sessions the way Claude Code lays them out on disk. */
function writeTranscripts() {
  const iso = (ms: number) => new Date(base + ms).toISOString();
  const context = (cwd: string) => ({ cwd, gitBranch: 'feature/login', entrypoint: 'cli' });
  const prompt = (ms: number, cwd: string, text: string) => ({ type: 'user', timestamp: iso(ms), ...context(cwd), origin: { kind: 'human' }, message: { role: 'user', content: text } });
  const request = (ms: number) => ({ type: 'api-request', timestamp: iso(ms) });
  const toolUse = (ms: number, cwd: string, calls: Array<[string, string, unknown]>) => ({
    type: 'assistant', timestamp: iso(ms), ...context(cwd),
    message: { role: 'assistant', model: 'claude-fable-5-2', stop_reason: 'tool_use', content: calls.map(([id, name, input]) => ({ type: 'tool_use', id, name, input })) },
  });
  const toolResult = (ms: number, cwd: string, id: string, isError = false) => ({
    type: 'user', timestamp: iso(ms), ...context(cwd),
    message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, is_error: isError, content: 'output' }] },
  });
  const answer = (ms: number, cwd: string, text: string) => ({
    type: 'assistant', timestamp: iso(ms), ...context(cwd),
    message: { role: 'assistant', model: 'claude-fable-5-2', stop_reason: 'end_turn', content: [{ type: 'text', text }] },
  });

  const write = (file: string, entries: unknown[]) => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, entries.map(entry => `${JSON.stringify(entry)}\n`).join(''));
  };
  const project = path.join(projectsDir, 'C--Users-ivan-projects-shop');

  // a turn that has read, searched, run a command, used an MCP tool and a web page,
  // and now waits with a held edit and a question
  write(path.join(project, `${ASKING}.jsonl`), [
    { type: 'custom-title', customTitle: 'Починить форму входа' },
    prompt(0, SHOP, 'Почини форму входа'),
    request(100),
    toolUse(2000, SHOP, [['t1', 'Read', { file_path: `${SHOP}\\src\\login.js` }]]),
    toolResult(2100, SHOP, 't1'),
    request(2200),
    toolUse(4000, SHOP, [['t2', 'Grep', { pattern: 'password', path: SHOP }]]),
    toolResult(4100, SHOP, 't2'),
    request(4200),
    toolUse(6000, SHOP, [['t3', 'Bash', { command: 'npm test -- --grep login', description: 'Run the login tests' }]]),
    toolResult(9000, SHOP, 't3', true),
    request(9100),
    toolUse(11000, SHOP, [['t4', 'mcp__github__create_issue', { title: 'Login is broken' }]]),
    toolResult(11500, SHOP, 't4'),
    request(11600),
    toolUse(13000, SHOP, [['t5', 'WebFetch', { url: 'https://example.com/docs/login?x=1' }]]),
    toolResult(13500, SHOP, 't5'),
    { type: 'system', subtype: 'compact_boundary', timestamp: iso(13700) },
    request(13800),
    toolUse(15000, SHOP, [
      ['t6', 'Edit', { file_path: `${SHOP}\\src\\login.js`, old_string: 'a', new_string: 'b' }],
      ['t7', 'AskUserQuestion', { questions: [{ question: QUESTION }] }],
    ]),
  ]);

  // a turn that ended two minutes ago
  write(path.join(project, `${FINISHED}.jsonl`), [
    { type: 'ai-title', aiTitle: 'Обновить зависимости' },
    prompt(0, SHOP, 'Обнови зависимости'),
    request(100),
    toolUse(1000, SHOP, [['t1', 'TodoWrite', { todos: [{ status: 'in_progress', content: 'Update', activeForm: 'Updating the packages' }] }]]),
    toolResult(1100, SHOP, 't1'),
    request(1200),
    answer(3000, SHOP, 'Готово'),
  ]);

  // a turn that is over while its helper is still at work
  const blog = '/home/ivan/projects/blog';
  write(path.join(projectsDir, '-home-ivan-projects-blog', `${SUPERVISING}.jsonl`), [
    prompt(0, blog, 'Найди все вызовы'),
    request(100),
    toolUse(1000, blog, [['t1', 'Agent', { description: 'Find every call', subagent_type: 'Explore', prompt: 'look', run_in_background: true }]]),
    toolResult(1200, blog, 't1'),
    request(1300),
    answer(2000, blog, 'Помощник работает'),
  ]);
  const helpers = path.join(projectsDir, '-home-ivan-projects-blog', SUPERVISING, 'subagents');
  write(path.join(helpers, 'agent-a1b2c3.jsonl'), [
    request(1500),
    toolUse(30000, blog, [['h1', 'Glob', { pattern: 'src/**/*.js' }]]),
  ]);
  fs.writeFileSync(path.join(helpers, 'agent-a1b2c3.meta.json'), JSON.stringify({ agentType: 'Explore', description: 'Find every call', finished: false }));

  // a request that the API refused and that is being retried
  write(path.join(projectsDir, '-home-ivan-projects-blog', `${RETRYING}.jsonl`), [
    prompt(0, blog, 'Ещё вопрос'),
    request(20000),
    { type: 'system', subtype: 'api_error', timestamp: iso(40000), retryAttempt: 2, maxRetries: 10 },
  ]);
}

before(async () => {
  projectsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentograd-pipeline-'));
  base = Date.now() - 2 * MIN;
  now = base + 2 * MIN;
  writeTranscripts();

  const watcher = new SessionWatcher({ ...serverConfig, projectsDir });
  watcher.discover(now);
  watcher.poll();
  facts = watcher.snapshot(now);

  notifierDeps = { ...(await loadTown()), minTurnMs: 30 * SEC };
});

after(() => {
  fs.rmSync(projectsDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

const byId = (id: string) => facts.find(fact => fact.id === id)!;

describe('pipeline: from the collector to the relay', () => {
  test('the collector reads the transcripts as expected (the tests below rest on this)', () => {
    assert.deepEqual(facts.map(fact => fact.id).sort(), [ASKING, FINISHED, SUPERVISING, `${SUPERVISING}/a1b2c3`, RETRYING].sort());
    const asking = byId(ASKING);
    assert.equal(asking.phase, 'tool');
    assert.equal(asking.project, 'shop');
    assert.equal(asking.title, 'Починить форму входа');
    assert.deepEqual(asking.pending.map(item => [item.kind, item.tool]), [['code', 'Edit'], ['ask', 'AskUserQuestion']]);
    assert.deepEqual(asking.recent.map(item => item.kind), ['research', 'research', 'terminal', 'integration', 'web', 'compact', 'code', 'ask']);
    assert.equal(asking.recent[2].failed, true);
    assert.equal(asking.turnStartedAt, base);
    assert.equal(byId(FINISHED).phase, 'done');
    assert.equal(byId(FINISHED).ended, 'completed');
    assert.equal(byId(SUPERVISING).phase, 'done');
    assert.deepEqual(byId(RETRYING).apiRetry, { attempt: 2, max: 10, at: base + 40000 });
    const helper = byId(`${SUPERVISING}/a1b2c3`);
    assert.deepEqual([helper.role, helper.parentId, helper.agentType, helper.finished], ['sub', SUPERVISING, 'Explore', false]);
  });

  test('what the collector sends passes the relay\'s sanitizer unchanged, at every level of detail', () => {
    for (const level of LEVELS) {
      const sent = wire(outgoing(facts, { detail: level }, null));
      assert.deepEqual(cleanFacts(wire(sent), 0), sent, `level ${level}`);
    }
  });

  test('the sanitizer moves the collector\'s clock to the relay\'s and changes nothing else', () => {
    const shift = -7 * MIN - 123;
    // (everything the watcher knows, as a collector that keeps nothing back sends it)
    const sent = outgoing(facts, { detail: 'full', digest: true }, null);
    const cleaned = cleanFacts(wire(sent), shift)!;
    const asking = cleaned.find(fact => fact.id === ASKING)!;
    assert.equal(asking.lastEventAt, byId(ASKING).lastEventAt + shift);
    assert.equal(asking.turnStartedAt, base + shift);
    assert.deepEqual(asking.recent.map(item => item.at), byId(ASKING).recent.map(item => item.at + shift));
    assert.deepEqual(asking.pending.map(item => item.at), byId(ASKING).pending.map(item => item.at + shift));
    assert.equal(cleaned.find(fact => fact.id === RETRYING)!.apiRetry!.at, base + 40000 + shift);
    const timeless = (sheets: unknown) =>JSON.parse(JSON.stringify(sheets, (key, value) => (['at', 'lastEventAt', 'turnStartedAt', 'endedAt'].includes(key) ? undefined : value)));
    assert.deepEqual(timeless(cleaned), timeless(sent));
  });

  test('every kind of work the tool catalogue knows is known to the relay', () => {
    const tools = [
      'Edit', 'MultiEdit', 'Write', 'NotebookEdit', 'Read', 'Grep', 'Glob', 'LS', 'Bash', 'PowerShell', 'Monitor', 'BashOutput', 'TaskOutput', 'KillShell', 'TaskStop',
      'WebSearch', 'WebFetch', 'Agent', 'Task', 'Workflow', 'SendMessage', 'TodoWrite', 'EnterPlanMode', 'AskUserQuestion', 'ExitPlanMode',
      'SubagentHandback', 'SendUserFile', 'Artifact', 'Skill', 'ToolSearch', 'TaskCreate', 'TaskUpdate', 'mcp__ccd_turn__update_plan', 'mcp__ccd_turn__wrap_up',
      'mcp__ccd_session__start_session', 'mcp__playwright__browser_click', 'mcp__github__create_issue', 'SomethingNobodyHasSeenYet',
    ];
    const seen = new Set();
    for (const tool of tools) {
      const { kind } = classifyTool(tool, {});
      seen.add(kind);
      const sheet = { ...byId(FINISHED), activity: { kind, tool, detail: null, detailType: null, at: now, failed: false } };
      const [cleaned] = cleanFacts(wire([sheet]), 0)!;
      assert.ok(cleaned.activity, `${tool} is "${kind}" for the collector, and the relay drops that kind`);
      assert.equal(cleaned.activity.kind, kind);
    }
    assert.deepEqual([...seen].sort(), ['ask', 'code', 'delegate', 'integration', 'other', 'plan', 'report', 'research', 'terminal', 'web']);
  });
});

describe('pipeline: from the transcripts to the messages', () => {
  /** One report of the collector, taken in by a relay. */
  function relayWith(level: string, shift = 0) {
    const hub = new Hub(HUB_LIMITS);
    const notifier = inWords(createNotifier(notifierDeps));
    const receive = (userId: string, machineId: string, relayNow: number, clockShift = shift) => {
      hub.accept(userId, machineId, cleanFacts(wire(redactFacts(facts, level)), clockShift)!, relayNow);
      return notifier.review(userId, hub.view(userId, relayNow).agents, relayNow, { watched: hub.isWatched(userId) });
    };
    return { hub, notifier, receive };
  }

  test('a question asked on the computer reaches the person once, among four sessions', () => {
    const relay = relayWith('full');
    const messages = relay.receive('501', 'machine-1', now);
    assert.deepEqual(kinds(messages), ['question']);
    assert.ok(messages[0]!.includes('shop'), messages[0]);
    assert.ok(messages[0]!.includes(QUESTION.slice(0, 40)), messages[0]);
    assert.deepEqual(relay.receive('501', 'machine-1', now + 15 * SEC), [], 'the next report brings nothing new');
    assert.deepEqual(relay.receive('501', 'machine-1', now + 30 * SEC), []);
  });

  test('at the names level the message comes without the text of the question', () => {
    const messages = relayWith('names').receive('501', 'machine-1', now);
    assert.deepEqual(kinds(messages), ['question']);
    assert.ok(messages[0]!.includes('shop'), messages[0]);
    assert.ok(!messages[0]!.includes('PostgreSQL') && !messages[0]!.includes('баз'), messages[0]);
  });

  test('at the none level the message names neither the project nor the question', () => {
    const messages = relayWith('none').receive('501', 'machine-1', now);
    assert.deepEqual(kinds(messages), ['question']);
    assert.ok(!messages[0]!.includes('shop') && !messages[0]!.includes('PostgreSQL') && !messages[0]!.includes('Починить'), messages[0]);
    assert.doesNotMatch(messages[0]!,/null|undefined/);
  });

  test('the sessions that are finished, supervising or retrying give no message when first seen', () => {
    const relay = relayWith('full');
    const others = facts.filter(fact => fact.id !== ASKING);
    relay.hub.accept('501', 'machine-1', cleanFacts(wire(others), 0)!, now);
    assert.deepEqual(relay.notifier.review('501', relay.hub.view('501', now).agents, now, unwatched), []);
  });

  test('a question is announced once, however the measured difference of the clocks wobbles from report to report', () => {
    // relay.ts has to measure the shift per report (its clock minus the collector's sentAt), and the
    // time a report spends on the way is never the same twice
    const relay = relayWith('full');
    const sent = [1200, 1207, 1193, 1264, 1200, 1201].map((shift, index) => relay.receive('501', 'machine-1', now + shift + index * 15 * SEC, shift).length);
    assert.deepEqual(sent, [1, 0, 0, 0, 0, 0], 'messages per report');
  });

  test('a session that two machine ids report is announced as finished once', () => {
    const hub = new Hub(HUB_LIMITS);
    const notifier = inWords(createNotifier(notifierDeps));
    const sheet = { ...byId(FINISHED), title: 'Обновить зависимости' };
    const running = { ...sheet, phase: 'thinking', ended: null, lastEventAt: base + SEC } as Fact;
    const done = { ...sheet, phase: 'done', ended: 'completed', lastEventAt: base + 45 * SEC } as Fact;

    // the report under the old machine id stays as it was, in the middle of the turn
    hub.accept('501', 'old-machine-id', [running], base + 2 * SEC);
    assert.deepEqual(notifier.review('501', hub.view('501', base + 2 * SEC).agents, base + 2 * SEC, unwatched), []);
    // the same computer goes on reporting under a new id, and the turn ends
    hub.accept('501', 'new-machine-id', [done], base + 46 * SEC);
    const sent = [46, 61, 76, 91].map(seconds => notifier.review('501', hub.view('501', base + seconds * SEC).agents, base + seconds * SEC, unwatched).length);
    assert.ok(sent.reduce((sum, count) => sum + count, 0) <= 1, `messages per review: ${sent.join(', ')}`);
  });

  test('two people: each gets messages about the own agents only', () => {
    const hub = new Hub(HUB_LIMITS);
    const notifier = inWords(createNotifier(notifierDeps));
    const shop = facts.filter(fact => fact.project === 'shop');
    const blog = facts.filter(fact => fact.project === 'blog');
    assert.ok(shop.length >= 2 && blog.length >= 2);
    hub.accept('anna', 'pc', cleanFacts(wire(shop), 0)!, now);
    hub.accept('boris', 'pc', cleanFacts(wire(blog), 0)!, now);

    const round = (at: number) => Object.fromEntries([...hub.reports(at)].map(([userId, view]) => [userId, notifier.review(userId, view.agents, at, { watched: hub.isWatched(userId) })]));
    const first = round(now);
    assert.deepEqual(Object.keys(first).sort(), ['anna', 'boris']);
    assert.deepEqual(kinds(first.anna), ['question']);
    assert.deepEqual(first.boris, []);
    assert.doesNotMatch(first.anna.join('\n'), /blog/);

    // Boris's helper finishes: his supervised turn is over, and it is his message alone
    const finishedBlog = blog.map(fact => (fact.role === 'sub' ? { ...fact, finished: true } : fact));
    hub.accept('boris', 'pc', cleanFacts(wire(finishedBlog), 0)!, now + SEC);
    const second = round(now + SEC);
    assert.deepEqual(second.anna, []);
    assert.doesNotMatch(second.boris.join('\n'), /shop|PostgreSQL/);
  });
});
