/**
 * server/redact.ts: what may leave the computer.
 * Every name and every free text in the sample carries a marker, so a leak shows up as a marker
 * in the output, wherever it hides.
 */

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';

import { redactFacts, LEVELS } from '../server/redact.ts';
import type { Activity, Kind, Sheet } from '../types/facts.ts';

const T = 1800000000000;

const call = (kind: Kind, tool: string | null, detail: string | null, detailType: Activity['detailType'], at = T, failed = false): Activity => ({ kind, tool, detail, detailType, at, failed } as Activity);

const EDIT = call('code', 'Edit', 'NAME_FILE.js', 'file', T - 9000);
const READ = call('research', 'Read', 'NAME_OTHER_FILE.md', 'file', T - 8000);
const FOLDER = call('research', 'LS', 'NAME_FOLDER', 'file', T - 7500);
const GREP = call('research', 'Grep', 'TEXT_PATTERN', 'text', T - 7000);
const BASH = call('terminal', 'Bash', 'TEXT_COMMAND --token=1', 'text', T - 6000, true);
const SEARCH = call('web', 'WebSearch', 'TEXT_QUERY', 'text', T - 5000);
const FETCH = call('web', 'WebFetch', 'TEXT_HOST.example', 'text', T - 4500);
const MCP = call('integration', 'mcp__NAMESERVER__NAMETOOL', null, null, T - 4000);
const MCP_BROWSER = call('web', 'mcp__NAMEBROWSER__navigate', 'TEXT_SITE.example', 'text', T - 3500);
const COMPACT = call('compact', null, null, null, T - 3000);
const TASK = call('delegate', 'Agent', 'TEXT_TASK', 'text', T - 2500);
const UNTYPED = call('other', 'Skill', 'TEXT_UNTYPED', null, T - 2000);
const ASK = call('ask', 'AskUserQuestion', 'TEXT_QUESTION?', 'text', T - 1000);

const BUILT_IN_TOOLS = ['Edit', 'Read', 'LS', 'Grep', 'Bash', 'WebSearch', 'WebFetch', 'Agent', 'Skill', 'AskUserQuestion'];

const main = () => ({
  id: '11111111-2222-4333-8444-555555555555',
  role: 'main',
  parentId: null,
  title: 'TEXT_TITLE',
  agentType: null,
  finished: false,
  project: 'NAME_PROJECT',
  branch: 'NAME_BRANCH',
  model: 'claude-fable-5-2',
  entrypoint: 'cli',
  phase: 'tool',
  ended: null,
  error: null,
  activity: { ...ASK },
  pending: [{ ...EDIT }, { ...MCP }, { ...ASK }],
  apiRetry: { attempt: 1, max: 10, at: T - 500 },
  lastEventAt: T - 1000,
  turnStartedAt: T - 60000,
  recent: [EDIT, READ, FOLDER, GREP, BASH, SEARCH, FETCH, MCP, MCP_BROWSER, COMPACT, TASK, UNTYPED, ASK].map(item => ({ ...item })),
  report: null,
  letter: null,
  answer: null,
} as Sheet);

const helper = () => ({
  ...main(),
  id: '11111111-2222-4333-8444-555555555555/agent-7',
  role: 'sub',
  parentId: '11111111-2222-4333-8444-555555555555',
  title: 'TEXT_HELPER_TASK',
  agentType: 'NAME_AGENT_TYPE',
  finished: true,
  phase: 'done',
  ended: 'completed',
  activity: { ...BASH },
  pending: [],
  apiRetry: null,
  turnStartedAt: null,
  recent: [{ ...READ }, { ...BASH }],
} as Sheet);

const idle = () => ({ ...main(), id: 'idle', phase: 'done', ended: 'error', error: 'rate_limit', activity: null, pending: [], apiRetry: null, recent: [] } as Sheet);

/** An agent whose turn ran to its end: its sheet carries the gist of what it reported. */
const finished = () => ({
  ...main(), id: 'finished', phase: 'done', ended: 'completed', activity: { ...EDIT }, pending: [], apiRetry: null, recent: [{ ...EDIT }],
  report: ['TEXT_REPORT: NAME_FILE.js is fixed.', '• TEXT_REPORT_ITEM'].join('\n'),
} as Sheet);

const sample = () => [main(), helper(), idle(), finished()];
/** The same sheets as they leave without the gist of the reports: it is sent only when asked for. */
const withoutReports = () => sample().map(fact => ({ ...fact, report: null }));

const activitiesOf = (fact: Sheet) => [fact.activity, ...fact.pending, ...fact.recent].filter(Boolean) as Activity[];

function deepFreeze<T>(value: T): T {
  if (value && typeof value === 'object') {
    Object.values(value).forEach(deepFreeze);
    Object.freeze(value);
  }
  return value;
}

