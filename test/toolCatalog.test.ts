/**
 * server/toolCatalog.ts: what kind of work a tool call is, and the short detail that goes with it.
 * The detail type decides what the collector may send at the "names" level, so a file detail must
 * be a bare name, never a path.
 */

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';

import { classifyTool } from '../server/toolCatalog.ts';

/** Kinds listed in the header of the module. */
const KINDS = ['code', 'research', 'terminal', 'web', 'delegate', 'plan', 'ask', 'integration', 'report', 'other'];

/** relay/sanitize.ts cuts details at this length, without an ellipsis. */
const RELAY_DETAIL_LIMIT = 120;

function assertShape(result: ReturnType<typeof classifyTool>, what: string) {
  assert.deepEqual(Object.keys(result).sort(), ['detail', 'detailType', 'kind'], what);
  assert.ok(KINDS.includes(result.kind), `${what}: kind ${result.kind}`);
  if (result.detail === null) {
    assert.equal(result.detailType, null, `${what}: no detail, no type of detail`);
  } else {
    assert.equal(typeof result.detail, 'string', what);
    assert.ok(result.detail.length > 0, what);
    assert.ok(['file', 'text'].includes(result.detailType!),`${what}: detailType ${result.detailType}`);
  }
}

describe('classifyTool: the main tools', () => {
  const table: Array<[string, object, string, string, string?]> = [
    // tool, input, kind, detail type, detail (when there is only one thing it can be)
    ['Edit', { file_path: 'C:\\Users\\ivan\\projects\\shop\\src\\app.js', old_string: 'a', new_string: 'b' }, 'code', 'file', 'app.js'],
    ['MultiEdit', { file_path: '/home/ivan/projects/shop/src/app.js', edits: [] }, 'code', 'file', 'app.js'],
    ['Write', { file_path: '/home/ivan/projects/shop/README.md', content: 'TOP SECRET CONTENT' }, 'code', 'file', 'README.md'],
    ['NotebookEdit', { notebook_path: '/home/ivan/projects/lab/analysis.ipynb' }, 'code', 'file', 'analysis.ipynb'],
    ['Read', { file_path: 'C:\\Users\\ivan\\projects\\shop\\package.json' }, 'research', 'file', 'package.json'],
    ['LS', { path: '/home/ivan/projects/shop/src' }, 'research', 'file', 'src'],
    ['Grep', { pattern: 'TODO', path: '/home/ivan/projects/shop' }, 'research', 'text', 'TODO'],
    ['Glob', { pattern: '**/*.test.js', path: '/home/ivan/projects/shop' }, 'research', 'text', '**/*.test.js'],
    ['Bash', { command: 'npm test' }, 'terminal', 'text', 'npm test'],
    ['Bash', { command: 'npm test -- --grep login', description: 'Run the login tests' }, 'terminal', 'text'],
    ['PowerShell', { command: 'Get-ChildItem' }, 'terminal', 'text', 'Get-ChildItem'],
    ['WebSearch', { query: 'node test runner' }, 'web', 'text', 'node test runner'],
    ['WebFetch', { url: 'https://example.com/docs/page?x=1', prompt: 'summarise' }, 'web', 'text', 'example.com'],
    ['Agent', { description: 'Find the bug', subagent_type: 'Explore', prompt: 'long prompt' }, 'delegate', 'text'],
    ['Task', { description: 'Find the bug', prompt: 'long prompt' }, 'delegate', 'text', 'Find the bug'],
    ['TodoWrite', { todos: [{ status: 'completed', content: 'First' }, { status: 'in_progress', content: 'Second', activeForm: 'Doing the second' }] }, 'plan', 'text'],
    ['AskUserQuestion', { questions: [{ question: 'Which database?' }] }, 'ask', 'text', 'Which database?'],
    ['Skill', { skill: 'graphify' }, 'other', 'text', 'graphify'],
  ];

  for (const [tool, input, kind, detailType, detail] of table) {
    test(`${tool} ${JSON.stringify(Object.keys(input))} is ${kind} with a ${detailType} detail`, () => {
      const result = classifyTool(tool, input);
      assertShape(result, tool);
      assert.equal(result.kind, kind);
      assert.equal(result.detailType, detailType);
      if (detail !== undefined) assert.equal(result.detail, detail);
    });
  }

  test('tools without a detail still have their kind', () => {
    const table: Array<[string, object, string]> = [
      ['ExitPlanMode', { plan: 'the plan' }, 'ask'],
      ['EnterPlanMode', {}, 'plan'],
      ['SubagentHandback', { message: 'the report' }, 'report'],
      ['KillShell', { shell_id: 'abc' }, 'terminal'],
      ['Edit', {}, 'code'],
      ['Read', {}, 'research'],
      ['Bash', {}, 'terminal'],
      ['WebSearch', {}, 'web'],
      ['AskUserQuestion', {}, 'ask'],
    ];
    for (const [tool, input, kind] of table) {
      assert.deepEqual(classifyTool(tool, input), { kind, detail: null, detailType: null }, tool);
    }
  });

  test('an unknown tool is "other" and says nothing more', () => {
    for (const tool of ['FrobnicateWidget', 'edit', 'EDIT', 'Edit ', ' Edit', 'Bash2', 'ReadFile', 'mcp_github', 'mcp', 'Mcp__x__y', '']) {
      assert.deepEqual(classifyTool(tool, { file_path: '/a/b.js', command: 'rm -rf /', url: 'https://example.com' }), { kind: 'other', detail: null, detailType: null }, JSON.stringify(tool));
    }
  });

  test('an MCP tool is "integration"', () => {
    for (const tool of ['mcp__x__y', 'mcp__github__create_issue', 'mcp__postgres__query', 'mcp__my-company-crm__find_customer', 'mcp__x']) {
      assert.deepEqual(classifyTool(tool, { title: 'Bug', query: 'select 1', url: 'https://example.com' }), { kind: 'integration', detail: null, detailType: null }, tool);
    }
  });

  test('a browser MCP tool is "web"', () => {
    const tools = ['mcp__playwright__browser_click', 'mcp__playwright__browser_navigate', 'mcp__puppeteer__puppeteer_screenshot', 'mcp__claude-in-chrome__navigate', 'mcp__Claude_Browser__computer', 'mcp__chrome-devtools__click'];
    for (const tool of tools) {
      const result = classifyTool(tool, { element: 'OK button', ref: 'e12' });
      assertShape(result, tool);
      assert.equal(result.kind, 'web', tool);
    }
    const navigated = classifyTool('mcp__playwright__browser_navigate', { url: 'https://example.com/account/orders?id=7' });
    assert.deepEqual(navigated, { kind: 'web', detail: 'example.com', detailType: 'text' });
  });
});

