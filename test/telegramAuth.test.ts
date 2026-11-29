/**
 * relay/telegramAuth.ts: who opened the Mini App.
 *
 * The expected hashes are worked out here with node:crypto straight from Telegram's rule
 * (https://core.telegram.org/bots/webapps#validating-data-received-via-the-mini-app), and two of
 * them are fixed values obtained outside Node (Python's hmac module and OpenSSL agree on them),
 * so a mistake shared by readSignIn and writeSignIn would still be caught.
 */

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';

import { readSignIn, writeSignIn } from '../relay/telegramAuth.ts';

const TOKEN = '7000000001:AAEtestTokenForAgentogradTests_0123456';
const OTHER_TOKEN = '7000000002:AAEanotherTokenForAgentogradTests_654321';
const ISSUED_SEC = 1800000000;
const DAY_SEC = 24 * 3600;
/** The clock of most tests: one minute after the sign-in was issued, one day allowed. */
const FRESH = { maxAgeSec: DAY_SEC, now: (ISSUED_SEC + 60) * 1000 };

/** The fields of initData, by their names. */
type Fields = Record<string, string>;

const hmac = (key: NonSharedBuffer | string, text: string) => crypto.createHmac('sha256', key).update(text).digest();

const dataCheckString = (fields: Fields) => Object.keys(fields)
  .filter(name => name !== 'hash')
  .sort()
  .map(name => `${name}=${fields[name]}`)
  .join('\n');

/** Telegram's rule, written independently of the module under test. */
const telegramHash = (fields: Fields, botToken: string) => hmac(hmac('WebAppData', botToken), dataCheckString(fields)).toString('hex');

/** A query string as Telegram writes it: names and values percent-encoded, in the given order. */
const toQuery = (pairs: string[][]) => pairs.map(([name, value]) => `${encodeURIComponent(name)}=${encodeURIComponent(value)}`).join('&');

/** Genuine initData for `fields`. */
const sign = (fields: Fields, botToken = TOKEN) => toQuery([...Object.entries(fields), ['hash', telegramHash(fields, botToken)]]);

const userJson = (overrides = {}) => JSON.stringify({
  id: 279058397, first_name: 'Vera', last_name: 'Smith', username: 'vera_s', language_code: 'en', allows_write_to_pm: true, ...overrides,
});

const genuine = (overrides: Fields = {}): Fields => ({ auth_date: String(ISSUED_SEC), query_id: 'AAHdF6IQAAAAAN0XohDhrOrc', user: userJson(), ...overrides });

const VERA = { id: '279058397', firstName: 'Vera' };

