/**
 * relay/hub.ts: the switchboard. The property that matters most is that a watcher of one person
 * is never called with anything of another person, whatever the order of events.
 */

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';

import { Hub } from '../relay/hub.ts';
import type { View } from '../relay/hub.ts';
import type { Fact } from '../types/facts.ts';

const LIMITS = { offlineMs: 45e3, keepMs: 12 * 3600e3, maxViewersPerUser: 4, maxMachinesPerUser: 4 };
const T = 1800000000000;

/** The stand-in of these tests: a fact sheet with the owner it was made for (the hub never reads it, the tests do) and, in the random run, a key. */
type Stand = Fact & { owner: string; key: string };

/** What the model of the random run keeps of one computer, and of one watcher. */
type Stored = { agents: Stand[]; receivedAt: number };
type Watcher = { userId: string; active: boolean; calls: number; last: View | null; unsubscribe: (() => void) | null };

/** A stand-in for a fact sheet that remembers whose it is. */
const agent = (owner: string, id: string) => ({ id, owner, role: 'main' } as Stand);

const ids = (view: View) => view.agents.map(item => item.id).sort();

/** Subscribes a recorder; `calls` holds every view it was given. */
function recorder(hub: Hub, userId: string) {
  const calls: View[] = [];
  const unsubscribe = hub.watch(userId, view => calls.push(view));
  return { calls, unsubscribe };
}

/** Runs something that may pass an error on: whether it does is not what these tests are about. */
function quietly(action: () => void) {
  try {
    action();
  } catch (err) {
    // ignored on purpose
  }
}

describe('Hub: view', () => {
  test('a person nobody has heard of has an empty town and no computer', () => {
    const hub = new Hub(LIMITS);
    assert.deepEqual(hub.view('nobody', T), { agents: [], day: null, weather: null, place: null, collector: { online: false, seenAt: null } });
  });

  test('shows the report of a computer and when it was seen', () => {
    const hub = new Hub(LIMITS);
    hub.accept('anna', 'pc', [agent('anna', 'a1'), agent('anna', 'a2')], T);
    assert.deepEqual(hub.view('anna', T + 1000), {
      agents: [agent('anna', 'a1'), agent('anna', 'a2')],
      day: null, weather: null, place: null, collector: { online: true, seenAt: T },
    });
  });

  test('merges the reports of several computers of one person', () => {
    const hub = new Hub(LIMITS);
    hub.accept('anna', 'pc', [agent('anna', 'a1'), agent('anna', 'a2')], T);
    hub.accept('anna', 'laptop', [agent('anna', 'a3')], T + 10e3);
    hub.accept('anna', 'server', [], T + 5e3);
    const view = hub.view('anna', T + 20e3);
    assert.deepEqual(ids(view), ['a1', 'a2', 'a3']);
    assert.deepEqual(view.collector, { online: true, seenAt: T + 10e3 }, 'seen when the latest report came');
  });

  test('a newer report of a computer replaces its older one', () => {
    const hub = new Hub(LIMITS);
    hub.accept('anna', 'pc', [agent('anna', 'a1'), agent('anna', 'a2')], T);
    hub.accept('anna', 'laptop', [agent('anna', 'a3')], T + 1);
    hub.accept('anna', 'pc', [agent('anna', 'a4')], T + 2);
    assert.deepEqual(ids(hub.view('anna', T + 3)), ['a3', 'a4']);
    hub.accept('anna', 'pc', [], T + 4);
    assert.deepEqual(ids(hub.view('anna', T + 5)), ['a3']);
  });

  test('online follows the time of the latest report', () => {
    const hub = new Hub(LIMITS);
    hub.accept('anna', 'pc', [agent('anna', 'a1')], T);
    hub.accept('anna', 'laptop', [agent('anna', 'a2')], T + 30e3);
    assert.equal(hub.view('anna', T + 30e3 + LIMITS.offlineMs).collector.online, true);
    assert.equal(hub.view('anna', T + 30e3 + LIMITS.offlineMs + 1).collector.online, false);
    assert.deepEqual(ids(hub.view('anna', T + 30e3 + LIMITS.offlineMs + 1)), ['a1', 'a2'], 'the last known agents stay in view');
  });
});

