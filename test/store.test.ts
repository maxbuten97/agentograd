/**
 * relay/store.ts: what the relay remembers between restarts.
 * Every test works in its own temporary directory, removed afterwards.
 */

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { Store } from '../relay/store.ts';
import { createCodes } from '../relay/codes.ts';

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
/** A person as the store keeps them. */
type User = ReturnType<Store['ensure']>;
/** What a person is registered with, besides the generation of their codes: that is drawn at random (see «Store: the generation of a person's codes»). */
const NEW_USER = { notify: true, started: false };
/** A person as the store keeps them, the generation of their codes left out. */
const besidesGeneration = ({ generation, ...rest }: User) => rest;
/** A person as they are kept at this moment: what the store hands out is the entry itself, and changes with it. */
const asNow = (user: User): User => ({ ...user });

describe('Store: people', () => {
  test('ensure registers a person on first contact', t => {
    const store = scratch(t).open();
    assert.equal(store.get('42'), null);
    const user = store.ensure('42', 1000);
    assert.deepEqual(besidesGeneration(user), { ...NEW_USER, createdAt: 1000 });
    assert.deepEqual(store.get('42'), asNow(user));
  });

  test('ensure leaves a known person as they are', t => {
    const store = scratch(t).open();
    store.ensure('42', 1000);
    store.update('42', { notify: false, started: true });
    const { generation } = store.nextGeneration('42')!;
    assert.deepEqual(store.ensure('42', 999999), { generation, notify: false, started: true, createdAt: 1000 });
  });

  test('update changes a known person and returns them', t => {
    const store = scratch(t).open();
    const { generation } = store.ensure('42', 1000);
    assert.deepEqual(store.update('42', { notify: false }), { generation, notify: false, started: false, createdAt: 1000 });
    assert.deepEqual(store.update('42', { started: true }), { generation, notify: false, started: true, createdAt: 1000 });
    assert.deepEqual(store.get('42'), { generation, notify: false, started: true, createdAt: 1000 });
  });

  test('update sets what a person has set and nothing else: the generation of their codes is not set from outside', t => {
    const store = scratch(t).open();
    const { generation } = store.ensure('42', 1000);
    // (handed over together with a setting, by a caller the compiler did not stop)
    store.update('42', { notify: false, ...{ generation: 1, createdAt: 5 } });
    assert.deepEqual(store.get('42'), { generation, notify: false, started: false, createdAt: 1000 });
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
    const other = asNow(store.ensure('43', 2000));
    store.remove('42');
    store.remove('nobody');
    assert.equal(store.get('42'), null);
    assert.deepEqual(store.get('43'), other);
    assert.deepEqual(besidesGeneration(store.ensure('42', 3000)), { ...NEW_USER, createdAt: 3000 }, 'back as a new person');
  });

  test('people are kept apart by their exact id', t => {
    const store = scratch(t).open();
    const person = asNow(store.ensure('42', 1000));
    for (const other of ['042', '42 ', '4', '420', '42.0']) assert.equal(store.get(other), null, JSON.stringify(other));
    store.ensure('420', 2000);
    store.update('420', { notify: false, started: true });
    store.nextGeneration('420');
    assert.deepEqual(store.get('42'), person, 'what is done to one is not done to the other');
  });
});