describe('redactFacts: levels', () => {
  test('the levels are none, names and full', () => {
    assert.deepEqual([...LEVELS].sort(), ['full', 'names', 'none']);
  });

  test('full leaves the fact sheets unchanged, but for the gist of the reports', () => {
    assert.deepEqual(redactFacts(sample(), 'full'), withoutReports());
    assert.deepEqual(redactFacts(sample(), 'full', { digest: true }), sample());
  });

  test('the gist of a report leaves the computer only when it is asked for, whatever the level', () => {
    for (const level of LEVELS) {
      const plain = redactFacts(sample(), level);
      assert.deepEqual(plain.map(fact => fact.report), [null, null, null, null], level);
      assert.doesNotMatch(JSON.stringify(plain), /TEXT_REPORT/, level);
      for (const also of [undefined, {}, { digest: false }, { digest: null }, { digest: 'yes' }, { digest: 1 }, { report: true }]) {
        assert.doesNotMatch(JSON.stringify(redactFacts(sample(), level, also as never)), /TEXT_REPORT/, `${level}, ${JSON.stringify(also)}: only a plain yes is a yes`);
      }

      const asked = redactFacts(sample(), level, { digest: true });
      assert.deepEqual(asked.map(fact => fact.report), [null, null, null, finished().report], level);
      // and it is the only thing the request adds: everything else is as the level has it
      assert.deepEqual(asked.map(fact => ({ ...fact, report: null })), plain, level);
    }
    // (the words of a report are the agent's own: asked for at the level of no names, they come with theirs)
    assert.match(JSON.stringify(redactFacts(sample(), 'none', { digest: true })), /NAME_FILE[.]js is fixed/);
  });

  test('names keeps projects, branches, file names and tool names', () => {
    const redacted = redactFacts(sample(), 'names');
    assert.equal(redacted[0].project, 'NAME_PROJECT');
    assert.equal(redacted[0].branch, 'NAME_BRANCH');
    const kept = activitiesOf(redacted[0]).filter(item => item.detail !== null);
    assert.deepEqual(kept.map(item => [item.detail, item.detailType]), [
      ['NAME_FILE.js', 'file'],
      ['NAME_FILE.js', 'file'], ['NAME_OTHER_FILE.md', 'file'], ['NAME_FOLDER', 'file'],
    ], 'only details that are file names stay: one pending, three recent');
    assert.deepEqual(activitiesOf(redacted[0]).map(item => item.tool), activitiesOf(main()).map(item => item.tool), 'tool names stay, those of MCP tools as well');
    assert.equal(redacted[1].recent[0].detail, 'NAME_OTHER_FILE.md');
  });

  test('names drops every detail that is free text, and the title of a session that has no namesake', () => {
    const [alone, itsHelper] = redactFacts([main(), helper()], 'names');
    assert.equal(alone.title, null);
    assert.equal(itsHelper.title, null, 'the task of a helper is free text as well');
    assert.equal(alone.activity!.detail, null, 'the question');
    assert.equal(itsHelper.activity!.detail, null, 'the command');
    assert.doesNotMatch(JSON.stringify([alone, itsHelper]), /TEXT_/);
  });

  test('names keeps the titles of sessions in projects of one name: there the title is the name a session is told by', () => {
    // (of the sample, three sessions are of one project; the fourth sheet is a helper of one of them)
    const redacted = redactFacts(sample(), 'names');
    assert.deepEqual(redacted.map(fact => fact.title), ['TEXT_TITLE', null, 'TEXT_TITLE', 'TEXT_TITLE'], 'the sessions, and not the helper');
    // nothing else that is text goes with the titles
    assert.doesNotMatch(JSON.stringify(redacted.map(fact => ({ ...fact, title: null }))), /TEXT_/);
    // a project of another name is no namesake, and neither are sessions that name no project at all
    const apart = redactFacts([main(), { ...idle(), project: 'NAME_OTHER' }, { ...finished(), project: null }, { ...main(), id: 'unnamed', project: null }], 'names');
    assert.deepEqual(apart.map(fact => fact.title), [null, null, null, null]);
    // a session and its own helper are no namesakes either
    assert.deepEqual(redactFacts([main(), helper(), { ...helper(), id: 'another-helper' }], 'names').map(fact => fact.title), [null, null, null]);
    // and at the level of no names no title leaves, namesakes or not
    assert.deepEqual(redactFacts(sample(), 'none').map(fact => fact.title), [null, null, null, null]);
    assert.deepEqual(redactFacts(sample(), 'full').map(fact => fact.title), ['TEXT_TITLE', 'TEXT_HELPER_TASK', 'TEXT_TITLE', 'TEXT_TITLE'], 'at the level of everything, all of them, as before');
  });

  test('names drops a detail whose type is not known to be a file name', () => {
    for (const detailType of [null, undefined, 'text', 'TEXT', 'File', 'path', '', 0, true, ['file'], { is: 'file' }]) {
      const fact = { ...main(), activity: call('other', 'Skill', 'TEXT_MAYBE', detailType as never), pending: [], recent: [] };
      const [redacted] = redactFacts([fact], 'names');
      assert.equal(redacted.activity!.detail, null, `detailType ${JSON.stringify(detailType)}`);
    }
  });

  test('none drops all names and details', () => {
    const redacted = redactFacts(sample(), 'none');
    for (const fact of redacted) {
      assert.equal(fact.title, null);
      assert.equal(fact.project, null);
      assert.equal(fact.branch, null);
      assert.equal(fact.agentType, null);
      for (const item of activitiesOf(fact)) {
        assert.equal(item.detail, null);
        assert.equal(item.detailType, null);
      }
    }
    assert.doesNotMatch(JSON.stringify(redacted), /NAME|TEXT_/i);
  });

  test('none drops the names of MCP tools and keeps the names of built-in tools', () => {
    const [redacted] = redactFacts(sample(), 'none');
    const tools = redacted.recent.map(item => item.tool);
    assert.deepEqual(tools, ['Edit', 'Read', 'LS', 'Grep', 'Bash', 'WebSearch', 'WebFetch', null, null, null, 'Agent', 'Skill', 'AskUserQuestion']);
    assert.deepEqual(redacted.pending.map(item => item.tool), ['Edit', null, 'AskUserQuestion']);
    assert.equal(redacted.activity!.tool, 'AskUserQuestion');
    for (const tool of BUILT_IN_TOOLS) assert.ok(tools.includes(tool), tool);
    for (const item of activitiesOf(redacted)) assert.ok(item.tool === null || !item.tool.startsWith('mcp__'));
  });

  test('none still says what kind of work it is, also for MCP tools', () => {
    const [redacted] = redactFacts(sample(), 'none');
    assert.deepEqual(redacted.recent.map(item => item.kind), main().recent.map(item => item.kind));
    assert.deepEqual(redacted.pending.map(item => item.kind), ['code', 'integration', 'ask']);
  });

  test('an unknown level throws', () => {
    const levels = [undefined, null, '', 'FULL', 'Full', 'Names', 'NONE', ' none', 'none ', 'all', 'everything', 'name', 'nothing', 'constructor', '__proto__', 'toString', 'length', '0', 0, 1, 2, true, false, {}, [], ['full'], ['none', 'full']];
    for (const level of levels) {
      assert.throws(() => redactFacts(sample(), level), `level ${JSON.stringify(level)}`);
      assert.throws(() => redactFacts([], level), `level ${JSON.stringify(level)} with nothing to send`);
    }
  });
});