describe('Hub: limits', () => {
  test('the machine cap evicts the computer that reported longest ago', () => {
    const hub = new Hub({ ...LIMITS, maxMachinesPerUser: 2 });
    hub.accept('anna', 'm1', [agent('anna', 'a1')], T);
    hub.accept('anna', 'm2', [agent('anna', 'a2')], T + 1);
    hub.accept('anna', 'm3', [agent('anna', 'a3')], T + 2);
    assert.deepEqual(ids(hub.view('anna', T + 3)), ['a2', 'a3']);
    hub.accept('anna', 'm4', [agent('anna', 'a4')], T + 4);
    assert.deepEqual(ids(hub.view('anna', T + 5)), ['a3', 'a4']);
  });

  test('a computer that keeps reporting is not the one evicted', () => {
    const hub = new Hub({ ...LIMITS, maxMachinesPerUser: 2 });
    hub.accept('anna', 'm1', [agent('anna', 'a1')], T);
    hub.accept('anna', 'm2', [agent('anna', 'a2')], T + 1);
    hub.accept('anna', 'm1', [agent('anna', 'a1')], T + 2);
    hub.accept('anna', 'm3', [agent('anna', 'a3')], T + 3);
    assert.deepEqual(ids(hub.view('anna', T + 4)), ['a1', 'a3']);
  });

  test('the machine cap is counted per person', () => {
    const hub = new Hub({ ...LIMITS, maxMachinesPerUser: 1 });
    hub.accept('anna', 'pc', [agent('anna', 'a1')], T);
    hub.accept('boris', 'pc', [agent('boris', 'b1')], T + 1);
    hub.accept('boris', 'laptop', [agent('boris', 'b2')], T + 2);
    assert.deepEqual(ids(hub.view('anna', T + 3)), ['a1']);
    assert.deepEqual(ids(hub.view('boris', T + 3)), ['b2']);
  });

  test('the viewer cap makes watch return null, and the refused watcher is never called', () => {
    const hub = new Hub({ ...LIMITS, maxViewersPerUser: 2 });
    const first = recorder(hub, 'anna');
    const second = recorder(hub, 'anna');
    const third = recorder(hub, 'anna');
    assert.equal(typeof first.unsubscribe, 'function');
    assert.equal(typeof second.unsubscribe, 'function');
    assert.equal(third.unsubscribe, null);

    hub.accept('anna', 'pc', [agent('anna', 'a1')], T);
    hub.sweep(T + LIMITS.offlineMs + 1);
    hub.forget('anna');
    assert.equal(first.calls.length, 3);
    assert.equal(second.calls.length, 3);
    assert.equal(third.calls.length, 0);
  });

  test('the viewer cap is counted per person, and a place is free again after unsubscribing', () => {
    const hub = new Hub({ ...LIMITS, maxViewersPerUser: 1 });
    const anna = recorder(hub, 'anna');
    assert.equal(recorder(hub, 'anna').unsubscribe, null);
    assert.equal(typeof recorder(hub, 'boris').unsubscribe, 'function', 'another person is not affected');
    anna.unsubscribe!();
    const again = recorder(hub, 'anna');
    assert.equal(typeof again.unsubscribe, 'function');
    hub.accept('anna', 'pc', [agent('anna', 'a1')], T);
    assert.equal(anna.calls.length, 0);
    assert.equal(again.calls.length, 1);
  });
});

