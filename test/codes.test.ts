/**
 * relay/codes.ts: personal codes for collectors, ag1.<user id, base 36>.<generation>.<signature>.
 * A code is the only thing that ties a report to a person, so the checks here are about forgery.
 */

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';

import { createCodes } from '../relay/codes.ts';

const KEY = crypto.createHash('sha256').update('agentograd: key of the relay under test').digest();
const OTHER_KEY = crypto.createHash('sha256').update('agentograd: key of some other relay').digest();

const codes = createCodes(KEY);

/** Telegram ids are up to 52 bits long; the last ones go beyond what a JavaScript number holds exactly. */
const IDS = [
  '1', '7', '35', '36', '1295', '1296', '279058397', '4294967295', '4294967296', '5000000001',
  '4503599627370495', '4503599627370496', '9007199254740991', '9007199254740993', '18446744073709551615',
];
/** Generations as they used to be (they began at 1), and as they are drawn now: a number of up to 48 bits, moved on from there (relay/store.ts). */
const GENERATIONS = [1, 2, 9, 10, 17, 999, 999999, 1000000, 281474976710655, 281474976710656, Number.MAX_SAFE_INTEGER];

const DIGITS = '0123456789abcdefghijklmnopqrstuvwxyz';
/** Base 36 read digit by digit, to check the id part without the conversion the module uses. */
const readBase36 = (text: string) => [...text].reduce((value, digit) => value * 36n + BigInt(DIGITS.indexOf(digit)), 0n);

const split = (code: string) => code.split('.');
const join = (...parts: string[]) => parts.join('.');
const replaceAt = (text: string, index: number, char: string) => text.slice(0, index) + char + text.slice(index + 1);
const another = (char: string) => (char === 'A' ? 'B' : 'A');

describe('codes: issue and read', () => {
  test('a code read back names its owner and generation', () => {
    for (const id of IDS) {
      for (const generation of GENERATIONS) {
        assert.deepEqual(codes.read(codes.issue(id, generation)), { userId: id, generation }, `id ${id}, generation ${generation}`);
      }
    }
  });

  test('the owner comes back as a string of decimal digits and the generation as a number', () => {
    const read = codes.read(codes.issue('4503599627370495', 3))!;
    assert.equal(typeof read.userId, 'string');
    assert.equal(read.userId, '4503599627370495');
    assert.equal(typeof read.generation, 'number');
  });

  test('a code has the documented form and can be pasted into a shell command', () => {
    for (const id of IDS) {
      const code = codes.issue(id, 3);
      assert.equal(typeof code, 'string');
      const parts = split(code);
      assert.equal(parts.length, 4, code);
      assert.equal(parts[0], 'ag1');
      assert.match(parts[1], /^[0-9a-z]+$/);
      assert.equal(readBase36(parts[1]), BigInt(id), 'the second part is the user id in base 36');
      assert.equal(parts[2], '3');
      assert.match(parts[3], /^[A-Za-z0-9_-]{20,}$/, 'the signature is long enough not to be guessed (at least 120 bits)');
      assert.match(code, /^[A-Za-z0-9._-]+$/, 'no character that a shell would interpret');
      assert.ok(code.length <= 120);
    }
    const longest = codes.issue(IDS.at(-1)!, Number.MAX_SAFE_INTEGER);
    assert.equal(split(longest)[2], '9007199254740991', 'a generation is written in digits, whatever its size');
    assert.match(longest, /^[A-Za-z0-9._-]+$/);
    assert.ok(longest.length <= 120, 'the longest code there can be is read as well');
  });

  test('the same owner and generation always give the same code, so no code has to be stored', () => {
    assert.equal(codes.issue('279058397', 1), codes.issue('279058397', 1));
    assert.equal(createCodes(Buffer.from(KEY)).issue('279058397', 1), codes.issue('279058397', 1));
  });

  test('different owners, generations and keys give different codes and signatures', () => {
    const issued = [
      codes.issue('279058397', 1), codes.issue('279058397', 2), codes.issue('279058398', 1),
      codes.issue('1', 1), codes.issue('1', 11), codes.issue('11', 1), createCodes(OTHER_KEY).issue('279058397', 1),
    ];
    assert.equal(new Set(issued).size, issued.length);
    assert.equal(new Set(issued.map(code => split(code)[3])).size, issued.length);
  });

  test('a code of an older generation still reads as that generation (the relay compares it with the current one)', () => {
    assert.deepEqual(codes.read(codes.issue('279058397', 1)), { userId: '279058397', generation: 1 });
    assert.deepEqual(codes.read(codes.issue('279058397', 2)), { userId: '279058397', generation: 2 });
  });
});

