// The page as a browser is handed it. Its modules are TypeScript in the project, and a browser runs
// JavaScript only: on the way out their types are taken off (server/static.ts, server/typescript.ts).

import { describe, test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createStaticHandler, MIME } from '../server/static.ts';
import { withoutTypes } from '../server/typescript.ts';
import { ROOT } from '../testkit/modules.ts';

const PUBLIC = path.join(ROOT, 'public');
const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'agentograd-static-'));
after(() => fs.rmSync(sandbox, { recursive: true, force: true }));

/** What a request for `pathname` is answered with. */
function answered(serve: ReturnType<typeof createStaticHandler>, pathname: string) {
  return new Promise<{ status: number | null, type: string | null, body: string }>(resolve => {
    let status: number | null = null;
    let type: string | null = null;
    serve({
      writeHead(code, headers) {
        status = code;
        type = headers['Content-Type'];
      },
      end(body) {
        resolve({ status, type, body: Buffer.isBuffer(body) ? body.toString('utf8') : String(body) });
      },
    }, pathname);
  });
}

/** What a module names of others, as a browser reads it: in the statements that begin its lines, and by import() where it is needed. */
const namedBy = (script: string) => [...script.matchAll(/^(?:import|export)\s(?:[^;'"]*?\sfrom\s+)?(['"])([^'"\n]+)\1\s*;|\bimport\(\s*(['"])([^'"\n]+)\3\s*\)/gm)].map(found => found[2] || found[4]);

describe('a module of the page on its way to a browser', () => {
  const serve = createStaticHandler(PUBLIC);

  test('it is handed over as JavaScript: its types are gone, and every line of its code is where it was', async () => {
    const source = fs.readFileSync(path.join(PUBLIC, 'js', 'render.ts'), 'utf8');
    const { status, type, body } = await answered(serve, '/js/render.ts');
    assert.deepEqual([status, type], [200, 'text/javascript; charset=utf-8'], 'by the name of its file, as what a browser takes for a module');
    assert.notEqual(body, source, 'the module has types (otherwise this test proves nothing)');
    assert.equal(body, withoutTypes(source));
    assert.equal(withoutTypes(body), body, 'nothing of a type is left to take off');
    assert.equal(body.length, source.length, 'where a type stood there is whitespace: nothing has moved');
    assert.equal(body.split('\n').length, source.split('\n').length);
    assert.equal(MIME['.ts'], MIME['.js']);
  });

  test('everything the page loads is handed over, module by module, and nothing it loads is outside its folder', async () => {
    for (const page of ['index.html', 'tg.html']) {
      const html = fs.readFileSync(path.join(PUBLIC, page), 'utf8');
      const entries = [...html.matchAll(/<script type="module" src="([^"]+)"/g)].map(found => `/${found[1]}`);
      assert.deepEqual(entries, ['/js/main.ts'], page);
      const seen = new Set<string>();
      const queue = [...entries];
      while (queue.length) {
        const pathname = queue.shift()!;
        if (seen.has(pathname)) continue;
        seen.add(pathname);
        const { status, type, body } = await answered(serve, pathname);
        assert.deepEqual([status, type], [200, 'text/javascript; charset=utf-8'], `${pathname}, loaded by ${page}`);
        for (const named of namedBy(body)) {
          // (as a browser resolves it: from the address of the module that names it)
          assert.ok(named.startsWith('.'), `${pathname} names ${named}: a browser has nowhere to take that from`);
          const next = new URL(named, `http://town${pathname}`).pathname;
          assert.ok(next.startsWith('/js/') && next.endsWith('.ts'), `${pathname} names ${named}`);
          queue.push(next);
        }
      }
      assert.ok(seen.size > 30, `${page} loads only ${seen.size} modules: the search is looking for the wrong thing`);
    }
  });

  test('what describes types travels with no page: a browser that asks for it is told there is none', async () => {
    for (const pathname of ['/types/facts.ts', '/../types/facts.ts', '/js/../../types/facts.ts']) {
      const { status } = await answered(serve, pathname);
      assert.ok(status === 404 || status === 403, `${pathname}: ${status}`);
    }
  });
});

describe('a folder of modules of the test\'s own', () => {
  const root = path.join(sandbox, 'page');
  fs.mkdirSync(root);
  const serve = createStaticHandler(root);
  const put = (name: string, text: string) => fs.writeFileSync(path.join(root, name), text);

  test('a module that is changed is handed over as it is now', async () => {
    put('a.ts', 'export const a: number = 1;\n');
    assert.equal((await answered(serve, '/a.ts')).body, 'export const a         = 1;\n');
    assert.equal((await answered(serve, '/a.ts')).body, 'export const a         = 1;\n', 'asked for again, it is the same');
    put('a.ts', 'export const a: string = "two";\n');
    assert.equal((await answered(serve, '/a.ts')).body, 'export const a         = "two";\n');
  });

  test('a module that cannot be made into JavaScript by taking its types off is answered with what is wrong with it', async () => {
    put('broken.ts', 'enum Colour { Red }\nexport const c = Colour.Red;\n');
    const { status, body } = await answered(serve, '/broken.ts');
    assert.equal(status, 500);
    assert.match(body, /^broken\.ts: .*enum/i);
    put('unfinished.ts', 'export const a: = ;\n');
    assert.equal((await answered(serve, '/unfinished.ts')).status, 500);
  });

  test('a file that is no TypeScript is handed over as it is', async () => {
    put('plain.js', 'export const a = 1; // : number\n');
    put('style.css', 'body { color: red }\n');
    assert.deepEqual(await answered(serve, '/plain.js'), { status: 200, type: 'text/javascript; charset=utf-8', body: 'export const a = 1; // : number\n' });
    assert.deepEqual(await answered(serve, '/style.css'), { status: 200, type: 'text/css; charset=utf-8', body: 'body { color: red }\n' });
  });
});

test('taking the types off says nothing on the way: Node\'s note that its stripper is experimental is not passed on, every other warning is', () => {
  const script = [
    "import { withoutTypes } from './server/typescript.ts';",
    "console.log(withoutTypes('const a: number = 1;'));",
    "process.emitWarning('a warning of something else');",
    "console.log(withoutTypes('let b: string;'));",
  ].join('\n');
  const run = spawnSync(process.execPath, ['--input-type=module', '-e', script], { cwd: ROOT, encoding: 'utf8', timeout: 60000, windowsHide: true });
  assert.equal(run.status, 0, run.stderr);
  assert.equal(run.stdout, 'const a         = 1;\nlet b        ;\n');
  assert.match(run.stderr, /Warning: a warning of something else/);
  assert.doesNotMatch(run.stderr, /stripTypeScriptTypes|ExperimentalWarning/);
});