describe('readSignIn: genuine data', () => {
  test('data signed by Telegram\'s rule is accepted and the user id comes back as a string', () => {
    const result = readSignIn(sign(genuine()), TOKEN, FRESH);
    assert.deepEqual(result, VERA);
    assert.equal(typeof result.id, 'string');
  });

  test('a hash obtained outside Node is accepted (known answer, plain fields)', () => {
    const fields = genuine();
    const hash = 'fa23d8ce227a93ff5af15d70710325783f0613b50b77d7eb562395a8bd25aa3b';
    assert.equal(telegramHash(fields, TOKEN), hash, 'the reference rule in this file disagrees with Python and OpenSSL');
    assert.deepEqual(readSignIn(toQuery([...Object.entries(fields), ['hash', hash]]), TOKEN, FRESH), VERA);
  });

  test('a known answer with Cyrillic, escaped slashes, a signature field and an id above 2^32', () => {
    const fields = {
      auth_date: '1800000000',
      chat_instance: '-3788475317572404878',
      chat_type: 'private',
      signature: 'zL-ucjNyREiHDE8aihFwpfR9aggP2xiAo3NSpfe-p7IbCisNlDKlo7Kb6G4D0Ao2mBrSgEk4maLSdv6MLIlADQ',
      // exactly as Telegram writes the JSON: slashes escaped
      user: '{"id":5000000001,"first_name":"Максим","last_name":"O\'Нил & Ко = 100% + \\"друзья\\"","username":"maks_dev","language_code":"ru","photo_url":"https:\\/\\/t.me\\/i\\/userpic\\/320\\/abc.svg"}',
    };
    const hash = '8231a839147ee63e2780ac0e1b01322f053d5c19f142fd227ecf70fcfd38a1f7';
    assert.equal(telegramHash(fields, TOKEN), hash, 'the reference rule in this file disagrees with Python and OpenSSL');
    assert.deepEqual(readSignIn(toQuery([...Object.entries(fields), ['hash', hash]]), TOKEN, FRESH), { id: '5000000001', firstName: 'Максим' });
  });

  test('a signature field, when present, is part of the signed string', () => {
    const fields = genuine({ signature: 'c2lnbmF0dXJlLW9mLXRoZS10aGlyZC1wYXJ0eS1jaGVjaw' });
    assert.deepEqual(readSignIn(sign(fields), TOKEN, FRESH), VERA);

    // a hash that was made without the signature field must not cover data that carries one
    const { signature, ...withoutSignature } = fields;
    const pairs = [...Object.entries(withoutSignature), ['signature', signature], ['hash', telegramHash(withoutSignature, TOKEN)]];
    assert.equal(readSignIn(toQuery(pairs), TOKEN, FRESH), null);
  });

  test('the order of the fields in the query string does not matter', () => {
    const fields = genuine({ signature: 'c2lnbmF0dXJl', chat_type: 'private' });
    const pairs = [...Object.entries(fields), ['hash', telegramHash(fields, TOKEN)]];
    const orders = [[...pairs].reverse(), ...pairs.map((_, index) => [...pairs.slice(index), ...pairs.slice(0, index)])];
    for (const order of orders) {
      assert.deepEqual(readSignIn(toQuery(order), TOKEN, FRESH), VERA, `order: ${order.map(([name]) => name).join(', ')}`);
    }
  });

  test('a user with Cyrillic and characters that need URL-encoding, in both encodings of the query string', () => {
    const names = ['Анна Мария', 'a+b c&d=e%f', 'Ёжик #1 ?', '"quoted" \\ back/slash', '🦊 Лис', 'tab\there'];
    for (const first_name of names) {
      const fields = genuine({ user: userJson({ first_name, last_name: 'Иванова-Smith & Co = 100% + ~!\'()*' }) });
      const pairs = [...Object.entries(fields), ['hash', telegramHash(fields, TOKEN)]];
      const percentEncoded = toQuery(pairs);
      const formEncoded = new URLSearchParams(pairs).toString();
      assert.notEqual(percentEncoded, formEncoded);
      for (const data of [percentEncoded, formEncoded]) {
        assert.deepEqual(readSignIn(data, TOKEN, FRESH), { id: '279058397', firstName: first_name }, data);
      }
    }
  });

  test('ids above 2^32 come back exact', () => {
    for (const id of [4294967296, 5000000000, 2 ** 52 - 1, 2 ** 52, Number.MAX_SAFE_INTEGER]) {
      const result = readSignIn(sign(genuine({ user: userJson({ id }) })), TOKEN, FRESH);
      assert.deepEqual(result, { id: String(id), firstName: 'Vera' });
    }
    const digits = '{"id":4503599627370495,"first_name":"Big"}';
    assert.deepEqual(readSignIn(sign(genuine({ user: digits })), TOKEN, FRESH), { id: '4503599627370495', firstName: 'Big' });
  });

  test('an id too large to be read exactly is refused, not rounded to a neighbour', () => {
    for (const digits of ['9007199254740993', '18446744073709551615', '1e30']) {
      const user = `{"id":${digits},"first_name":"Big"}`;
      assert.equal(readSignIn(sign(genuine({ user })), TOKEN, FRESH), null, user);
    }
  });

  test('firstName is the first_name string, or null when there is none', () => {
    assert.deepEqual(readSignIn(sign(genuine({ user: '{"id":7}' })), TOKEN, FRESH), { id: '7', firstName: null });
    assert.deepEqual(readSignIn(sign(genuine({ user: '{"id":7,"first_name":42}' })), TOKEN, FRESH), { id: '7', firstName: null });
    assert.deepEqual(readSignIn(sign(genuine({ user: '{"id":7,"first_name":{"a":1}}' })), TOKEN, FRESH), { id: '7', firstName: null });
  });
});