describe('codes: forgery', () => {
  const good = codes.issue('279058397', 5);
  const [prefix, id36, generation, signature] = split(good);

  test('the untouched code is accepted (so the refusals below mean something)', () => {
    assert.deepEqual(codes.read(good), { userId: '279058397', generation: 5 });
    assert.equal(join(prefix, id36, generation, signature), good);
  });

  test('a signature with any single character changed', () => {
    for (let index = 0; index < signature.length; index++) {
      const changed = replaceAt(signature, index, another(signature[index]));
      assert.equal(codes.read(join(prefix, id36, generation, changed)), null, `character ${index}`);
    }
  });

  test('a signature that is cut, extended, empty or of another alphabet', () => {
    const signatures = [
      '', signature.slice(1), signature.slice(0, -1), `${signature}A`, `A${signature}`, `${signature}=`, signature + signature,
      signature.toLowerCase(), signature.toUpperCase(), 'A'.repeat(signature.length), '0'.repeat(signature.length),
      'é'.repeat(13) + 'a', 'я'.repeat(signature.length), '😀'.repeat(7), '\u0000'.repeat(signature.length),
    ].filter(given => given !== signature);
    for (const given of signatures) {
      assert.equal(codes.read(join(prefix, id36, generation, given)), null, JSON.stringify(given));
    }
  });

  test('another user id under the same signature', () => {
    for (const id of ['279058398', '279058396', '1', '27905839', '2790583970', '4503599627370495']) {
      assert.equal(codes.read(join(prefix, BigInt(id).toString(36), generation, signature)), null, `id ${id}`);
    }
    for (let index = 0; index < id36.length; index++) {
      const changed = replaceAt(id36, index, id36[index] === '0' ? '1' : '0');
      assert.equal(codes.read(join(prefix, changed, generation, signature)), null, `digit ${index} of the id`);
    }
  });

  test('another generation under the same signature', () => {
    for (const other of ['1', '4', '6', '50', '55', '500000', '1000000', '5000000', '281474976710655', '9007199254740991']) {
      assert.equal(codes.read(join(prefix, id36, other, signature)), null, `generation ${other}`);
    }
  });

  test('a generation that a number does not hold exactly is not read, though it is signed: its digits would be one of several spellings', () => {
    const exact = Number.MAX_SAFE_INTEGER;
    assert.deepEqual(codes.read(codes.issue('279058397', exact)), { userId: '279058397', generation: exact }, 'the greatest that is held exactly is read');
    for (const beyond of [2 ** 53, 2 ** 53 + 4, 1e16, 2 ** 64]) {
      const signed = codes.issue('279058397', beyond);
      const [, , digits, itsSignature] = split(signed);
      assert.match(digits, /^[1-9]\d+$/, 'written in digits');
      assert.equal(codes.read(signed), null, signed);
      // (the digits of the number after it are read as the same number: with the same signature)
      assert.equal(Number(BigInt(digits) + 1n), beyond);
      assert.equal(codes.read(join(prefix, id36, String(BigInt(digits) + 1n), itsSignature)), null, `${digits} + 1`);
    }
  });

  test('the signature of one person on the code of another', () => {
    const [, , , foreign] = split(codes.issue('279058398', 5));
    assert.equal(codes.read(join(prefix, id36, generation, foreign)), null);
  });

  test('digits moved between the user id and the generation', () => {
    // user 12 with generation 3 must not pass for user 1 with generation 23
    const [, , , signed] = split(codes.issue('12', 3));
    assert.equal(codes.read(join(prefix, BigInt(1).toString(36), '23', signed)), null);
    const [, , , signedOne] = split(codes.issue('1', 23));
    assert.equal(codes.read(join(prefix, BigInt(12).toString(36), '3', signedOne)), null);
  });

  test('a code issued with another key', () => {
    const foreign = createCodes(OTHER_KEY);
    for (const id of IDS) {
      assert.equal(codes.read(foreign.issue(id, 1)), null, `id ${id}`);
      assert.equal(foreign.read(codes.issue(id, 1)), null, `id ${id}`);
    }
    assert.equal(createCodes(Buffer.alloc(32)).read(good), null);
    assert.equal(createCodes(KEY.subarray(0, 31)).read(good), null);
  });

  test('a code has one spelling only: zeros in front of the user id are refused', () => {
    for (const zeros of ['0', '00', '0000']) {
      assert.equal(codes.read(join(prefix, zeros + id36, generation, signature)), null, `${zeros}${id36}`);
    }
  });
});