describe('classifyTool: file details are names, never paths', () => {
  const paths = [
    ['C:\\Users\\ivan\\projects\\shop\\src\\app.js', 'app.js'],
    ['/home/ivan/projects/shop/src/app.js', 'app.js'],
    ['C:/Users/ivan\\projects/shop\\src/app.js', 'app.js'],
    ['C:\\Users\\ivan/projects\\shop/src\\app.js', 'app.js'],
    ['\\\\fileserver\\share\\ivan\\notes.txt', 'notes.txt'],
    ['//fileserver/share/ivan/notes.txt', 'notes.txt'],
    ['\\\\?\\C:\\Users\\ivan\\projects\\shop\\app.js', 'app.js'],
    ['src\\app.js', 'app.js'],
    ['./src/app.js', 'app.js'],
    ['../shop/app.js', 'app.js'],
    ['~/projects/shop/app.js', 'app.js'],
    ['app.js', 'app.js'],
    ['/home/ivan//projects///shop//app.js', 'app.js'],
    ['C:\\Users\\ivan\\\\projects\\\\shop\\\\app.js', 'app.js'],
    ['/home/ivan/projects/shop/', 'shop'],
    ['C:\\Users\\ivan\\projects\\shop\\', 'shop'],
    ['C:\\Пользователи\\Иван Петров\\Мои проекты\\магазин\\приложение.js', 'приложение.js'],
    ['/home/ivan/My Projects/shop/read me.md', 'read me.md'],
    ['/home/ivan/projects/shop/.env', '.env'],
    ['/home/ivan/projects/shop/archive.tar.gz', 'archive.tar.gz'],
    ['file:///C:/Users/ivan/projects/shop/app.js', 'app.js'],
  ];
  const fileTools = [['Edit', 'file_path'], ['MultiEdit', 'file_path'], ['Write', 'file_path'], ['Read', 'file_path'], ['NotebookEdit', 'notebook_path'], ['LS', 'path']];

  test('only the base name is reported, for both slash styles and their mixtures', () => {
    for (const [tool, field] of fileTools) {
      for (const [given, name] of paths) {
        const result = classifyTool(tool, { [field]: given });
        assert.equal(result.detail, name, `${tool} ${given}`);
        assert.equal(result.detailType, 'file', `${tool} ${given}`);
        assert.doesNotMatch(result.detail, /[\\/]/, `${tool} ${given}`);
      }
    }
  });

  test('nothing of the folders above the file gets into the detail', () => {
    for (const [tool, field] of fileTools) {
      for (const [given] of paths) {
        const { detail } = classifyTool(tool, { [field]: given });
        for (const folder of ['ivan', 'Иван', 'Users', 'home', 'projects', 'проекты', 'fileserver', 'share']) {
          assert.ok(!detail!.includes(folder), `${tool} ${given} gave ${detail}`);
        }
      }
    }
  });

  test('a path that names nothing gives no detail', () => {
    for (const [tool, field] of fileTools) {
      for (const given of ['', '/', '\\', '///', '\\\\\\', '/\\/\\', ' ', '/ /', '\n']) {
        assert.deepEqual(classifyTool(tool, { [field]: given }), { kind: classifyTool(tool, {}).kind, detail: null, detailType: null }, `${tool} ${JSON.stringify(given)}`);
      }
    }
  });

  test('other fields of a file tool never show up in the detail', () => {
    const edit = classifyTool('Edit', { file_path: '/p/app.js', old_string: 'OLD SECRET', new_string: 'NEW SECRET' });
    const write = classifyTool('Write', { file_path: '/p/app.js', content: 'CONTENT SECRET' });
    const grep = classifyTool('Grep', { pattern: 'needle', path: '/home/ivan/PRIVATE-DIR', glob: 'PRIVATE-GLOB' });
    assert.equal(edit.detail, 'app.js');
    assert.equal(write.detail, 'app.js');
    assert.equal(grep.detail, 'needle');
  });
});

