/**
 * relay/store.ts: what the relay remembers between restarts.
 * Every test works in its own temporary directory, removed afterwards.
 */

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { Store } from '../relay/store.ts';

/**
 * A fresh directory for one test. Stores opened through `open` are flushed before the directory
 * is removed, so that no pending save can fire into a directory that is gone.
 */
function scratch(t: test.TestContext) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentograd-store-'));
  const stores: Store[] = [];
  t.after(() => {
    for (const store of stores) {
      try {
        store.flush();
      } catch (err) {
        // the directory may have been damaged on purpose
      }
    }
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  return {
    dir,
    open(at = dir) {
      const store = new Store(at);
      stores.push(store);
      return store;
    },
  };
}

const usersFile = (dir: string) => path.join(dir, 'users.json');
const readUsers = (dir: string) => JSON.parse(fs.readFileSync(usersFile(dir), 'utf8'));
const NEW_USER = { generation: 1, notify: true, started: false };

describe('Store: people', () => {
  test('ensure registers a person on first contact', t => {
    const store = scratch(t).open();
    assert.equal(store.get('42'), null);
    const user = store.ensure('42', 1000);
    assert.deepEqual(user, { ...NEW_USER, createdAt: 1000 });
    assert.deepEqual(store.get('42'), { ...NEW_USER, createdAt: 1000 });
  });

  test('ensure leaves a known person as they are', t => {
    const store = scratch(t).open();
    store.ensure('42', 1000);
    store.update('42', { generation: 3, notify: false, started: true });
    assert.deepEqual(store.ensure('42', 999999), { generation: 3, notify: false, started: true, createdAt: 1000 });
  });

  test('update changes a known person and returns them', t => {
    const store = scratch(t).open();
    store.ensure('42', 1000);
    assert.deepEqual(store.update('42', { notify: false }), { generation: 1, notify: false, started: false, createdAt: 1000 });
    assert.deepEqual(store.update('42', { generation: 2, started: true }), { generation: 2, notify: false, started: true, createdAt: 1000 });
    assert.deepEqual(store.get('42'), { generation: 2, notify: false, started: true, createdAt: 1000 });
  });

  test('update of somebody unknown returns null and registers nobody', t => {
    const { dir, open } = scratch(t);
    const store = open();
    assert.equal(store.update('43', { notify: false }), null);
    assert.equal(store.get('43'), null);
    store.flush();
    assert.deepEqual(readUsers(dir), {});
  });

  test('remove deletes a person; removing somebody unknown is harmless', t => {
    const store = scratch(t).open();
    store.ensure('42', 1000);
    store.ensure('43', 2000);
    store.remove('42');
    store.remove('nobody');
    assert.equal(store.get('42'), null);
    assert.deepEqual(store.get('43'), { ...NEW_USER, createdAt: 2000 });
    assert.deepEqual(store.ensure('42', 3000), { ...NEW_USER, createdAt: 3000 }, 'back as a new person');
  });

  test('people are kept apart by their exact id', t => {
    const store = scratch(t).open();
    store.ensure('42', 1000);
    store.update('42', { generation: 7 });
    for (const other of ['042', '42 ', '4', '420', '42.0']) assert.equal(store.get(other), null, JSON.stringify(other));
    store.ensure('420', 2000);
    assert.equal(store.get('420')!.generation, 1);
    assert.equal(store.get('42')!.generation, 7);
  });
});

describe('Store: persistence', () => {
  test('flush writes users.json in the documented layout', t => {
    const { dir, open } = scratch(t);
    const store = open();
    store.ensure('279058397', 1000);
    store.ensure('4503599627370495', 2000);
    store.update('4503599627370495', { generation: 4, notify: false, started: true });
    store.flush();
    assert.deepEqual(readUsers(dir), {
      279058397: { generation: 1, notify: true, started: false, createdAt: 1000 },
      4503599627370495: { generation: 4, notify: false, started: true, createdAt: 2000 },
    });
  });

  test('ensure, update and remove are all there after a reload', t => {
    const { dir, open } = scratch(t);
    const first = open();
    first.ensure('1', 1000);
    first.ensure('2', 2000);
    first.ensure('3', 3000);
    first.ensure('9007199254740993', 4000);
    first.update('2', { generation: 5, notify: false, started: true });
    first.remove('3');
    first.flush();

    const second = new Store(dir);
    assert.deepEqual(second.get('1'), { ...NEW_USER, createdAt: 1000 });
    assert.deepEqual(second.get('2'), { generation: 5, notify: false, started: true, createdAt: 2000 });
    assert.equal(second.get('3'), null);
    assert.deepEqual(second.get('9007199254740993'), { ...NEW_USER, createdAt: 4000 }, 'an id beyond 2^53 is still the same text');
    assert.equal(second.get('9007199254740992'), null);
  });

  test('a reloaded store goes on saving', t => {
    const { dir, open } = scratch(t);
    const first = open();
    first.ensure('1', 1000);
    first.flush();
    const second = open();
    second.update('1', { generation: 2 });
    second.ensure('2', 2000);
    second.flush();
    const third = new Store(dir);
    assert.deepEqual(third.get('1'), { generation: 2, notify: true, started: false, createdAt: 1000 });
    assert.deepEqual(third.get('2'), { ...NEW_USER, createdAt: 2000 });
  });

  test('a change reaches the disk by itself, without flush', async t => {
    const { dir, open } = scratch(t);
    const store = open();
    store.ensure('42', 1000);
    const deadline = Date.now() + 5000;
    while (!fs.existsSync(usersFile(dir)) && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 25));
    assert.ok(fs.existsSync(usersFile(dir)), 'users.json appeared within five seconds');
    assert.deepEqual(readUsers(dir), { 42: { ...NEW_USER, createdAt: 1000 } });
  });

  test('the file is replaced whole: nothing but users.json is left behind', t => {
    const { dir, open } = scratch(t);
    const store = open();
    for (let round = 0; round < 5; round++) {
      store.ensure(String(round), round);
      store.flush();
      assert.deepEqual(fs.readdirSync(dir), ['users.json']);
      assert.equal(Object.keys(readUsers(dir)).length, round + 1);
    }
  });

  test('the directory is created when it does not exist', t => {
    const { dir } = scratch(t);
    const nested = path.join(dir, 'data', 'relay');
    const store = new Store(nested);
    store.ensure('42', 1000);
    store.flush();
    assert.deepEqual(readUsers(nested), { 42: { ...NEW_USER, createdAt: 1000 } });
  });

  test('a fresh directory starts with nobody', t => {
    const { dir, open } = scratch(t);
    const store = open();
    assert.equal(store.get('42'), null);
    store.flush();
    assert.deepEqual(readUsers(dir), {});
    assert.equal(new Store(dir).get('42'), null);
  });
});