describe('codes: input that is not a code', () => {
  const good = codes.issue('279058397', 1);
  const [prefix, id36, generation, signature] = split(good);

  test('malformed strings give null', () => {
    assert.notEqual(id36, id36.toUpperCase(), 'the sample id has letters in base 36');
    const strings = [
      '', ' ', '.', '..', '...', '....', 'ag1', 'ag1.', 'ag1...', join(prefix, id36), join(prefix, id36, generation), join(prefix, id36, generation, ''),
      join(id36, generation, signature), join('', id36, generation, signature), join(prefix, id36, generation, signature, 'extra'),
      join(prefix, prefix, id36, generation, signature), `${good}.`, `.${good}`, ` ${good}`, `${good} `, `${good}\n`, `${good}\r\n`, `\t${good}`,
      good.toUpperCase(), good.replaceAll('.', ':'), good.replaceAll('.', ' '), good.replaceAll('.', '/'), good.replaceAll('.', '%2E'),
      join('ag2', id36, generation, signature), join('ag', id36, generation, signature), join('AG1', id36, generation, signature),
      join('ag1 ', id36, generation, signature), join('ag10', id36, generation, signature),
      join(prefix, '', generation, signature), join(prefix, id36.toUpperCase(), generation, signature), join(prefix, `-${id36}`, generation, signature),
      join(prefix, `+${id36}`, generation, signature), join(prefix, `${id36}!`, generation, signature), join(prefix, ` ${id36}`, generation, signature),
      join(prefix, 'ß', generation, signature), join(prefix, 'я', generation, signature), join(prefix, 'z'.repeat(14), generation, signature),
      join(prefix, 'z'.repeat(200), generation, signature), join(prefix, '279058397n', generation, signature), join(prefix, '0x1f', generation, signature),
      join(prefix, id36, '', signature), join(prefix, id36, '0', signature), join(prefix, id36, '-1', signature), join(prefix, id36, '+1', signature),
      join(prefix, id36, '01', signature), join(prefix, id36, ' 1', signature), join(prefix, id36, '1 ', signature), join(prefix, id36, '1e0', signature),
      join(prefix, id36, 'one', signature), join(prefix, id36, 'NaN', signature), join(prefix, id36, 'Infinity', signature), join(prefix, id36, '１', signature),
      join(prefix, id36, '0x1', signature), join(prefix, id36, '9007199254740992', signature), join(prefix, id36, '9'.repeat(16), signature),
      join(prefix, id36, '1'.padEnd(17, '0'), signature), join(prefix, id36, '9'.repeat(40), signature),
      'x'.repeat(1 << 20), `ag1.${'1.'.repeat(100000)}`, `${good}${'.'.repeat(100000)}`,
    ];
    for (const given of strings) {
      assert.equal(codes.read(given), null, JSON.stringify(given.slice(0, 80)));
    }
  });

  test('anything but a string gives null', () => {
    const values: unknown[] = [
      undefined, null, 0, 1, NaN, true, false, 10n, Symbol('code'), {}, [], [good], split(good), { toString: () => good },
      { split: () => split(good), length: good.length }, Buffer.from(good), () => good, new Map(),
    ];
    for (const value of values) {
      assert.equal(codes.read(value), null, Object.prototype.toString.call(value));
    }
  });
});