describe('Store: since when the bot does not get through to a person', () => {
  test('the moment is remembered once the bot says so, the earliest of those it names, and is gone when the person has heard', t => {
    const store = scratch(t).open();
    const person = asNow(store.ensure('42', 1000));
    assert.equal(store.get('42')!.silentSince, undefined, 'none for a person the bot gets through to');

    assert.deepEqual(store.silent('42', 5000), { ...person, silentSince: 5000 });
    store.silent('42', 7000);
    assert.equal(store.get('42')!.silentSince, 5000, 'a later failure is of the same break');
    store.silent('42', 4000);
    assert.equal(store.get('42')!.silentSince, 4000, 'what was said earlier did not reach them either');

    store.heard('42');
    assert.deepEqual(store.get('42'), person, 'nothing is left of the break');
    store.heard('42');
    store.heard('nobody');
    assert.equal(store.silent('nobody', 5000), null, 'nobody is registered by it');
    assert.equal(store.get('nobody'), null);
  });

  test('it is kept over a restart, only for whom it stands, and goes with the person who leaves', t => {
    const { dir, open } = scratch(t);
    const store = open();
    const cutOff = asNow(store.ensure('42', 1000));
    const reached = asNow(store.ensure('43', 2000));
    store.silent('42', 5000);
    store.flush();
    assert.deepEqual(readUsers(dir), { 42: { ...cutOff, silentSince: 5000 }, 43: reached }, 'the file names the moment where there is one, and has no word of it elsewhere');

    const again = open();
    assert.equal(again.get('42')!.silentSince, 5000);
    assert.deepEqual(again.get('43'), reached);
    again.heard('42');
    again.flush();
    assert.deepEqual(readUsers(dir), { 42: cutOff, 43: reached });

    again.silent('42', 9000);
    again.remove('42');
    again.flush();
    assert.deepEqual(readUsers(dir), { 43: reached });
  });

  test('it is not for a person to set, and what the file has for it must be a moment', t => {
    const { dir, open } = scratch(t);
    const store = open();
    const person = asNow(store.ensure('42', 1000));
    // (handed over together with a setting, by a caller the compiler did not stop)
    store.update('42', { notify: true, ...{ silentSince: 5 } });
    assert.deepEqual(store.get('42'), person);

    for (const silentSince of ['5000', null, true, [], {}]) {
      fs.writeFileSync(usersFile(dir), JSON.stringify({ 42: { ...person, silentSince } }));
      assert.throws(() => new Store(dir), /запись "42" не похожа на пользователя/, JSON.stringify(silentSince));
    }
  });
});