describe('Hub: watching', () => {
  test('a watcher is called with the new view when a report arrives', () => {
    const hub = new Hub(LIMITS);
    const anna = recorder(hub, 'anna');
    hub.accept('anna', 'pc', [agent('anna', 'a1')], T);
    assert.deepEqual(anna.calls, [{ agents: [agent('anna', 'a1')], day: null, weather: null, place: null, collector: { online: true, seenAt: T } }]);
    hub.accept('anna', 'laptop', [agent('anna', 'a2')], T + 1000);
    assert.equal(anna.calls.length, 2);
    assert.deepEqual(ids(anna.calls[1]), ['a1', 'a2']);
    assert.deepEqual(anna.calls[1], hub.view('anna', T + 1000));
  });

  test('every watcher of a person is called, once per report', () => {
    const hub = new Hub(LIMITS);
    const watchers = [recorder(hub, 'anna'), recorder(hub, 'anna'), recorder(hub, 'anna')];
    hub.accept('anna', 'pc', [agent('anna', 'a1')], T);
    hub.accept('anna', 'pc', [agent('anna', 'a1')], T + 15e3);
    for (const watcher of watchers) assert.equal(watcher.calls.length, 2);
  });

  test('unsubscribing stops the calls, for that watcher only', () => {
    const hub = new Hub(LIMITS);
    const leaving = recorder(hub, 'anna');
    const staying = recorder(hub, 'anna');
    hub.accept('anna', 'pc', [agent('anna', 'a1')], T);
    leaving.unsubscribe!();
    leaving.unsubscribe!(); // a second call is harmless
    hub.accept('anna', 'pc', [agent('anna', 'a2')], T + 1);
    hub.sweep(T + LIMITS.offlineMs + 2);
    hub.forget('anna');
    assert.equal(leaving.calls.length, 1);
    assert.equal(staying.calls.length, 4);
  });

  test('isWatched tells whether somebody has the town open', () => {
    const hub = new Hub(LIMITS);
    assert.equal(hub.isWatched('anna'), false);
    const first = recorder(hub, 'anna');
    const second = recorder(hub, 'anna');
    assert.equal(hub.isWatched('anna'), true);
    assert.equal(hub.isWatched('boris'), false);
    first.unsubscribe!();
    assert.equal(hub.isWatched('anna'), true);
    second.unsubscribe!();
    assert.equal(hub.isWatched('anna'), false);
  });

  test('a watcher that throws does not keep other people\'s watchers from being told', () => {
    const hub = new Hub(LIMITS);
    hub.watch('anna', () => {
      throw new Error('connection is gone');
    });
    const boris = recorder(hub, 'boris');
    quietly(() => hub.accept('anna', 'pc', [agent('anna', 'a1')], T));
    quietly(() => hub.accept('boris', 'pc', [agent('boris', 'b1')], T));
    assert.equal(boris.calls.length, 1);
    quietly(() => hub.sweep(T + LIMITS.offlineMs + 1));
    assert.equal(boris.calls.length, 2, 'Boris is told in the same pass that his computer went quiet');
    assert.equal(boris.calls[1].collector.online, false);
  });
});