describe('readSignIn: data that is not genuine', () => {
  const fields = genuine();
  const hash = telegramHash(fields, TOKEN);
  const withHash = (changed: Fields, givenHash = hash) => toQuery([...Object.entries(changed), ['hash', givenHash]]);

  test('the untouched data is accepted (so the refusals below mean something)', () => {
    assert.deepEqual(readSignIn(withHash(fields), TOKEN, FRESH), VERA);
  });

  test('any changed field', () => {
    const changes: Array<(value: string) => string> = [
      value => `${value}x`,
      value => `x${value}`,
      value => value.slice(0, -1),
      value => value.slice(1),
      value => (value.toUpperCase() === value ? value.toLowerCase() : value.toUpperCase()),
      value => `${value} `,
      () => '',
    ];
    for (const name of Object.keys(fields)) {
      for (const change of changes) {
        const changed = change(fields[name]);
        if (changed === fields[name]) continue;
        assert.equal(readSignIn(withHash({ ...fields, [name]: changed }), TOKEN, FRESH), null, `${name} = ${JSON.stringify(changed)}`);
      }
    }
  });

  test('another user id under the original hash', () => {
    for (const id of [279058398, 279058396, 1, 2790583970]) {
      assert.equal(readSignIn(withHash({ ...fields, user: userJson({ id }) }), TOKEN, FRESH), null, `id ${id}`);
    }
  });

  test('a later auth_date under the original hash', () => {
    assert.equal(readSignIn(withHash({ ...fields, auth_date: String(ISSUED_SEC + 1) }), TOKEN, FRESH), null);
  });

  test('a renamed or removed field', () => {
    const { query_id, ...removed } = fields;
    assert.equal(readSignIn(withHash(removed), TOKEN, FRESH), null);
    assert.equal(readSignIn(withHash({ ...removed, query_ID: query_id }), TOKEN, FRESH), null);
    assert.equal(readSignIn(withHash({ ...removed, queryid: query_id }), TOKEN, FRESH), null);
  });

  test('an extra field that was not signed', () => {
    const genuineData = withHash(fields);
    for (const extra of ['extra=1', 'is_admin=true', 'start_param=x', 'signature=abc', 'a=', '=a', 'user_id=1']) {
      assert.equal(readSignIn(`${genuineData}&${extra}`, TOKEN, FRESH), null, `...&${extra}`);
      assert.equal(readSignIn(`${extra}&${genuineData}`, TOKEN, FRESH), null, `${extra}&...`);
    }
  });

  test('a second copy of a field', () => {
    const forged = userJson({ id: 1 });
    const original = Object.entries(fields);
    for (const pairs of [[['user', forged], ...original], [...original, ['user', forged]], [...original, ['user', fields.user]]]) {
      assert.equal(readSignIn(toQuery([...pairs, ['hash', hash]]), TOKEN, FRESH), null);
    }
  });

  test('a different bot token', () => {
    assert.equal(readSignIn(sign(fields, OTHER_TOKEN), TOKEN, FRESH), null);
    assert.equal(readSignIn(sign(fields, TOKEN), OTHER_TOKEN, FRESH), null);
    assert.equal(readSignIn(sign(fields, TOKEN), `${TOKEN}x`, FRESH), null);
    assert.equal(readSignIn(sign(fields, TOKEN), TOKEN.slice(0, -1), FRESH), null);
  });

  test('a missing or malformed hash', () => {
    const hashes = {
      'empty': '',
      'one digit short': hash.slice(0, 63),
      'one digit too many': `${hash}0`,
      'twice': hash + hash,
      'not hexadecimal': `z${hash.slice(1)}`,
      'a space in front': ` ${hash}`,
      'a space behind': `${hash} `,
      'a line break behind': `${hash}\n`,
      '0x in front': `0x${hash.slice(2)}`,
      'base64 instead of hex': Buffer.from(hash, 'hex').toString('base64'),
      'base64url instead of hex': Buffer.from(hash, 'hex').toString('base64url'),
      'all zeros': '0'.repeat(64),
      'the hash of other data': telegramHash({ ...fields, auth_date: String(ISSUED_SEC + 1) }, TOKEN),
    };
    for (const [what, given] of Object.entries(hashes)) {
      assert.equal(readSignIn(withHash(fields, given), TOKEN, FRESH), null, what);
    }
    assert.equal(readSignIn(toQuery(Object.entries(fields)), TOKEN, FRESH), null, 'no hash at all');
    assert.equal(readSignIn(`${toQuery(Object.entries(fields))}&hash`, TOKEN, FRESH), null, 'hash without a value');
  });

  test('a hash with any single digit changed', () => {
    for (let index = 0; index < hash.length; index++) {
      const digit = hash[index] === '0' ? '1' : '0';
      const changed = hash.slice(0, index) + digit + hash.slice(index + 1);
      assert.equal(readSignIn(withHash(fields, changed), TOKEN, FRESH), null, `digit ${index}`);
    }
  });

  test('a hash made by another recipe', () => {
    const text = dataCheckString(fields);
    const recipes = {
      'key and message of the first step swapped': hmac(hmac(TOKEN, 'WebAppData'), text),
      'the Login Widget rule (key = SHA-256 of the token)': hmac(crypto.createHash('sha256').update(TOKEN).digest(), text),
      'the token itself as the key': hmac(TOKEN, text),
      'no key at all': crypto.createHash('sha256').update(text).digest(),
      'fields joined by & instead of line breaks': hmac(hmac('WebAppData', TOKEN), text.replaceAll('\n', '&')),
      'fields in the order received, not sorted': hmac(hmac('WebAppData', TOKEN), `user=${fields.user}\nquery_id=${fields.query_id}\nauth_date=${fields.auth_date}`),
      'the raw query string': hmac(hmac('WebAppData', TOKEN), toQuery(Object.entries(fields))),
    };
    for (const [what, digest] of Object.entries(recipes)) {
      assert.equal(readSignIn(withHash(fields, digest.toString('hex')), TOKEN, FRESH), null, what);
    }
  });

  test('a line break moved from the signed string into a value lets nobody else in', () => {
    // "auth_date=A\nquery_id=Q\nuser=U" is also what two fields give when one value holds a line break;
    // the signature is the same, so whatever is accepted must still be the user Telegram signed
    const regrouped = [
      [['auth_date', `${fields.auth_date}\nquery_id=${fields.query_id}`], ['user', fields.user]],
      [['auth_date', fields.auth_date], ['query_id', `${fields.query_id}\nuser=${fields.user}`]],
      [['auth_date', `${fields.auth_date}\nquery_id=${fields.query_id}\nuser=${fields.user}`]],
    ];
    for (const pairs of regrouped) {
      assert.equal(telegramHash(Object.fromEntries(pairs), TOKEN), hash, 'the regrouped fields give the same signed string');
      const result = readSignIn(toQuery([...pairs, ['hash', hash]]), TOKEN, FRESH);
      assert.ok(result === null || result.id === VERA.id, `got ${JSON.stringify(result)}`);
    }
  });
});

