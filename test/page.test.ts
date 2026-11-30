// The page itself: public/js/main.ts with everything it draws, run without a browser on a stand-in
// page. Its canvas paints nothing but remembers every piece of text drawn on it, so what is checked
// here is what a person would read on the screen: the clock of the town with its city and the
// degrees beside it, the word about the weather at the roadside, the help window.
//
// The clock is moved by hand, the stream of states is fed by the test, and nothing leaves this
// computer: the page's `fetch` is a function of the test.

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { standInPage, START } from '../testkit/page.ts';
import type { StreamState } from '../types/stream.ts';
import type { Sheet } from '../types/facts.ts';

const SKY_WORDS = ['ЯСНО', 'ОБЛАЧНО', 'ПАСМУРНО', 'ТУМАН', 'ДОЖДИК', 'ДОЖДЬ', 'ЛИВЕНЬ', 'СНЕЖОК', 'СНЕГ', 'СНЕГОПАД', 'ГРОЗА'];

describe('the page, as a person reads it', () => {
  const { open, read, Canvas, font, clockThere, clockHere, AHEAD, agent, overcast } = standInPage();

  type Page = Awaited<ReturnType<typeof open>>;

  const TOP = 5;
  const UNDER = 17;
  /** A window wide enough for the clock, a city and the degrees to stand beside the buttons: 450 game pixels. */
  const WIDE: [number, number, number] = [900, 564, 1];
  const BUTTONS = ['КАМЕРА', 'CRT', 'ЧАС:АВТО', 'СЕГА', 'ЗВУК', 'ИТОГИ', 'ДЕМО', '⚙', '?'];

  test('the stand-in canvas reads back what the font writes', () => {
    const canvas = new Canvas();
    canvas.width = 300;
    canvas.height = 40;
    const ctx = canvas.getContext();
    const { drawText } = font();
    drawText(ctx, 'ПН 21:45', 4, 5, '#ffffff', { outline: '#000024' });
    drawText(ctx, '(Томск)', 60, 5, '#b6b6db');
    drawText(ctx, '−12°', 110, 17, '#92ffff');
    const glyphs = canvas.glyphs.length;
    assert.equal(glyphs, 8 * 9 + 7 + 4, 'an outlined text is drawn nine times');
    assert.equal(read('CRT').length, 3);
    assert.notEqual(read('CRT'), 'CRT', 'a letter that looks the same in two alphabets is one glyph, read as one of them');
    assert.equal(read('пасмурно'), read('ПАСМУРНО'), 'there is no lower case');
    assert.equal(read('−12°'), read('-12°'));
  });

  test('beside the buttons: the day and the time of the city, its name in brackets, the degrees; the weather is a word at the roadside', async () => {
    const page = await open({ window: WIDE });
    await page.tell({ agents: [agent('s1')], day: null, weather: overcast(AHEAD), place: 'Томск' });
    assert.deepEqual([page.width, page.height], [450, 282]);

    const there = clockThere(AHEAD);
    assert.notEqual(there, clockHere(), 'the test would prove nothing if the two clocks agreed');
    assert.deepEqual(page.row(TOP), [there, '(Томск)', '+3°', ...BUTTONS].map(read), 'the clock, the city, the degrees, then the buttons: and no button for the weather');
    assert.ok(page.has('ПАСМУРНО', { x: 4, y: page.height - 48 - 30 + 8 }), 'the word about the sky stands at the left, on the roadway');
    for (const word of SKY_WORDS) assert.equal(page.has(word, { y: TOP }), false, `${word} among the buttons`);
    assert.ok(page.lines().includes('погода (томск): +3° пасмурно'), page.lines().join(' | '));

    // the weather is told, not chosen: neither the old key nor a click on the word does anything
    // (what is looked at: the top row, the words about the sky, and whether a window has opened)
    const seen = () => ({ top: page.row(TOP), sky: SKY_WORDS.filter(word => page.has(word)), help: page.has('КАК ЭТО РАБОТАЕТ'), totals: page.has('ИТОГИ ДНЯ') });
    const before = seen();
    assert.deepEqual(before.sky, ['ПАСМУРНО']);
    page.press('KeyW');
    assert.deepEqual(seen(), before, 'the key W changed what is on the screen');
    page.click(20, page.height - 48 - 30 + 11);
    assert.deepEqual(seen(), before, 'a click on the word about the weather changed what is on the screen');
    assert.ok(page.has('ПАСМУРНО', { x: 4 }));
    // (and the page does answer to keys and clicks: the help opens by its key and shuts by a click)
    page.press('KeyH');
    assert.ok(page.has('КАК ЭТО РАБОТАЕТ'));
    page.click(20, page.height - 48 - 30 + 11);
    assert.equal(page.has('КАК ЭТО РАБОТАЕТ'), false);

    // the clock goes on, on the city's time
    page.run(60);
    assert.equal(page.row(TOP)[0], read(clockThere(AHEAD)));
    assert.notEqual(clockThere(AHEAD), there);
  });

  test('a window of the usual size has room for the whole line beside the buttons', async () => {
    const page = await open();
    await page.tell({ agents: [agent('s1')], day: null, weather: overcast(AHEAD), place: 'Томск' });
    assert.deepEqual([page.width, page.height], [400, 282]);
    assert.deepEqual([page.row(TOP), page.row(UNDER)], [[clockThere(AHEAD), '(Томск)', '+3°', ...BUTTONS].map(read), []]);
  });

  test('in a window too narrow for the line beside the buttons, the line has a row of its own under them', async () => {
    const page = await open({ window: [760, 564, 1] });
    await page.tell({ agents: [agent('s1')], day: null, weather: overcast(AHEAD), place: 'Томск' });
    assert.deepEqual([page.width, page.height], [380, 282]);
    assert.deepEqual([page.row(TOP), page.row(UNDER)], [BUTTONS.map(read), [clockThere(AHEAD), '(Томск)', '+3°'].map(read)]);
    // (a line that is short enough stands beside them here as well)
    await page.tell({ agents: [agent('s1')], day: null, weather: overcast(AHEAD) });
    assert.deepEqual([page.row(TOP), page.row(UNDER)], [[clockThere(AHEAD), '+3°', ...BUTTONS].map(read), []]);
  });

  test('the name of the city stands beside its own clock only: beside the clock of the device there is no name', async () => {
    const page = await open({ window: WIDE });
    // a report that does not say how the clock of the place stands: the device's clock, and no name beside it
    await page.tell({ agents: [], day: null, weather: overcast(null), place: 'Томск' });
    assert.deepEqual(page.row(TOP), [clockHere(), '+3°', ...BUTTONS].map(read));
    assert.ok(page.has('ПАСМУРНО', { x: 4 }));

    // a place without any weather (the service is silent): the device's clock alone, and nothing about the sky
    await page.tell({ agents: [], day: null, weather: null, place: 'Томск' });
    assert.deepEqual(page.row(TOP), [clockHere(), ...BUTTONS].map(read));
    assert.deepEqual(SKY_WORDS.filter(word => page.has(word)), []);
    assert.deepEqual(page.lines().filter(line => line.startsWith('погода')), []);

    // a weather left behind by a stream that stopped hours ago is no weather
    await page.tell({ agents: [], day: null, weather: { ...overcast(AHEAD), at: START - 4 * 3600e3 }, place: 'Томск' });
    assert.deepEqual(page.row(TOP), [clockHere(), ...BUTTONS].map(read));

    // a weather whose city is not told (a collector without --show-city): the city's clock and its degrees, no name
    await page.tell({ agents: [], day: null, weather: overcast(AHEAD) });
    assert.deepEqual(page.row(TOP), [clockThere(AHEAD), '+3°', ...BUTTONS].map(read));
    for (const odd of [5, { name: 'Томск' }, '', ['Томск']]) {
      await page.tell({ agents: [], day: null, weather: overcast(AHEAD), place: odd as never });
      assert.deepEqual(page.row(TOP), [clockThere(AHEAD), '+3°', ...BUTTONS].map(read), JSON.stringify(odd));
    }

    // where the sun does not rise today the city has its clock, and its name, all the same
    await page.tell({ agents: [], day: null, weather: { ...overcast(AHEAD), sun: null }, place: 'Норильск' });
    assert.deepEqual(page.row(TOP), [clockThere(AHEAD), '(Норильск)', '+3°', ...BUTTONS].map(read));
  });

  test('on a phone the line has a row of its own under the buttons', async () => {
    const page = await open({ telegram: true, touch: true, window: [375, 812, 2] });
    await page.tell({ agents: [agent('s1')], day: null, weather: overcast(AHEAD), place: 'Томск', collector: { online: true, seenAt: START }, settings: { notify: false, botCanWrite: false } });
    assert.ok(page.width < 200, `the view is ${page.width} game pixels wide`);
    assert.deepEqual(page.row(UNDER), [clockThere(AHEAD), '(Томск)', '+3°'].map(read));
    const buttons = page.row(TOP);
    assert.ok(buttons.includes(read('?')) && buttons.includes(read('ПК')) && !buttons.includes(read(clockThere(AHEAD))), buttons.join(' '));
    assert.ok(page.has('ПАСМУРНО', { x: 4, y: page.height - 48 - 30 + 8 }));
    for (const entry of page.texts().filter(text => text.y === UNDER)) assert.ok(entry.right < page.width, `${entry.text} runs off the screen`);
  });

  /**
   * The lines of the open help window, with where each ends. (The window is the last thing drawn
   * in a picture: its texts are those from its heading on.)
   */
  function helpOf(page: Page) {
    const texts = page.texts();
    const from = texts.findIndex(entry => entry.text === read('КАК ЭТО РАБОТАЕТ'));
    assert.ok(from >= 0, 'the help window is not open');
    const lines = texts.slice(from);
    return { left: lines[0].x - 7, lines, text: lines.map(entry => entry.text).join(' ') };
  }

  test('the help window says whose weather it is and how to change that, and cuts nothing short: long lines are broken', async () => {
    for (const [place, how] of [['Томск', {}], ['Петропавловск-Камчатский', {}], ['Ростов-на-Дону', { telegram: true, touch: true, window: [375, 812, 2] }], [null, { telegram: true, touch: true, window: [375, 812, 2] }], [null, {}]] as Array<[string | null, NonNullable<Parameters<typeof open>[0]>]>) {
      const page = await open(how);
      const also = how!.telegram ? { collector: { online: true, seenAt: START }, settings: { notify: false, botCanWrite: false } } : {};
      await page.tell({ agents: [agent('s1')], day: null, weather: overcast(AHEAD), place, ...also });
      page.press('KeyH');
      const help = helpOf(page);
      const label = `${place || 'no city told'}, ${how!.telegram ? 'a phone in Telegram' : 'this computer'}`;
      const width = Math.min(page.width - 8, 300);
      for (const line of help.lines) {
        assert.ok(!line.text.includes(read('…')), `${label}: cut short: ${line.text}`);
        assert.ok(line.right <= help.left + width - 6, `${label}: «${line.text}» runs out of the window`);
      }
      assert.ok(help.text.includes(read('(OPEN-METEO.COM)')), `${label}: ${help.text}`);
      if (place) assert.ok(help.text.replace(/\s/g, '').includes(read(place).replace(/\s/g, '')), `${label}: the city is named`);
      // where the city is said: on this computer, in the settings the cog-wheel opens; for a town in Telegram, to the collector
      const where = how!.telegram ? 'СБОРЩИК С --CITY ГОРОД' : 'КНОПКА ⚙ ВВЕРХУ';
      const advice = place || !how!.telegram ? where : '--SHOW-CITY';
      assert.ok(help.text.includes(read(advice)), `${label}: ${advice} is not in: ${help.text}`);
      assert.equal(help.text.includes(read('NODE SERVER.JS')), false, `${label}: nobody is sent to a command line for the city of this computer`);
      assert.equal(help.text.includes(read('W ПОГОДА')), false, 'no key picks the weather');
      if (!how!.touch) assert.ok(help.text.includes(read('P НАСТРОЙКИ')), `${label}: the key of the window is named`);

      // without any weather the window says how to get one, whole
      await page.tell({ agents: [agent('s1')], day: null, weather: null, place, ...also });
      const none = helpOf(page);
      for (const line of none.lines) assert.ok(!line.text.includes(read('…')) && line.right <= none.left + width - 6, `${label}, no weather: ${line.text}`);
      assert.ok(none.text.includes(read('ПОГОДА НЕ ИЗВЕСТНА')) && none.text.includes(read(where)), `${label}: ${none.text}`);
      page.press('KeyH');
      assert.equal(page.has('КАК ЭТО РАБОТАЕТ'), false);
    }
  });

  test('when the town\'s program stops answering, that is said over whoever was there, with how to start it: and no longer once it answers', async () => {
    const NOTICE = ['ГОРОДОК НЕ ЗАПУЩЕН', 'ОТКРОЙТЕ ЯРЛЫК «АГЕНТОГРАД»', 'ИЛИ: NODE KEEPER.JS START'];
    const said = (page: Page) => NOTICE.filter(line => page.has(line));
    /** how many residents a screen reader is told of (the line about the weather is none) */
    const residents = (page: Page) => page.lines().filter(line => !line.startsWith('погода')).length;
    /** whether the small note beside the clock is shown at some moment of a second (it blinks) */
    const noted = async (page: Page) => {
      for (let i = 0; i < 10; i++) {
        await page.pass(0.1);
        if (page.has('НЕТ СВЯЗИ', { y: TOP })) return true;
      }
      return false;
    };
    // The small note stands after the clock, where it has room: the name of the town, which is only an
    // ornament, gives way to it (a window of the middle width has room for one of the two). Where the
    // city and the degrees leave it no room either, the notice is all that is said.
    const air = { weather: overcast(AHEAD), place: 'Томск' };
    for (const [label, window, more, room] of [['a wide window', [1100, 564, 1], {}, true], ['a window of the middle width', [860, 564, 1], {}, true], ['a narrow window', [800, 564, 1], {}, true], ['a window whose line is full', [860, 564, 1], air, false]] as Array<[string, [number, number, number], Partial<StreamState>, boolean]>) {
      const page = await open({ window });
      await page.tell({ agents: [agent('s1')], day: null, ...more });
      assert.equal(residents(page), 1, `${label}: one resident`);
      assert.deepEqual(said(page), [], label);
      assert.equal(await noted(page), false, label);

      await page.cut();
      assert.equal(await noted(page), room, `${label}: the note beside the clock is there at once, where it has room`);
      await page.pass(2);
      assert.deepEqual(said(page), [], `${label}: a program that is being started again is back within a moment: its town is not covered for that`);
      await page.pass(2);
      assert.deepEqual(said(page), NOTICE, `${label}: after four seconds of silence it is said in the middle of the town`);
      assert.equal(residents(page), 1, `${label}: whoever was there is still seen: the notice says they are of the past`);
      assert.ok(page.warnings().some(text => text.includes('stream interrupted')), `${label}: the page asked again, and was not answered`);
      // the windows a person opens are not covered by it
      page.press('KeyH');
      assert.ok(page.has('КАК ЭТО РАБОТАЕТ'), label);
      assert.deepEqual(said(page), [], label);
      page.press('KeyH');

      page.back();
      await page.pass(16); // the page asks again after a pause that grows with every refusal, up to fifteen seconds
      await page.tell({ agents: [agent('s1'), agent('s2')], day: null });
      assert.deepEqual(said(page), [], `${label}: the program answers again: nothing is said any more`);
      assert.equal(await noted(page), false, label);
      assert.equal(residents(page), 2, `${label}: and the town is of now again`);
    }
  });

  test('the name of the town is an ornament: where there is room for it or for the note about the connection, it is the note that stands there', async () => {
    const page = await open({ window: [860, 564, 1] });
    await page.tell({ agents: [agent('s1')], day: null });
    assert.ok(page.has('АГЕНТОГРАД', { y: TOP }), 'with nothing to say, the name of the town stands before the clock');
    await page.cut();
    let noted = false;
    for (let i = 0; i < 12; i++) {
      await page.pass(0.1);
      // (the note blinks; the name does not come back between its blinks)
      assert.equal(page.has('АГЕНТОГРАД', { y: TOP }), false, 'the name of the town has given way');
      noted = noted || page.has('НЕТ СВЯЗИ', { y: TOP });
    }
    assert.ok(noted, 'and the note is there');
    page.back();
    await page.pass(16);
    await page.tell({ agents: [agent('s1')], day: null });
    assert.ok(page.has('АГЕНТОГРАД', { y: TOP }), 'the town answers again: its name is back');
    // (the note of the demo is a note like that one)
    const demo = await open({ window: [860, 564, 1], demo: true });
    demo.run(3);
    let said = false;
    for (let i = 0; i < 12; i++) {
      demo.run(0.1);
      assert.equal(demo.has('АГЕНТОГРАД', { y: TOP }), false);
      said = said || demo.has('ДЕМО', { y: TOP, x: demo.texts().find(entry => entry.text === read('ДЕМО') && entry.y === TOP && entry.x < 140)?.x });
    }
    assert.ok(said, 'the demo says that it is one');
  });

  test('an empty town whose program does not answer says so at once', async () => {
    const page = await open();
    await page.cut();
    await page.pass(1);
    assert.ok(page.has('ГОРОДОК НЕ ЗАПУЩЕН') && page.has('ИЛИ: NODE KEEPER.JS START'));
    // in Telegram the same silence is the relay's, and is put otherwise
    const mini = await open({ telegram: true });
    await mini.cut();
    await mini.pass(1);
    assert.ok(mini.has('НЕТ СВЯЗИ С СЕРВЕРОМ') && mini.has('ПРОВЕРЬТЕ ИНТЕРНЕТ.'));
    assert.equal(mini.has('ГОРОДОК НЕ ЗАПУЩЕН'), false);
  });

  test('the demo has a weather of its own, the clock of the device, and no city', async () => {
    const page = await open({ demo: true });
    page.run(3);
    const row = page.row(TOP);
    assert.equal(row.filter(text => text.startsWith('(')).length, 0, row.join(' '));
    assert.ok(row.includes(read(clockHere())), row.join(' '));
    assert.ok(row.some(text => /^[+-]?\d+°$/.test(text)), `no degrees in: ${row.join(' ')}`);
    assert.equal(SKY_WORDS.filter(word => page.has(word, { x: 4 })).length, 1);
    page.press('KeyH');
    assert.ok(helpOf(page).text.includes(read('В ДЕМО ПОГОДА ВЫДУМАНА')));
  });

  test('the panel counts a finished turn up to the moment it ended, whatever was written to the session afterwards', async () => {
    const page = await open({ window: WIDE });
    // A turn of twelve minutes ended two minutes ago; a minute and a half later the harness handed
    // the idle session a notification of a hook, and that is the last entry of its transcript.
    const ended = START - 2 * 60e3;
    const rested: Sheet = { ...agent('s1'), turnStartedAt: ended - 12 * 60e3, endedAt: ended, lastEventAt: START - 30e3, turn: { calls: 34, failed: 1, files: 5 } };
    await page.tell({ agents: [rested], day: null, weather: overcast(AHEAD) });
    page.run(2);
    const shown = page.texts().map(entry => entry.text);
    assert.ok(shown.some(text => text.includes(read('12 МИН · ДЕЙСТВИЙ: 34'))), shown.join(' | '));
    assert.equal(shown.some(text => text.includes(read('13 МИН'))), false, 'the time after the turn is not counted into it');

    // (a sheet that does not say when the turn ended — of a server of an earlier version — is read as before: up to its last entry)
    await page.tell({ agents: [{ ...rested, endedAt: null }], day: null, weather: overcast(AHEAD) });
    page.run(2);
    assert.ok(page.texts().some(entry => entry.text.includes(read('13 МИН · ДЕЙСТВИЙ: 34'))), page.texts().map(entry => entry.text).join(' | '));
  });
});