describe('Store: the generation of a person\'s codes', () => {
  const codes = createCodes(Buffer.alloc(32, 7));

  test('a person begins at a generation drawn at random: none below a million, no two the same, each one a code can carry', t => {
    const store = scratch(t).open();
    const drawn = Array.from({ length: 200 }, (_, index) => store.ensure(String(index + 1), 1000).generation);
    for (const generation of drawn) {
      assert.ok(Number.isSafeInteger(generation) && generation >= 1e6 && generation < 2 ** 48, String(generation));
      assert.deepEqual(codes.read(codes.issue('42', generation)), { userId: '42', generation });
    }
    assert.equal(new Set(drawn).size, drawn.length);
  });

  test('the least generation a person can begin at is above every one of the days they began at 1; the greatest is one a code can carry, and moves on', t => {
    const store = scratch(t).open();
    // (the drawing is the system's own: what is looked at here is what it is asked to draw from —
    // the draw comes to one end of that, then to the other)
    let end: 'least'|'greatest' = 'least';
    const draw = t.mock.method(crypto, 'randomInt', (min: number, max: number) => (end === 'least' ? min : max - 1));
    const least = store.ensure('42', 1000).generation;
    assert.ok(least > 999999, `${least}: codes used to be taken with generations of up to six digits`);

    end = 'greatest';
    const greatest = store.ensure('43', 1000).generation;
    assert.ok(greatest > least);
    assert.deepEqual(codes.read(codes.issue('43', greatest)), { userId: '43', generation: greatest });
    // (a replacement moves on from where the person stands: it does not draw anew)
    const next = store.nextGeneration('43')!.generation;
    assert.ok(next > greatest, `${next} after ${greatest}`);
    assert.deepEqual(codes.read(codes.issue('43', next)), { userId: '43', generation: next });
    assert.equal(draw.mock.callCount(), 2, 'one draw for each person registered');
  });

  test('nextGeneration moves a person on to a generation they have not had: each is greater than the last', t => {
    const store = scratch(t).open();
    const had = [store.ensure('42', 1000).generation];
    for (let round = 0; round < 5; round++) {
      const { generation } = store.nextGeneration('42')!;
      assert.ok(generation > had.at(-1)!, `${generation} after ${had.at(-1)}`);
      assert.deepEqual(codes.read(codes.issue('42', generation)), { userId: '42', generation });
      had.push(generation);
    }
    assert.equal(store.get('42')!.generation, had.at(-1));
  });

  test('nextGeneration of somebody unknown returns null and registers nobody', t => {
    const store = scratch(t).open();
    assert.equal(store.nextGeneration('43'), null);
    assert.equal(store.get('43'), null);
  });

  test('nextGeneration at the last number there is (an entry written by hand) is refused, and the file stays one that can be read', t => {
    const { dir, open } = scratch(t);
    const last = { generation: Number.MAX_SAFE_INTEGER, notify: true, started: true, createdAt: 1000 };
    const almost = { ...last, generation: Number.MAX_SAFE_INTEGER - 1 };
    fs.writeFileSync(usersFile(dir), JSON.stringify({ 42: last, 43: almost }));
    const store = open();
    assert.throws(() => store.nextGeneration('42'), /"42".*заменить код нельзя/);
    assert.deepEqual(store.get('42'), last, 'as they were');
    assert.equal(store.nextGeneration('43')!.generation, Number.MAX_SAFE_INTEGER, 'the number before it does move on');
    store.flush();
    assert.deepEqual(new Store(dir).get('42'), last);
    assert.deepEqual(codes.read(codes.issue('43', new Store(dir).get('43')!.generation)), { userId: '43', generation: Number.MAX_SAFE_INTEGER });
  });

  test('a person who was removed and comes back is given no generation of an earlier stay, though nothing of them was kept', t => {
    const { dir, open } = scratch(t);
    const store = open();
    const had = new Set<number>();
    for (let stay = 0; stay < 50; stay++) {
      // (the code they are handed at once, and the one they replace it with)
      const handed = store.ensure('42', stay).generation;
      const replaced = store.nextGeneration('42')!.generation;
      for (const generation of [handed, replaced]) {
        assert.ok(!had.has(generation), `stay ${stay}: generation ${generation} was theirs before`);
        had.add(generation);
      }
      store.remove('42');
      store.flush();
      assert.deepEqual(readUsers(dir), {}, 'nothing of them is kept');
    }
  });

  test('a person registered when generations began at 1 keeps theirs; whoever comes back does not meet a generation of those days', t => {
    const { dir, open } = scratch(t);
    const old = { 42: { generation: 1, notify: true, started: true, createdAt: 1000 }, 43: { generation: 999999, notify: false, started: true, createdAt: 2000 } };
    fs.writeFileSync(usersFile(dir), JSON.stringify(old));
    const store = open();
    assert.deepEqual([store.get('42'), store.get('43')], [old[42], old[43]], 'the file of an earlier version is read as it is: their codes go on counting');
    assert.ok(store.nextGeneration('42')!.generation > 1);

    // (no code was ever taken with a generation of more than six digits)
    for (let stay = 0; stay < 50; stay++) {
      for (const id of ['42', '43']) {
        store.remove(id);
        assert.ok(store.ensure(id, stay).generation >= 1e6);
      }
    }
  });
});

