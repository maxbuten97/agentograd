// The machine being switched on (public/js/ui/boot.ts, and how main.ts shows it): for a moment its
// own screen, then the town. The page is the real one, run on a stand-in (testkit/page.ts): what is
// checked is what a person would read on the screen, and when.

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { standInPage } from '../testkit/page.ts';

describe('the machine is switched on: for a moment its own screen, then the town', () => {
  const { open, read, Canvas } = standInPage();

  const NAME = 'АГЕНТОГРАД';
  const WHAT = 'ГОРОДОК АГЕНТОВ';
  /** What is written on the screen, each text once whatever its colours: "<text>@<how many times larger than the font>". */
  type Page = Awaited<ReturnType<typeof open>>;
  const written = (page: Page) => [...new Set(page.texts().map(entry => `${entry.text}@${entry.scale}`))].sort();
  const large = (text: string) => `${read(text)}@4`;
  const small = (text: string) => `${read(text)}@1`;
  /** Whether the town is on the screen: its buttons are. (Two that are not lit: the stand-in canvas takes black ink for an outline.) */
  const town = (page: Page) => page.has('ДЕМО') && page.has('ИТОГИ');

  test('the 16-bit machine: a screen that warms up, the name of the town in large letters, what the town is; then the town', async () => {
    // (a picture every tenth of a second: after `run(n)` the last one is n - 0.1 seconds after the machine was switched on)
    const page = await open({ firstLoad: true, settle: 0 });
    page.run(0.4);
    assert.deepEqual(written(page), [], 'the screen warms up: nothing is written yet');
    page.run(0.4);
    assert.deepEqual(written(page), [large(NAME)], 'the name, four times the size of the font');
    assert.equal(town(page), false);
    page.run(1);
    assert.deepEqual(written(page), [large(NAME), small(WHAT)].sort());
    const [name] = page.texts().filter(entry => entry.scale === 4);
    const under = page.texts().find(entry => entry.scale === 1)!;
    assert.ok(Math.abs((name.x + name.right) / 2 - page.width / 2) <= 2 && Math.abs((under.x + under.right) / 2 - page.width / 2) <= 2, 'both in the middle of the screen');
    assert.ok(under.y > name.y + 7 * 4, 'the one under the other');
    page.run(0.8);
    assert.equal(town(page), false, 'still its own screen, 2.5 seconds on');
    page.run(0.2);
    assert.equal(town(page), true, 'and then the town');
    assert.equal(written(page).includes(large(NAME)), false);
    assert.deepEqual(page.visit(), { 'agentograd.booted': '1' }, 'the visit remembers that its machine is on');
  });

  test('the 8-bit machine does it its own way: the name is typed a letter at a time, and "СТАРТ" blinks under it', async () => {
    const page = await open({ firstLoad: true, settle: 0, prefs: { styleId: 'dendy' } });
    page.run(0.3);
    assert.deepEqual(written(page), [], 'a black screen and a block that waits');
    const typed = [];
    for (let i = 0; i < 9; i++) {
      page.run(0.1);
      typed.push(written(page));
    }
    assert.deepEqual(typed, ['А', 'АГ', 'АГЕ', 'АГЕН', 'АГЕНТ', 'АГЕНТО', 'АГЕНТОГ', 'АГЕНТОГР', 'АГЕНТОГРАД'].map(text => [large(text)]), 'a letter or so every tenth of a second');
    page.run(0.6);
    assert.deepEqual(written(page), [large(NAME), small(WHAT), small('► СТАРТ')].sort());
    page.run(0.1);
    assert.deepEqual(written(page), [large(NAME), small(WHAT)].sort(), '"СТАРТ" blinks');
    assert.equal(town(page), false);
    page.run(0.6);
    assert.equal(town(page), true, 'the town, 2.4 seconds on');
  });

  test('a key or a press of the pointer gets on with it, and does nothing else', async () => {
    // (where the button of the help window is, on a town that is on already)
    const seen = await open();
    const help = seen.texts().find(entry => entry.text === read('?') && entry.y < 20);
    assert.ok(help, 'the button of the help window');

    const byKey = await open({ firstLoad: true, settle: 0.5 });
    assert.equal(town(byKey), false);
    byKey.press('KeyH');
    assert.equal(town(byKey), true, 'the town at once');
    assert.equal(byKey.has('КАК ЭТО РАБОТАЕТ'), false, 'and the key did not open the help window as well');
    byKey.press('KeyH');
    assert.equal(byKey.has('КАК ЭТО РАБОТАЕТ'), true, 'the next one does');

    // A press: on a place of the town that answers to one (the room that keeps the records of the
    // day opens the day's totals). Where that is on the screen is found on the town that is on.
    let room = null;
    for (let y = 24; y < seen.height - 60 && !room; y += 12) {
      for (let x = 6; x < seen.width && !room; x += 12) {
        seen.click(x, y);
        if (seen.has('ИТОГИ ДНЯ')) room = { x, y };
      }
    }
    assert.ok(room, 'a place of the town that opens the totals of the day when it is pressed');

    const byPress = await open({ firstLoad: true, settle: 0.5 });
    byPress.click(room.x, room.y);
    assert.equal(town(byPress), true);
    assert.equal(byPress.has('ИТОГИ ДНЯ'), false, 'the press did not reach the place under it');
    byPress.click(room.x, room.y);
    assert.equal(byPress.has('ИТОГИ ДНЯ'), true, 'the next one does');
  });

  test('once a visit, and only where it is welcome: not on a page loaded anew, not in Telegram, not for whoever asked for less motion', async () => {
    const again = await open({ settle: 0.3 });
    assert.equal(written(again).includes(large(NAME)), false, 'loaded anew: the machine is on already');

    const telegram = await open({ firstLoad: true, telegram: true, settle: 0 });
    telegram.run(1);
    assert.equal(written(telegram).includes(large(NAME)), false, 'in Telegram the town is opened for a glance');
    assert.deepEqual(telegram.visit(), {}, 'and nothing is remembered of it');

    const calm = await open({ firstLoad: true, calm: true, settle: 0 });
    calm.run(1);
    assert.equal(written(calm).includes(large(NAME)), false, 'less motion was asked for');
    assert.deepEqual(calm.visit(), {});

    // a browser that lets a page remember nothing: every load is a first one
    const forgetful = await open({ firstLoad: true, forgetful: true, settle: 0 });
    forgetful.run(1);
    assert.deepEqual(written(forgetful), [large(NAME)]);
  });

  test('every machine has its own way, and they are two different pictures', async () => {
    const { bootOf } = await import('../public/js/ui/boot.ts');
    const { MACHINES } = await import('../public/js/gfx/machines.ts');
    /** What a machine writes on a screen of 400 by 282, `t` seconds after it was switched on. */
    const writes = (machine: Parameters<typeof bootOf>[0], t: number) => {
      const canvas = new Canvas();
      canvas.width = 400;
      canvas.height = 282;
      bootOf(machine).paint(canvas.getContext(), 400, 282, t);
      return canvas.glyphs.length;
    };
    for (const machine of Object.values(MACHINES)) {
      const boot = bootOf(machine);
      assert.ok(boot && typeof boot.paint === 'function', machine.id);
      assert.ok(boot.seconds >= 1.5 && boot.seconds <= 3, `${machine.id}: long enough to be seen, short enough not to be waited for`);
      assert.equal(writes(machine, 0), 0, `${machine.id}: nothing is written at the very start`);
      assert.ok(writes(machine, boot.seconds - 0.2) > 0, machine.id);
    }
    assert.notEqual(bootOf(MACHINES.sega), bootOf(MACHINES.dendy));
    assert.notEqual(writes(MACHINES.sega, 0.7), writes(MACHINES.dendy, 0.7), 'half-way through, one has all of the name and the other a part of it');

    // a narrow screen: the name is as large as there is room for, and stays inside
    for (const machine of Object.values(MACHINES)) {
      const canvas = new Canvas();
      canvas.width = 180;
      canvas.height = 280;
      bootOf(machine).paint(canvas.getContext(), 180, 280, 1.2);
      const scales = new Set(canvas.glyphs.map(glyph => glyph.scale));
      assert.deepEqual([...scales], [2], `${machine.id}: twice the font on the narrowest screen`);
      assert.ok(canvas.glyphs.every(glyph => glyph.x >= 0 && glyph.x + glyph.w <= 180), `${machine.id}: inside the screen`);
    }
  });
});