describe('readSignIn: the age of the sign-in', () => {
  const data = sign(genuine());

  test('accepted up to maxAgeSec after auth_date', () => {
    for (const ageSec of [0, 1, 3599, 3600]) {
      assert.deepEqual(readSignIn(data, TOKEN, { maxAgeSec: 3600, now: (ISSUED_SEC + ageSec) * 1000 }), VERA, `${ageSec} s old`);
    }
  });

  test('refused once it is older than maxAgeSec', () => {
    for (const ageSec of [3601, 7200, 30 * DAY_SEC, 3650 * DAY_SEC]) {
      assert.equal(readSignIn(data, TOKEN, { maxAgeSec: 3600, now: (ISSUED_SEC + ageSec) * 1000 }), null, `${ageSec} s old`);
    }
    assert.equal(readSignIn(data, TOKEN, { maxAgeSec: 0, now: (ISSUED_SEC + 1) * 1000 }), null);
  });

  test('the current time is used when `now` is not given', () => {
    const nowSec = Math.floor(Date.now() / 1000);
    assert.deepEqual(readSignIn(sign(genuine({ auth_date: String(nowSec - 10) })), TOKEN, { maxAgeSec: 3600 }), VERA);
    assert.equal(readSignIn(sign(genuine({ auth_date: String(nowSec - 7200) })), TOKEN, { maxAgeSec: 3600 }), null);
  });

  test('correctly signed data without a usable auth_date is refused', () => {
    const { auth_date, ...withoutDate } = genuine();
    assert.equal(readSignIn(sign(withoutDate), TOKEN, FRESH), null, 'no auth_date');
    for (const value of ['', ' ', 'yesterday', 'NaN', 'Infinity', '-Infinity', '1e999', '2027-01-15T08:00:00Z', '18000x']) {
      assert.equal(readSignIn(sign(genuine({ auth_date: value })), TOKEN, FRESH), null, `auth_date = ${JSON.stringify(value)}`);
    }
  });
});

