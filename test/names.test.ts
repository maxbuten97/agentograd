/**
 * What the bot calls a person's agents (relay/names.ts): by their project, and where several
 * sessions are in projects of one name, so that a person can tell which of their windows a message
 * is about.
 */

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';

import { namesOf } from '../relay/names.ts';
import type { Fact } from '../types/facts.ts';

const CATALOG = '59799a45-1111-4222-8333-444455556666';
const HANDOVER = '6d55d857-1111-4222-8333-444455556666';
const THIRD = 'aaaa0000-1111-4222-8333-444455556666';

const main = (id: string, more = {}) => ({ id, role: 'main', parentId: null, project: 'market_front', branch: 'feat/catalog-v2', title: null, ...more } as Fact);
const helper = (parentId: string, more = {}) => ({ id: `${parentId}/agent-1`, role: 'sub', parentId, project: 'market_front', branch: 'feat/catalog-v2', title: 'Find every call', ...more } as Fact);
const called = (...facts: Fact[]) => {
  const names = namesOf(facts);
  return facts.filter(fact => fact.role === 'main').map(fact => names.of(fact));
};

describe('relay/names.ts: what the bot calls a person\'s agents', () => {
  test('an agent is called by its project, whatever else its sheet says; one that names no project is «Агент»', () => {
    assert.deepEqual(called(main(CATALOG, { title: 'Корзина V3' })), ['market_front'], 'alone in its project: the title is no part of its name');
    assert.deepEqual(called(main(CATALOG), main(HANDOVER, { project: 'agentograd' })), ['market_front', 'agentograd']);
    assert.deepEqual(called(main(CATALOG, { project: null })), ['Агент']);
    assert.deepEqual(called(main(CATALOG, { project: '' })), ['Агент']);
  });

  test('two sessions of one project on one branch are called by their titles: what the tabs of their windows say', () => {
    const facts = [main(CATALOG, { title: 'Корзина V3' }), main(HANDOVER, { title: 'Проверка оплаты for_backend' })];
    assert.deepEqual(called(...facts), ['market_front · Корзина V3', 'market_front · Проверка оплаты for_backend']);
    const names = namesOf(facts);
    assert.deepEqual(facts.map(fact => names.saysTitle(fact)), [true, true], 'the name has said the title: it needs no line of its own');
    // one of them is gone from the town: the other is the project again, and its title has its own line again
    const left = namesOf([facts[0]]);
    assert.deepEqual([left.of(facts[0]), left.saysTitle(facts[0])], ['market_front', false]);
  });

  test('a session without a title is called by its branch; one with neither, or with what another has too, by the beginning of its id as well', () => {
    // a title where there is one, a branch where there is none
    assert.deepEqual(called(main(CATALOG, { title: 'Корзина V3' }), main(HANDOVER, { branch: 'main' })), ['market_front · Корзина V3', 'market_front · main']);
    // neither: it is not "the project itself" beside the others
    assert.deepEqual(called(main(CATALOG, { branch: 'main' }), main(HANDOVER, { branch: null })), ['market_front · main', 'market_front · 6d55']);
    // the same branch, no titles: the branch says which line of work, the id which session
    assert.deepEqual(called(main(CATALOG), main(HANDOVER)), ['market_front · feat/catalog-v2 · 5979', 'market_front · feat/catalog-v2 · 6d55']);
    // the same title (a session that was forked keeps its title)
    assert.deepEqual(called(main(CATALOG, { title: 'Корзина V3' }), main(HANDOVER, { title: 'Корзина V3' }), main(THIRD, { title: 'Отчёт' })),
      ['market_front · Корзина V3 · 5979', 'market_front · Корзина V3 · 6d55', 'market_front · Отчёт']);
    // (a title of spaces is no title)
    assert.deepEqual(called(main(CATALOG, { title: '   ' }), main(HANDOVER, { title: 'Отчёт' })), ['market_front · feat/catalog-v2', 'market_front · Отчёт']);
  });

  test('the beginning of an id is as long as it takes to tell the sessions apart', () => {
    assert.deepEqual(called(main('session-1', { branch: null }), main('session-2', { branch: null })), ['market_front · session-1', 'market_front · session-2']);
    assert.deepEqual(called(main('6d55aaaa-1', { branch: null }), main('6d55bbbb-2', { branch: null }), main('7777cccc-3', { branch: null })),
      ['market_front · 6d55a', 'market_front · 6d55b', 'market_front · 7777c'], 'one length for all that are alike in the same way');
    // every name is of one session only, whatever the sheets say
    const many = Array.from({ length: 12 }, (unused, index) => main(`abcd${index.toString(16)}-x`, { branch: index % 2 ? 'main' : null, title: index % 3 ? null : 'Одно и то же' }));
    assert.equal(new Set(called(...many)).size, many.length);
  });

  test('where no name leaves the computer every session is «Агент», and they are told apart by their ids', () => {
    const none = { project: null, branch: null, title: null };
    assert.deepEqual(called(main(CATALOG, none), main(HANDOVER, none)), ['Агент · 5979', 'Агент · 6d55']);
    assert.deepEqual(called(main(CATALOG, none)), ['Агент']);
  });

  test('helpers are nobody\'s namesakes, and a session that is not among the agents is called by its project', () => {
    const names = namesOf([main(CATALOG, { title: 'Корзина V3' }), helper(CATALOG), helper(CATALOG, { id: `${CATALOG}/agent-2` })]);
    assert.equal(names.of(main(CATALOG)), 'market_front', 'a session and its helpers are one session');
    // (a row of the day's report: a session that has left the town, or a sheet that says only its id and its project)
    assert.equal(names.of({ id: 'left-long-ago', project: 'market_front' }), 'market_front');
    assert.equal(names.of({ id: 'left-long-ago', project: null }), 'Агент');
    assert.equal(names.of({ id: CATALOG }), 'market_front', 'found by its id, whatever else the row says');
    assert.equal(names.saysTitle({ id: 'left-long-ago' }), false);
  });

  test('a long title is cut where it is a part of a name, and then the name has not said it whole', () => {
    const long = 'Очень длинный заголовок сессии, который не помещается в имя целиком и потому режется';
    const facts = [main(CATALOG, { title: long }), main(HANDOVER, { title: 'Короткий' })];
    const names = namesOf(facts);
    assert.equal(names.of(facts[0]), `market_front · ${long.slice(0, 47)}…`);
    assert.ok(names.of(facts[0]).length <= 'market_front · '.length + 48);
    assert.deepEqual(facts.map(fact => names.saysTitle(fact)), [false, true]);
    // two long titles that are alike as far as they are said: the ids tell
    const alike = [main(CATALOG, { title: `${long} — первая` }), main(HANDOVER, { title: `${long} — вторая` })];
    assert.deepEqual(called(...alike), [`market_front · ${long.slice(0, 47)}… · 5979`, `market_front · ${long.slice(0, 47)}… · 6d55`]);
  });

  test('whatever a sheet is, naming does not fail on it', () => {
    const names = namesOf([null as never, 5 as never, 'text' as never, [] as never, { role: 'main' } as Fact, { role: 'main', id: 'x', project: 'constructor' } as Fact, { role: 'main', id: 'y', project: 'constructor', title: 5, branch: null } as never, main(CATALOG)]);
    assert.equal(names.of(main(CATALOG)), 'market_front');
    assert.equal(names.of({ id: 'x', project: 'constructor' }), 'constructor · x');
    assert.equal(names.of({ id: 'y', project: 'constructor' }), 'constructor · y');
    assert.deepEqual(called(), []);
  });
});