describe('Store: persistence', () => {
  test('flush writes users.json in the documented layout', t => {
    const { dir, open } = scratch(t);
    const store = open();
    const one = store.ensure('279058397', 1000).generation;
    store.ensure('4503599627370495', 2000);
    store.update('4503599627370495', { notify: false, started: true });
    const other = store.nextGeneration('4503599627370495')!.generation;
    store.flush();
    assert.deepEqual(readUsers(dir), {
      279058397: { generation: one, notify: true, started: false, createdAt: 1000 },
      4503599627370495: { generation: other, notify: false, started: true, createdAt: 2000 },
    });
  });

  test('ensure, update, nextGeneration and remove are all there after a reload', t => {
    const { dir, open } = scratch(t);
    const first = open();
    const one = asNow(first.ensure('1', 1000));
    first.ensure('2', 2000);
    first.ensure('3', 3000);
    const beyond = asNow(first.ensure('9007199254740993', 4000));
    first.update('2', { notify: false, started: true });
    const two = asNow(first.nextGeneration('2')!);
    first.remove('3');
    first.flush();

    const second = new Store(dir);
    assert.deepEqual(second.get('1'), one);
    assert.deepEqual(besidesGeneration(two), { notify: false, started: true, createdAt: 2000 });
    assert.deepEqual(second.get('2'), two, 'with the generation their codes are of now');
    assert.equal(second.get('3'), null);
    assert.deepEqual(second.get('9007199254740993'), beyond, 'an id beyond 2^53 is still the same text');
    assert.equal(second.get('9007199254740992'), null);
  });

  test('a reloaded store goes on saving', t => {
    const { dir, open } = scratch(t);
    const first = open();
    const { generation } = first.ensure('1', 1000);
    first.flush();
    const second = open();
    const moved = second.nextGeneration('1')!.generation;
    assert.ok(moved > generation);
    const newcomer = asNow(second.ensure('2', 2000));
    second.flush();
    const third = new Store(dir);
    assert.deepEqual(third.get('1'), { generation: moved, notify: true, started: false, createdAt: 1000 });
    assert.deepEqual(third.get('2'), newcomer);
  });

  test('a change reaches the disk by itself, without flush', async t => {
    const { dir, open } = scratch(t);
    const store = open();
    const user = asNow(store.ensure('42', 1000));
    const deadline = Date.now() + 5000;
    while (!fs.existsSync(usersFile(dir)) && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 25));
    assert.ok(fs.existsSync(usersFile(dir)), 'users.json appeared within five seconds');
    assert.deepEqual(readUsers(dir), { 42: user });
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
    const user = asNow(store.ensure('42', 1000));
    store.flush();
    assert.deepEqual(readUsers(nested), { 42: user });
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

  test('an entry that is no person is refused, whatever of it is amiss; the generations of earlier versions and of this one are all read', t => {
    const person = { generation: 1, notify: true, started: false, createdAt: 1000 };
    const amiss = [
      { ...person, generation: 0 }, { ...person, generation: -1 }, { ...person, generation: 1.5 }, { ...person, generation: '1' }, { ...person, generation: null },
      { ...person, generation: 2 ** 53 }, { ...person, generation: 1e21 }, { notify: true, started: false, createdAt: 1000 },
      { ...person, notify: 'yes' }, { ...person, started: 0 }, { ...person, createdAt: '1000' }, { ...person, createdAt: null }, null, 7, 'person', [],
    ];
    for (const entry of amiss) {
      const { dir } = scratch(t);
      fs.writeFileSync(usersFile(dir), JSON.stringify({ 41: person, 42: entry }));
      assert.throws(() => new Store(dir), /запись "42" не похожа на пользователя/, JSON.stringify(entry));
    }
    for (const id of ['', 'anna', '-42', '4 2', '42.0']) {
      const { dir } = scratch(t);
      fs.writeFileSync(usersFile(dir), JSON.stringify({ [id]: person }));
      assert.throws(() => new Store(dir), /не похожа на пользователя/, JSON.stringify(id));
    }
    for (const generation of [1, 2, 999999, 1e6, 2 ** 48 - 1, Number.MAX_SAFE_INTEGER]) {
      const { dir } = scratch(t);
      fs.writeFileSync(usersFile(dir), JSON.stringify({ 42: { ...person, generation } }));
      assert.deepEqual(new Store(dir).get('42'), { ...person, generation });
    }
  });

  test('a temporary file left by an interrupted save does not get in the way', t => {
    const { dir, open } = scratch(t);
    const first = open();
    const user = asNow(first.ensure('42', 1000));
    first.flush();
    fs.writeFileSync(`${usersFile(dir)}.tmp`, '{"42": {"generat');
    const second = open();
    assert.deepEqual(second.get('42'), user);
    second.update('42', { notify: false });
    second.flush();
    assert.deepEqual(readUsers(dir), { 42: { ...user, notify: false } });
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
