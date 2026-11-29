// What the relay answers a person's page (the Mini App: POST /api/tg/code, /api/tg/settings) when
// the person changes under the request: they remove themself, by /stop in the bot, while the request
// waits for Telegram. End to end: a real relay with its bot, Telegram played by a function.

import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { writeSignIn } from '../relay/telegramAuth.ts';
import { botRelay, removeFolder } from '../testkit/programs.ts';

describe('a request of the Mini App, and a person who leaves while it waits', () => {
  let sandbox: string;
  let relay: Awaited<ReturnType<typeof botRelay>>;

  before(async () => {
    sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'agentograd-miniapp-'));
    relay = await botRelay(sandbox);
  });

  after(async () => {
    if (relay) await relay.end();
    await removeFolder(sandbox);
  });

  /** A request of the person's page, signed in as Telegram signs it. */
  const ask = (pathname: string, body: object) => fetch(`${relay.base}${pathname}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `tma ${writeSignIn({ id: relay.person.id, first_name: 'Кит' }, relay.token, Math.floor(Date.now() / 1000))}` },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(15000),
  });

  test('the command is asked to be sent to the chat, and the person sends /stop before Telegram has taken it: the request ends as one of nobody, not as a fault of the relay', async () => {
    const before = await ask('/api/tg/code', {});
    assert.equal(before.status, 200);
    const { code } = await before.json() as { code: string };
    assert.equal(code, relay.person.code, 'the code the bot named when the person pressed Start');

    // Telegram is slow to take the command; meanwhile the person tells the bot to forget them
    relay.hold('Как подключить компьютер');
    const waiting = ask('/api/tg/code', { send: true });
    assert.ok(await relay.saw(/TELEGRAM-HOLDS/), `the command was never sent:\n${relay.printed()}`);
    relay.write('/stop');
    assert.ok(await relay.told(/данные и код удалены/), `the bot did not answer /stop:\n${relay.printed()}`);
    relay.hold(null);

    const answer = await waiting;
    assert.deepEqual([answer.status, await answer.json()], [401, { error: 'sign-in' }], 'there is nobody to answer for: as to a page that has not signed in');
    assert.doesNotMatch(relay.printed(), /TypeError|\[ретранслятор\]/, 'nothing went wrong in the relay itself');

    // the code that was theirs is nobody's now: a collector that still reports by it is refused
    const report = await fetch(`${relay.base}/api/collector/push`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${code}` },
      body: JSON.stringify({ machine: 'pc-1', sentAt: Date.now(), agents: [], day: null }),
      signal: AbortSignal.timeout(5000),
    });
    assert.equal(report.status, 401);

    // and the page brings the person back with its next request, as on first contact
    const again = await ask('/api/tg/code', {});
    assert.equal(again.status, 200);
    const settings = await ask('/api/tg/settings', { notify: false });
    assert.deepEqual([settings.status, await settings.json()], [200, { notify: false }]);
  });
});