describe('readSignIn: the user', () => {
  test('correctly signed data without a numeric user id gives null', () => {
    const { user, ...withoutUser } = genuine();
    assert.equal(readSignIn(sign(withoutUser), TOKEN, FRESH), null, 'no user field');

    const users = [
      '', 'null', '{}', '[]', '[279058397]', '279058397', '"279058397"', 'true',
      '{"id":"279058397"}', '{"id":"279058397","first_name":"Vera"}', '{"id":1.5}', '{"id":0}', '{"id":-279058397}',
      '{"id":null}', '{"id":true}', '{"id":[279058397]}', '{"id":{"value":279058397}}', '{"id":1e400}',
      '{"first_name":"Vera"}', '{"ID":279058397}', '{"user":{"id":279058397}}',
    ];
    for (const value of users) {
      assert.equal(readSignIn(sign(genuine({ user: value })), TOKEN, FRESH), null, `user = ${value}`);
    }
  });

  test('correctly signed data whose user field is not JSON gives null instead of throwing', () => {
    for (const value of ['{"id":279058397', 'id=279058397', '{id:279058397}', 'undefined', 'Vera', '{"id":279058397}}']) {
      let result;
      assert.doesNotThrow(() => { result = readSignIn(sign(genuine({ user: value })), TOKEN, FRESH); }, `user = ${value}`);
      assert.equal(result, null, `user = ${value}`);
    }
  });
});

describe('readSignIn: input that is not sign-in data', () => {
  test('anything but a string gives null', () => {
    const data = sign(genuine());
    const inputs: unknown[] = [
      undefined, null, 0, 42, NaN, true, false, 10n, Symbol('initData'), {}, [], [data], { toString: () => data },
      Buffer.from(data), new URLSearchParams(data), () => data, new Map([['hash', 'x']]),
    ];
    for (const input of inputs) {
      assert.equal(readSignIn(input, TOKEN, FRESH), null, Object.prototype.toString.call(input));
    }
  });

  test('an empty or senseless string gives null', () => {
    const strings = [
      '', ' ', '&', '=', '?', '&&&', 'hash', 'hash=', 'a=b', '%', '%E0%A4%A', 'user=%7B%22id%22%3A1%7D',
      `hash=${'f'.repeat(64)}`, `user=${encodeURIComponent(userJson())}&auth_date=${ISSUED_SEC}`,
      'x'.repeat(1 << 20), `hash=${'a'.repeat(64)}&${'k=v&'.repeat(100000)}`,
    ];
    for (const input of strings) {
      assert.equal(readSignIn(input, TOKEN, FRESH), null, input.slice(0, 60));
    }
  });
});

describe('writeSignIn', () => {
  /** A deliberately plain parser, so that this check does not lean on URLSearchParams either. */
  function parseQuery(query: string) {
    const decode = (text: string) => decodeURIComponent(text.replace(/\+/g, ' '));
    const fields = {} as { hash: string; auth_date: string; user: string; [name: string]: string };
    for (const pair of query.split('&')) {
      const cut = pair.indexOf('=');
      fields[decode(pair.slice(0, cut))] = decode(pair.slice(cut + 1));
    }
    return fields;
  }

  const user = { id: 5000000001, first_name: 'Максим', last_name: 'O\'Нил & Ко = 100% + "друзья"', username: 'maks_dev' };

  test('produces fields signed by Telegram\'s rule', () => {
    const data = writeSignIn(user, TOKEN, ISSUED_SEC);
    assert.equal(typeof data, 'string');
    const { hash, ...signed } = parseQuery(data);
    assert.equal(signed.auth_date, String(ISSUED_SEC));
    assert.deepEqual(JSON.parse(signed.user), user);
    assert.match(hash, /^[0-9a-f]{64}$/);
    assert.equal(hash, telegramHash(signed, TOKEN));
  });

  test('what it writes is read back by readSignIn', () => {
    const data = writeSignIn(user, TOKEN, ISSUED_SEC);
    assert.deepEqual(readSignIn(data, TOKEN, FRESH), { id: '5000000001', firstName: 'Максим' });
  });

  test('what it writes is refused with another token, when changed and when too old', () => {
    const data = writeSignIn(user, TOKEN, ISSUED_SEC);
    assert.equal(readSignIn(data, OTHER_TOKEN, FRESH), null);
    assert.equal(readSignIn(data.replace('5000000001', '5000000002'), TOKEN, FRESH), null);
    assert.equal(readSignIn(data, TOKEN, { maxAgeSec: DAY_SEC, now: (ISSUED_SEC + DAY_SEC + 1) * 1000 }), null);
  });
});