describe('Hub: sweep', () => {
  test('flips collector.online after offlineMs and tells watchers exactly once per flip', () => {
    const hub = new Hub(LIMITS);
    const anna = recorder(hub, 'anna');
    const second = recorder(hub, 'anna');
    hub.accept('anna', 'pc', [agent('anna', 'a1')], T);
    assert.equal(anna.calls.length, 1);
    assert.equal(anna.calls[0].collector.online, true);

    hub.sweep(T + 1);
    hub.sweep(T + LIMITS.offlineMs - 1);
    hub.sweep(T + LIMITS.offlineMs);
    assert.equal(anna.calls.length, 1, 'still on line: nothing to tell');

    hub.sweep(T + LIMITS.offlineMs + 1);
    assert.equal(anna.calls.length, 2);
    assert.deepEqual(anna.calls[1], { agents: [agent('anna', 'a1')], day: null, weather: null, place: null, collector: { online: false, seenAt: T } });

    hub.sweep(T + LIMITS.offlineMs + 2);
    hub.sweep(T + LIMITS.offlineMs + 60e3);
    hub.sweep(T + 3600e3);
    assert.equal(anna.calls.length, 2, 'told once, not on every sweep');

    const back = T + 3600e3 + 1;
    hub.accept('anna', 'pc', [agent('anna', 'a1')], back);
    assert.equal(anna.calls.length, 3);
    assert.equal(anna.calls[2].collector.online, true);
    hub.sweep(back + 1);
    hub.sweep(back + LIMITS.offlineMs);
    assert.equal(anna.calls.length, 3, 'being back on line was told by the report itself');

    hub.sweep(back + LIMITS.offlineMs + 1);
    assert.equal(anna.calls.length, 4);
    assert.equal(anna.calls[3].collector.online, false);
    assert.deepEqual(second.calls, anna.calls, 'every watcher was told the same');
  });

  test('a person with two computers goes offline only when the last of them went quiet', () => {
    const hub = new Hub(LIMITS);
    const anna = recorder(hub, 'anna');
    hub.accept('anna', 'pc', [agent('anna', 'a1')], T);
    hub.accept('anna', 'laptop', [agent('anna', 'a2')], T + 30e3);
    hub.sweep(T + LIMITS.offlineMs + 1);
    assert.equal(anna.calls.length, 2, 'the laptop is still reporting');
    hub.sweep(T + 30e3 + LIMITS.offlineMs + 1);
    assert.equal(anna.calls.length, 3);
    assert.equal(anna.calls[2].collector.online, false);
  });

  test('reports older than keepMs are dropped', () => {
    const hub = new Hub(LIMITS);
    hub.accept('anna', 'pc', [agent('anna', 'a1')], T);
    hub.accept('anna', 'laptop', [agent('anna', 'a2')], T + 3600e3);
    hub.sweep(T + LIMITS.keepMs);
    assert.deepEqual(ids(hub.view('anna', T + LIMITS.keepMs)), ['a1', 'a2'], 'not older than keepMs yet');
    hub.sweep(T + LIMITS.keepMs + 1);
    assert.deepEqual(ids(hub.view('anna', T + LIMITS.keepMs + 1)), ['a2']);
    assert.equal(hub.view('anna', T + LIMITS.keepMs + 1).collector.seenAt, T + 3600e3);
    hub.sweep(T + 3600e3 + LIMITS.keepMs + 1);
    assert.deepEqual(hub.view('anna', T + 3600e3 + LIMITS.keepMs + 1), { agents: [], day: null, weather: null, place: null, collector: { online: false, seenAt: null } });
  });

  test('a report is kept while it is not older than keepMs, also without sweeps in between', () => {
    const hub = new Hub(LIMITS);
    hub.accept('anna', 'pc', [agent('anna', 'a1')], T);
    for (let hour = 1; hour < 12; hour++) hub.sweep(T + hour * 3600e3);
    assert.deepEqual(ids(hub.view('anna', T + 11 * 3600e3)), ['a1']);
  });

  test('watchers are told when old reports are dropped: their view has changed', () => {
    const hub = new Hub(LIMITS);
    const anna = recorder(hub, 'anna');
    hub.accept('anna', 'pc', [agent('anna', 'a1')], T);
    hub.sweep(T + LIMITS.offlineMs + 1);
    assert.equal(anna.calls.length, 2);
    hub.sweep(T + LIMITS.keepMs + 1);
    assert.deepEqual(hub.view('anna', T + LIMITS.keepMs + 1).agents, [], 'the report is gone');
    assert.equal(anna.calls.length, 3, 'the watcher was told');
    assert.deepEqual(anna.calls[2], { agents: [], day: null, weather: null, place: null, collector: { online: false, seenAt: null } });
  });

  test('people with no report and no watcher are not kept', () => {
    const hub = new Hub(LIMITS);
    const anna = recorder(hub, 'anna');
    hub.accept('anna', 'pc', [agent('anna', 'a1')], T);
    hub.accept('boris', 'pc', [agent('boris', 'b1')], T);
    recorder(hub, 'clara').unsubscribe!();
    anna.unsubscribe!();
    hub.sweep(T + LIMITS.keepMs + 1);
    assert.deepEqual([...hub.reports(T + LIMITS.keepMs + 1)], []);
    assert.deepEqual(hub.counts(T + LIMITS.keepMs + 1), { online: 0, viewers: 0 });
  });
});

describe('Hub: forget', () => {
  test('removes the reports of that person only and tells that person\'s watchers', () => {
    const hub = new Hub(LIMITS);
    const anna = recorder(hub, 'anna');
    const boris = recorder(hub, 'boris');
    hub.accept('anna', 'pc', [agent('anna', 'a1')], T);
    hub.accept('anna', 'laptop', [agent('anna', 'a2')], T);
    hub.accept('boris', 'pc', [agent('boris', 'b1')], T);
    hub.forget('anna');

    assert.deepEqual(hub.view('anna', T + 1), { agents: [], day: null, weather: null, place: null, collector: { online: false, seenAt: null } });
    assert.equal(anna.calls.length, 3);
    assert.deepEqual(anna.calls[2], { agents: [], day: null, weather: null, place: null, collector: { online: false, seenAt: null } });
    assert.deepEqual(ids(hub.view('boris', T + 1)), ['b1']);
    assert.equal(boris.calls.length, 1);

    hub.accept('anna', 'pc', [agent('anna', 'a3')], T + 2);
    assert.deepEqual(ids(hub.view('anna', T + 3)), ['a3'], 'nothing of the old reports comes back');
    assert.equal(anna.calls.length, 4, 'the page that stayed open goes on receiving');
  });

  test('forgetting somebody unknown does nothing', () => {
    const hub = new Hub(LIMITS);
    const boris = recorder(hub, 'boris');
    hub.accept('boris', 'pc', [agent('boris', 'b1')], T);
    hub.forget('nobody');
    assert.equal(boris.calls.length, 1);
    assert.deepEqual([...hub.reports(T)].map(([userId]) => userId), ['boris']);
  });
});