describe('redactFacts: what stays the same', () => {
  test('the input is not mutated, at any level', () => {
    for (const level of LEVELS) {
      const facts = deepFreeze(sample());
      const before = JSON.stringify(facts);
      const redacted = redactFacts(facts, level);
      assert.equal(JSON.stringify(facts), before, level);
      assert.equal(redacted.length, facts.length);
    }
  });

  test('the result does not lead back into the input below full', () => {
    for (const level of ['none', 'names']) {
      const facts = sample();
      const redacted = redactFacts(facts, level);
      redacted.forEach((fact, index) => {
        assert.notEqual(fact, facts[index]);
        activitiesOf(fact).forEach(item => assert.ok(!activitiesOf(facts[index]).includes(item), 'an activity object is shared with the input'));
      });
    }
  });

  test('ids, times, phases and kinds of work survive every level: the town needs them', () => {
    const structure = (fact: Sheet) => ({
      id: fact.id,
      role: fact.role,
      parentId: fact.parentId,
      finished: fact.finished,
      phase: fact.phase,
      ended: fact.ended,
      apiRetry: fact.apiRetry,
      lastEventAt: fact.lastEventAt,
      turnStartedAt: fact.turnStartedAt,
      activity: fact.activity && [fact.activity.kind, fact.activity.at, fact.activity.failed],
      pending: fact.pending.map(item => [item.kind, item.at, item.failed]),
      recent: fact.recent.map(item => [item.kind, item.at, item.failed]),
    });
    for (const level of LEVELS) {
      assert.deepEqual(redactFacts(sample(), level).map(structure), sample().map(structure), level);
    }
  });

  test('every fact sheet keeps exactly its fields, and every activity too', () => {
    for (const level of LEVELS) {
      const redacted = redactFacts(sample(), level);
      redacted.forEach((fact, index) => {
        assert.deepEqual(Object.keys(fact).sort(), Object.keys(sample()[index]).sort(), level);
        for (const item of activitiesOf(fact)) assert.deepEqual(Object.keys(item).sort(), ['at', 'detail', 'detailType', 'failed', 'kind', 'tool'], level);
      });
    }
  });

  test('a detail and its type go together: no detail, no type', () => {
    for (const level of ['none', 'names']) {
      for (const fact of redactFacts(sample(), level)) {
        for (const item of activitiesOf(fact)) assert.equal(item.detail === null, item.detailType === null, `${level}: ${JSON.stringify(item)}`);
      }
    }
  });

  test('sheets with no activity at all are fine', () => {
    for (const level of LEVELS) {
      const [redacted] = redactFacts([idle()], level);
      assert.equal(redacted.activity, null);
      assert.deepEqual(redacted.pending, []);
      assert.deepEqual(redacted.recent, []);
      assert.equal(redacted.error, 'rate_limit');
    }
    for (const level of LEVELS) assert.deepEqual(redactFacts([], level), []);
  });
});