describe('Store: a damaged user list', () => {
  test('a corrupted users.json makes the constructor throw, and the file is left as it was', t => {
    const damaged = ['', ' ', '{', 'not json at all', '{"42": {"generation": 1, "notify": tr', '{"42": {"generation": 1}},', '\u0000\u0001\u0002', '<html>502 Bad Gateway</html>'];
    for (const content of damaged) {
      const { dir } = scratch(t);
      fs.writeFileSync(usersFile(dir), content);
      assert.throws(() => new Store(dir), `users.json = ${JSON.stringify(content)}`);
      assert.equal(fs.readFileSync(usersFile(dir), 'utf8'), content, 'the damaged file is kept for whoever has to repair it');
      assert.deepEqual(fs.readdirSync(dir), ['users.json']);
    }
  });

  test('a users.json that holds something other than a user list is refused as well', t => {
    for (const content of ['[]', '[{"generation":1,"notify":true,"started":true,"createdAt":1}]', '42', '"users"', 'true', 'null']) {
      const { dir } = scratch(t);
      fs.writeFileSync(usersFile(dir), content);
      assert.throws(() => new Store(dir), `users.json = ${content}`);
    }
  });

  test('a temporary file left by an interrupted save does not get in the way', t => {
    const { dir, open } = scratch(t);
    const first = open();
    first.ensure('42', 1000);
    first.flush();
    fs.writeFileSync(`${usersFile(dir)}.tmp`, '{"42": {"generat');
    const second = open();
    assert.deepEqual(second.get('42'), { ...NEW_USER, createdAt: 1000 });
    second.update('42', { generation: 2 });
    second.flush();
    assert.deepEqual(readUsers(dir), { 42: { generation: 2, notify: true, started: false, createdAt: 1000 } });
    assert.deepEqual(fs.readdirSync(dir), ['users.json']);
  });
});

describe('Store: the signing key', () => {
  test('secret is a key of at least 128 bits', t => {
    const key = scratch(t).open().secret();
    assert.ok(Buffer.isBuffer(key));
    assert.ok(key.length >= 16, `${key.length} bytes`);
    assert.ok(new Set(key).size > 4, 'not a filler');
  });

  test('secret is stable: the same on every call and for every store on the directory', t => {
    const { dir, open } = scratch(t);
    const first = open();
    const key = first.secret();
    assert.deepEqual(first.secret(), key);
    assert.deepEqual(open().secret(), key);
    first.ensure('42', 1000);
    first.flush();
    assert.deepEqual(new Store(dir).secret(), key, 'saving people does not touch the key');
  });

  test('every directory gets its own secret', t => {
    const keys = [scratch(t).open().secret(), scratch(t).open().secret(), scratch(t).open().secret()];
    assert.equal(new Set(keys.map(key => key.toString('hex'))).size, 3);
  });

  test('a secret.key that is empty or damaged is not used as the signing key', t => {
    const damaged = { 'empty': '', 'white space only': ' \r\n', 'not hexadecimal': 'this is not a key', 'cut short': 'abcd' };
    for (const [what, content] of Object.entries(damaged)) {
      const { dir, open } = scratch(t);
      fs.writeFileSync(path.join(dir, 'secret.key'), content);
      const store = open();
      let key;
      try {
        key = store.secret();
      } catch (err) {
        continue; // refusing to go on with a damaged key is a fine answer
      }
      assert.ok(key.length >= 16, `a secret.key that is ${what} gave a signing key of ${key.length} bytes: anybody can sign codes with it`);
    }
  });
});