describe('Hub: reports and counts', () => {
  test('reports yields every person with a stored report, each with the own view', () => {
    const hub = new Hub(LIMITS);
    hub.accept('anna', 'pc', [agent('anna', 'a1')], T);
    hub.accept('boris', 'pc', [agent('boris', 'b1')], T + 1);
    hub.accept('boris', 'laptop', [agent('boris', 'b2')], T + 2);
    const reports = new Map(hub.reports(T + 3));
    assert.deepEqual([...reports.keys()].sort(), ['anna', 'boris']);
    for (const [userId, view] of reports) {
      assert.deepEqual(view, hub.view(userId, T + 3));
      for (const item of view.agents as Stand[]) assert.equal(item.owner, userId);
    }
  });

  test('counts tells how many people are on line and how many pages are open', () => {
    const hub = new Hub(LIMITS);
    assert.deepEqual(hub.counts(T), { online: 0, viewers: 0 });
    hub.accept('anna', 'pc', [], T);
    hub.accept('anna', 'laptop', [], T);
    hub.accept('boris', 'pc', [], T + 30e3);
    recorder(hub, 'anna');
    recorder(hub, 'anna');
    recorder(hub, 'clara');
    assert.deepEqual(hub.counts(T + 30e3), { online: 2, viewers: 3 });
    assert.deepEqual(hub.counts(T + LIMITS.offlineMs + 1), { online: 1, viewers: 3 });
    assert.deepEqual(hub.counts(T + 30e3 + LIMITS.offlineMs + 1), { online: 0, viewers: 3 });
  });
});