describe('classifyTool: web addresses', () => {
  test('only the host of a fetched address is reported: no credentials, path or query', () => {
    const result = classifyTool('WebFetch', { url: 'https://user:PASSWORD@example.com:8443/private/path?token=SECRET#fragment' });
    assert.equal(result.kind, 'web');
    assert.equal(result.detailType, 'text');
    assert.ok(result.detail!.includes('example.com'), result.detail!);
    for (const part of ['user', 'PASSWORD', 'private', 'path', 'token', 'SECRET', 'fragment']) {
      assert.ok(!result.detail!.includes(part), `${part} in ${result.detail}`);
    }
  });

  test('a very long host name is clipped like any other detail', () => {
    for (const tool of ['WebFetch', 'mcp__playwright__browser_navigate']) {
      const result = classifyTool(tool, { url: `https://${'a'.repeat(5000)}.example/` });
      assertShape(result, tool);
      assert.ok(result.detail!.length <= RELAY_DETAIL_LIMIT, `${tool}: a detail of ${result.detail!.length} characters`);
    }
  });
});

describe('classifyTool: hostile input', () => {
  const tools = ['Edit', 'MultiEdit', 'Write', 'NotebookEdit', 'Read', 'Grep', 'Glob', 'LS', 'Bash', 'PowerShell', 'Monitor', 'BashOutput', 'WebSearch', 'WebFetch',
    'Agent', 'Task', 'Workflow', 'SendMessage', 'TodoWrite', 'EnterPlanMode', 'AskUserQuestion', 'ExitPlanMode', 'SubagentHandback', 'Skill', 'ToolSearch',
    'TaskCreate', 'mcp__ccd_turn__update_plan', 'mcp__ccd_session__start_session', 'mcp__playwright__browser_navigate', 'mcp__github__create_issue', 'SomethingNew'];

  test('input that is not an object gives the kind and no detail', () => {
    const inputs = [undefined, null, 'file_path', '', 0, 42, NaN, true, false, 10n, Symbol('input'), [], ['/a/b.js'], [['file_path', '/a/b.js']], () => ({ file_path: '/a/b.js' })];
    for (const tool of tools) {
      const expected = classifyTool(tool, {});
      assert.equal(expected.detail, null);
      for (const input of inputs) {
        assert.deepEqual(classifyTool(tool, input), expected, `${tool} with ${Object.prototype.toString.call(input)}`);
      }
    }
  });

  test('fields of the wrong type give no detail', () => {
    const junk: unknown[] = [null, 0, 42, true, {}, [], ['/a/b.js'], { toString: () => '/a/b.js' }, { length: 3 }];
    const fields = ['file_path', 'notebook_path', 'path', 'pattern', 'command', 'description', 'query', 'url', 'subagent_type', 'name', 'summary', 'skill', 'title', 'todos', 'items', 'questions'];
    for (const tool of tools) {
      for (const value of junk) {
        const input = Object.fromEntries(fields.map(field => [field, value]));
        const result = classifyTool(tool, input);
        assertShape(result, tool);
        assert.equal(result.detail, null, `${tool} with every field set to ${JSON.stringify(value)}`);
      }
    }
  });

  test('odd lists of questions and plan steps give no detail and no error', () => {
    const lists = [[null], [undefined], [0], ['text'], [[]], [{}], [{ question: null }], [{ question: 42 }], [{ question: {} }], [{ status: 'in_progress' }], [{ status: 'in_progress', content: 42, activeForm: {} }], [null, { status: 'in_progress', content: null }]];
    for (const list of lists) {
      for (const [tool, field] of [['AskUserQuestion', 'questions'], ['TodoWrite', 'todos'], ['mcp__ccd_turn__update_plan', 'items']]) {
        const result = classifyTool(tool, { [field]: list });
        assertShape(result, tool);
        assert.equal(result.detail, null, `${tool} ${JSON.stringify(list)}`);
      }
    }
  });

  test('tool names that are members of Object.prototype are just unknown tools', () => {
    for (const tool of ['constructor', '__proto__', 'toString', 'valueOf', 'hasOwnProperty', 'isPrototypeOf', 'prototype']) {
      assert.deepEqual(classifyTool(tool, { file_path: '/a/b.js' }), { kind: 'other', detail: null, detailType: null }, tool);
    }
  });

  test('a tool name that is not a string does not break anything', () => {
    for (const tool of [undefined, null, 0, 42, true, {}, [], ['Edit']]) {
      const result = classifyTool(tool as never, { file_path: '/a/b.js' });
      assertShape(result, String(tool));
    }
  });

  test('huge strings are clipped', () => {
    const huge = 'x'.repeat(1000000);
    const words = 'several words '.repeat(100000);
    const cases: Array<[string, object]> = [
      ['Edit', { file_path: huge }], ['Edit', { file_path: `C:\\folder\\${huge}` }], ['Write', { file_path: `/folder/${huge}.js` }], ['Read', { file_path: words }],
      ['NotebookEdit', { notebook_path: huge }], ['LS', { path: `/folder/${huge}/` }],
      ['Bash', { command: huge }], ['Bash', { description: huge }], ['Bash', { command: words }], ['PowerShell', { command: huge }], ['Monitor', { command: huge }],
      ['Grep', { pattern: huge }], ['Glob', { pattern: huge }], ['WebSearch', { query: huge }], ['ToolSearch', { query: huge }],
      ['WebFetch', { url: huge }], ['WebFetch', { url: `https://example.com/${huge}` }], ['WebFetch', { url: `https://example.com/?q=${words}` }],
      ['Agent', { description: huge }], ['Task', { subagent_type: huge }], ['Workflow', { name: huge }], ['SendMessage', { summary: huge }],
      ['TodoWrite', { todos: [{ status: 'in_progress', content: huge }] }], ['TodoWrite', { todos: [{ status: 'in_progress', activeForm: huge }] }],
      ['AskUserQuestion', { questions: [{ question: huge }] }], ['Skill', { skill: huge }],
      ['mcp__ccd_session__start_session', { title: huge }], ['mcp__ccd_turn__update_plan', { items: [{ status: 'in_progress', content: huge }] }],
      ['mcp__playwright__browser_navigate', { url: huge }],
    ];
    for (const [tool, input] of cases) {
      const result = classifyTool(tool, input);
      assertShape(result, tool);
      assert.equal(typeof result.detail, 'string', `${tool} ${Object.keys(input)}`);
      assert.ok(result.detail!.length <= RELAY_DETAIL_LIMIT, `${tool} ${Object.keys(input)}: a detail of ${result.detail!.length} characters`);
    }
  });

  test('a huge tool name does not make a huge detail', () => {
    const result = classifyTool(`mcp__${'x'.repeat(1000000)}__tool`, { url: 'not an address' });
    assertShape(result, 'a huge MCP tool name');
    assert.ok(result.detail === null || result.detail.length <= RELAY_DETAIL_LIMIT);
  });

  test('a detail is one line: line breaks and tabs are folded', () => {
    const cases: Array<[string, object]> = [
      ['Bash', { command: 'npm test \\\n  --grep login\r\n\t&& echo done' }],
      ['Grep', { pattern: 'first\nsecond' }],
      ['WebSearch', { query: 'line one\r\nline two' }],
      ['AskUserQuestion', { questions: [{ question: 'Really?\n\nYes or no?' }] }],
      ['Edit', { file_path: '/folder/odd\nname.js' }],
      ['Agent', { description: 'Find\tthe\nbug' }],
    ];
    for (const [tool, input] of cases) {
      const { detail } = classifyTool(tool, input);
      assert.equal(typeof detail, 'string', tool);
      assert.doesNotMatch(detail!, /[\r\n\t]/, `${tool}: ${JSON.stringify(detail)}`);
      assert.equal(detail, detail!.trim(), tool);
    }
  });

  test('clipping does not cut a character in half', () => {
    for (let lead = 30; lead <= 81; lead++) {
      const text = 'x'.repeat(lead) + '😀'.repeat(60);
      const cases: Array<[string, object]> = [['Bash', { command: text }], ['Edit', { file_path: `/folder/${text}` }], ['Grep', { pattern: text }], ['WebSearch', { query: text }], ['AskUserQuestion', { questions: [{ question: text }] }]];
      for (const [tool, input] of cases) {
        const { detail } = classifyTool(tool, input);
        assert.ok(detail!.isWellFormed(), `${tool}, ${lead} characters before the emoji: ${JSON.stringify(detail!.slice(-4))}`);
      }
    }
  });

  test('every kind is one of the documented kinds, whatever the tool is called', () => {
    const names = [...tools, 'mcp__', 'mcp____', 'mcp__a__b__c', 'MCP__X__Y', 'TaskCreate', 'TaskUpdate', 'TaskList', 'TaskGet', 'TaskOutput', 'TaskStop', 'Tasks', 'mcp__ccd_turn__wrap_up', 'x'.repeat(100000)];
    for (const name of names) assertShape(classifyTool(name, { url: 'https://example.com', title: 'Title' }), name.slice(0, 40));
  });
});