describe('Hub: people are kept apart', () => {
  test('a watcher is not called for anything that happens to another person', () => {
    const hub = new Hub(LIMITS);
    const anna = recorder(hub, 'anna');
    hub.accept('boris', 'pc', [agent('boris', 'b1')], T);
    hub.accept('boris', 'laptop', [agent('boris', 'b2')], T + 1);
    recorder(hub, 'boris').unsubscribe!();
    hub.sweep(T + LIMITS.offlineMs + 2);
    hub.forget('boris');
    hub.accept('boris', 'pc', [agent('boris', 'b3')], T + LIMITS.offlineMs + 3);
    hub.sweep(T + LIMITS.keepMs * 2);
    assert.deepEqual(anna.calls, []);
    assert.deepEqual(hub.view('anna', T + LIMITS.keepMs * 2), { agents: [], day: null, weather: null, place: null, collector: { online: false, seenAt: null } });
  });

  test('the same machine id and the same agent ids under two people stay two things', () => {
    const hub = new Hub(LIMITS);
    const anna = recorder(hub, 'anna');
    const boris = recorder(hub, 'boris');
    hub.accept('anna', 'pc', [agent('anna', 'session-1')], T);
    hub.accept('boris', 'pc', [agent('boris', 'session-1')], T + 1);
    assert.deepEqual(hub.view('anna', T + 2).agents, [agent('anna', 'session-1')]);
    assert.deepEqual(hub.view('boris', T + 2).agents, [agent('boris', 'session-1')]);
    assert.deepEqual(anna.calls.map(view => view.agents), [[agent('anna', 'session-1')]]);
    assert.deepEqual(boris.calls.map(view => view.agents), [[agent('boris', 'session-1')]]);
    hub.forget('anna');
    assert.deepEqual(hub.view('boris', T + 3).agents, [agent('boris', 'session-1')]);
  });

  test('ids that look alike, or are named like members of Object.prototype, are different people', () => {
    const people = ['1', '01', '1 ', ' 1', '1.0', '１', '__proto__', 'constructor', 'toString', 'hasOwnProperty', 'valueOf', ''];
    const hub = new Hub({ ...LIMITS, maxMachinesPerUser: 2 });
    const watchers = new Map(people.map(userId => [userId, recorder(hub, userId)]));
    people.forEach((userId, index) => {
      hub.accept(userId, '__proto__', [agent(userId, 'session-1')], T + index);
      hub.accept(userId, 'constructor', [agent(userId, 'session-2')], T + index);
    });
    hub.sweep(T + LIMITS.offlineMs + people.length);
    for (const userId of people) {
      const view = hub.view(userId, T + people.length);
      assert.deepEqual(view.agents, [agent(userId, 'session-1'), agent(userId, 'session-2')], `the town of ${JSON.stringify(userId)}`);
      const { calls } = watchers.get(userId)!;
      assert.equal(calls.length, 3, `calls of the watcher of ${JSON.stringify(userId)}`);
      for (const call of calls) for (const item of call.agents as Stand[]) assert.equal(item.owner, userId);
    }
    assert.equal(({} as Record<string, unknown>).agents, undefined);
    assert.equal(({} as Record<string, unknown>).machines, undefined);
    assert.equal(({} as Record<string, unknown>).viewers, undefined);
  });

  /**
   * A long random run of everything the hub can do, for several people at once, checked against
   * a plain model: who is told, with what, and what every town shows afterwards.
   */
  for (const seed of [1, 20261119, 987654321]) {
    test(`random order of accept / watch / unsubscribe / sweep / forget (seed ${seed})`, () => {
      const limits = { offlineMs: 60, keepMs: 240, maxViewersPerUser: 3, maxMachinesPerUser: 2 };
      const people = ['1001', '1002', '1003', '__proto__', 'constructor'];
      const machines = ['pc', 'laptop', 'server'];

      let state = seed >>> 0;
      const random = () => {
        state = (state + 0x6d2b79f5) >>> 0;
        let mixed = state;
        mixed = Math.imul(mixed ^ (mixed >>> 15), mixed | 1);
        mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61);
        return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
      };
      const pick = <Item>(list: Item[]) => list[Math.floor(random() * list.length)];

      const hub = new Hub(limits);
      let now = T;

      // the model: what every person's town must show, and what their watchers were last told
      const stored = new Map<string, Map<string, Stored>>(people.map(userId => [userId, new Map()]));
      const announcedOnline = new Map<string, boolean>(people.map(userId => [userId, false]));
      const watchers: Watcher[] = [];
      const activeOf = (userId: string | null) => watchers.filter(watcher => watcher.userId === userId && watcher.active);

      const expectedView = (userId: string) => {
        const reports = [...stored.get(userId)!.values()];
        const seenAt = reports.length ? Math.max(...reports.map(report => report.receivedAt)) : null;
        // a session that several machines report is shown once, from the report that arrived last
        const newestFirst = [...reports].sort((a, b) => b.receivedAt - a.receivedAt);
        const taken = new Set<string>();
        const agents: Stand[] = [];
        for (const report of newestFirst) {
          for (const item of report.agents) {
            if (taken.has(item.id)) continue;
            taken.add(item.id);
            agents.push(item);
          }
        }
        return {
          agents,
          day: null, weather: null, place: null, collector: { online: seenAt !== null && now - seenAt <= limits.offlineMs, seenAt },
        };
      };
      const sorted = (view: View) => ({ ...view, agents: [...view.agents as Stand[]].sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0)) });

      const subscribe = (userId: string) => {
        const watcher: Watcher = { userId, active: true, calls: 0, last: null, unsubscribe: null as (() => void) | null };
        const hadPlace = activeOf(userId).length < limits.maxViewersPerUser;
        watchers.push(watcher);
        watcher.unsubscribe = hub.watch(userId, view => {
          assert.ok(watcher.active, `a watcher of ${userId} was called although it is not subscribed`);
          for (const item of view.agents as Stand[]) assert.equal(item.owner, userId, `a watcher of ${userId} was shown an agent of ${item.owner}`);
          watcher.calls++;
          watcher.last = view;
        });
        if (hadPlace) {
          assert.equal(typeof watcher.unsubscribe, 'function');
        } else {
          assert.equal(watcher.unsubscribe, null, 'the viewer cap');
          watcher.active = false;
        }
      };

      let serial = 0;
      const steps = 6000;
      const seen = { accept: 0, flip: 0, dropped: 0, forget: 0, refused: 0 };
      for (let step = 0; step < steps; step++) {
        now += 1 + Math.floor(random() * 40);
        const callsBefore = new Map<Watcher, number>(watchers.map(watcher => [watcher, watcher.calls]));
        const newCalls = (watcher: Watcher): number => watcher.calls - (callsBefore.get(watcher) || 0);
        const toldOnce = (userId: string | null) => {
          for (const watcher of watchers) {
            const expected = watcher.active && watcher.userId === userId ? 1 : 0;
            assert.equal(newCalls(watcher), expected, `step ${step}: calls of a watcher of ${watcher.userId} after an event of ${userId}`);
            if (expected) assert.deepEqual(sorted(watcher.last!), sorted(expectedView(userId!)), `step ${step}: what a watcher of ${userId} was shown`);
          }
        };

        const dice = random();
        const userId = pick(people);
        if (dice < 0.34) {
          const machineId = pick(machines);
          const agents = Array.from({ length: Math.floor(random() * 4) }, (_, index) => ({
            id: `session-${index}`, owner: userId, role: 'main', key: `${userId}/${machineId}/${index}/${serial++}`,
          } as Stand));
          hub.accept(userId, machineId, agents, now);
          const reports = stored.get(userId)!;
          reports.set(machineId, { agents, receivedAt: now });
          while (reports.size > limits.maxMachinesPerUser) {
            const oldest = [...reports].reduce((a, b) => (b[1].receivedAt < a[1].receivedAt ? b : a));
            reports.delete(oldest[0]);
          }
          announcedOnline.set(userId, true);
          toldOnce(userId);
          seen.accept++;
        } else if (dice < 0.5) {
          subscribe(userId);
          if (!watchers[watchers.length - 1].active) seen.refused++;
          toldOnce(null);
        } else if (dice < 0.62) {
          const active = watchers.filter(watcher => watcher.active);
          if (active.length) {
            const leaving = pick(active);
            leaving.unsubscribe!();
            leaving.active = false;
            if (random() < 0.3) leaving.unsubscribe!();
          }
          toldOnce(null);
        } else if (dice < 0.9) {
          const dropped = new Set<string>();
          for (const [owner, reports] of stored) {
            for (const [machineId, report] of reports) {
              if (now - report.receivedAt > limits.keepMs) {
                reports.delete(machineId);
                dropped.add(owner);
              }
            }
          }
          hub.sweep(now);
          for (const owner of people) {
            const online = expectedView(owner).collector.online;
            const flipped = online !== announcedOnline.get(owner);
            announcedOnline.set(owner, online);
            if (flipped) seen.flip++;
            if (dropped.has(owner)) seen.dropped++;
            for (const watcher of activeOf(owner)) {
              const calls = newCalls(watcher);
              if (flipped) assert.equal(calls, 1, `step ${step}: a watcher of ${owner} is told once that the computer went quiet`);
              else if (!dropped.has(owner)) assert.equal(calls, 0, `step ${step}: nothing changed for ${owner}`);
              else assert.ok(calls <= 1, `step ${step}: at most one call per sweep`);
              if (calls) assert.deepEqual(sorted(watcher.last!), sorted(expectedView(owner)), `step ${step}: what a watcher of ${owner} was shown by the sweep`);
            }
          }
          for (const watcher of watchers) if (!watcher.active) assert.equal(newCalls(watcher), 0);
        } else if (dice < 0.94) {
          const hadWatchers = activeOf(userId).length > 0;
          hub.forget(userId);
          stored.get(userId)!.clear();
          announcedOnline.set(userId, false);
          if (hadWatchers) toldOnce(userId);
          else toldOnce(null);
          seen.forget++;
        }

        for (const owner of people) {
          assert.deepEqual(sorted(hub.view(owner, now)), sorted(expectedView(owner)), `step ${step}: the town of ${owner}`);
          assert.equal(hub.isWatched(owner), activeOf(owner).length > 0, `step ${step}: isWatched(${owner})`);
        }
        const reported = new Map(hub.reports(now));
        for (const [owner, view] of reported) {
          for (const item of view.agents as Stand[]) assert.equal(item.owner, owner, `step ${step}: reports() mixed people up`);
        }
        for (const owner of people) {
          if (stored.get(owner)!.size) assert.ok(reported.has(owner), `step ${step}: reports() misses ${owner}`);
        }
        assert.deepEqual(hub.counts(now), {
          online: people.filter(owner => expectedView(owner).collector.online).length,
          viewers: watchers.filter(watcher => watcher.active).length,
        }, `step ${step}: counts`);
      }

      // the run must have gone through every kind of event, or it proves little
      for (const [what, times] of Object.entries(seen)) assert.ok(times > 20, `${what} happened ${times} times`);
    });
  }
});
