// The «Подключение» window of the local town, as a person meets it:
//   public/js/ui/setuptext.ts   what it says of how the computer is set up, and which parts it shows
//   public/js/ui/setup.ts       the sheet itself: what it asks of the town, shows, and sends
//   public/js/main.ts           the cog-wheel and the key that open it
//
// No browser, and no town: the sheet is given elements that remember what is made of them, and a
// `fetch` that answers as the town would (what the town really answers: test/setup.test.ts).

import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { SWITCH } from '../server/letterText.ts';
import { standInPage } from '../testkit/page.ts';
import type { SetupState, SetupTelegram, SetupComputer } from '../types/setup.ts';
import type { FetchOptions } from '../types/fetch.ts';

type Letters = SetupState['sending']['letters'];

/** How the letters to the agents stand where nobody has turned them on. */
const NO_LETTERS: Letters = { wanted: false, on: false, trouble: null, ownWord: false };

/** What the town tells its page of a computer nothing was set up on (server/setup.ts); a town of an older version leaves out what it does not know yet. */
const BARE: SetupState = {
  key: 'the-key-of-the-page-0000',
  trouble: null,
  weather: { mode: 'none', city: null, place: null, by: null, known: false },
  telegram: { token: 'none', trouble: null, bot: null, address: null, link: null, computer: null },
  sending: { detail: 'names', digest: false, showCity: false, letters: NO_LETTERS } as SetupState['sending'],
  programs: { server: 'running', tunnel: 'refused', collector: 'refused' },
};
/** What a test says of how the town stands, over what a bare computer says. */
type Changes = { weather?: Partial<SetupState['weather']>, telegram?: Partial<SetupTelegram>, sending?: Partial<SetupState['sending']>, programs?: SetupState['programs'], trouble?: string | null };
const withState = (changes: Changes): SetupState => ({
  ...BARE,
  ...changes,
  weather: { ...BARE.weather, ...changes.weather },
  telegram: { ...BARE.telegram, ...changes.telegram },
  sending: { ...BARE.sending, ...changes.sending },
});
const TOMSK: SetupState['weather'] = { mode: 'named', city: 'Томск', place: 'Томск, Томская Область, Россия', by: 'city', known: true };
const BOT: NonNullable<SetupTelegram['bot']> = { state: 'polling', username: 'my_town_bot' };
const ANNA: SetupComputer = { where: 'here', person: { name: 'Анна', username: 'anna_k' }, online: true };

describe('what the window says', () => {
  let text: typeof import('../public/js/ui/setuptext.ts');
  before(async () => {
    text = await import('../public/js/ui/setuptext.ts');
  });

  test('of the weather: whose city it is, how it was found, and whether the weather is known', () => {
    const line = (weather: Partial<SetupState['weather']>) => text.weatherLine({ ...BARE.weather, ...weather });
    assert.deepEqual(line(TOMSK), { text: 'Томск, Томская Область, Россия — город назван вами.', tone: 'good' });
    assert.deepEqual(line({ ...TOMSK, known: false }), { text: 'Томск, Томская Область, Россия — город назван вами. Погода пока не получена: open-meteo.com не отвечает.', tone: 'plain' });
    assert.deepEqual(line({ mode: 'named', city: 'Томск' }), { text: 'Ищу город «Томск»…', tone: 'plain' });
    assert.deepEqual(line({ mode: 'auto', place: 'Потсдам, Бранденбург, Германия', by: 'address', known: true }), { text: 'Потсдам, Бранденбург, Германия — город определён сам, по интернет-адресу компьютера.', tone: 'good' });
    assert.deepEqual(line({ mode: 'auto', place: 'Берлин, Германия', by: 'zone', known: true }), { text: 'Берлин, Германия — город определён сам, по часовому поясу.', tone: 'good' });
    assert.deepEqual(line({ mode: 'auto' }), { text: 'Определяю город…', tone: 'plain' });
    assert.deepEqual(line({ mode: 'off' }), { text: 'Погода выключена: ничего и ни у кого не запрашивается.', tone: 'plain' });
    assert.deepEqual(line({ mode: 'none' }), { text: 'По часовому поясу этого компьютера город не определить: назовите его.', tone: 'bad' });
  });

  test('of Telegram: from no bot at all to a bot that works and a computer that is tied', () => {
    const line = (telegram: Partial<SetupTelegram>, programs: SetupState['programs'] = BARE.programs) => text.telegramLine({ ...BARE.telegram, ...telegram }, programs);
    assert.deepEqual(line({}), { text: 'Свой бот не подключён: городок виден только на этом компьютере.', tone: 'plain' });

    // the token is there, and the relay does not answer yet: why, as far as the keeper tells
    const silent = (programs: SetupState['programs']) => line({ token: 'file' }, programs);
    assert.deepEqual(silent({ ...BARE.programs, tunnel: 'running' }), { text: 'Открываю адрес для Telegram и запускаю бота: это занимает до минуты…', tone: 'plain' });
    assert.equal(silent({ ...BARE.programs, tunnel: 'waiting' }).tone, 'bad');
    assert.match(silent({ ...BARE.programs, tunnel: 'waiting' }).text, /не запускается, смотритель пробует снова.*tunnel\.log/);
    assert.match(silent(BARE.programs).text, /не принимает свои настройки.*tunnel\.log/);
    assert.match(silent({ server: 'running' }).text, /^Смотритель запущен без Telegram-части/);
    assert.match(silent(null).text, /^Токен сохранён, но Telegram-часть не запущена/);
    assert.deepEqual(silent({ ...BARE.programs, tunnel: 'stopped' }), { text: 'Telegram-часть остановлена.', tone: 'bad' });
    for (const programs of [BARE.programs, { server: 'running' }, null]) assert.equal(silent(programs).tone, 'bad');

    // the relay answers: how its bot stands
    const running = { ...BARE.programs, tunnel: 'running' };
    assert.deepEqual(line({ token: 'file', bot: { state: 'starting', username: null } }, running), { text: 'Бот запускается…', tone: 'plain' });
    assert.deepEqual(line({ token: 'file', bot: { state: 'retrying', username: null } }, running), { text: 'Нет связи с Telegram: бот пробует снова…', tone: 'plain' });
    // (the same in the middle of its work: by then its name is known, and the tie is not in question)
    assert.deepEqual(line({ token: 'file', bot: { state: 'retrying', username: 'my_town_bot' }, address: 'https://x.lhr.life', computer: ANNA }, running), { text: 'Нет связи с Telegram: бот @my_town_bot пробует снова…', tone: 'plain' });
    assert.deepEqual(line({ token: 'file', bot: { state: 'bad-token', username: null } }, running), { text: 'Telegram не принял токен. Проверьте, что он скопирован целиком, и вставьте его ещё раз.', tone: 'bad' });

    const works: Partial<SetupTelegram> = { token: 'file', bot: BOT, address: 'https://x.lhr.life' };
    assert.deepEqual(line(works, running), { text: 'Бот @my_town_bot работает. Компьютер пока не привязан.', tone: 'plain' });
    assert.deepEqual(line({ ...works, computer: ANNA }, running), { text: 'Бот @my_town_bot работает. Компьютер привязан: Анна (@anna_k). Сборщик на связи.', tone: 'good' });
    assert.deepEqual(line({ ...works, computer: { ...ANNA, online: false } }, running).text, 'Бот @my_town_bot работает. Компьютер привязан: Анна (@anna_k). Сборщик пока не на связи.');
    assert.deepEqual(line({ ...works, address: null, computer: ANNA }, running), { text: 'Бот @my_town_bot работает. Компьютер привязан: Анна (@anna_k). Сборщик на связи. Адрес для Telegram ещё открывается: кнопка «Городок» появится у бота чуть позже.', tone: 'plain' });
    // a person as far as they are known: a name, a nick, both, or neither (a computer that was tied by a command)
    const tied = (person: Extract<SetupComputer, { where: 'here' }>['person']) => line({ ...works, computer: { where: 'here', person, online: null } }, running).text;
    assert.equal(tied({ name: 'Анна', username: null }), 'Бот @my_town_bot работает. Компьютер привязан: Анна.');
    assert.equal(tied({ name: null, username: 'anna_k' }), 'Бот @my_town_bot работает. Компьютер привязан: @anna_k.');
    assert.equal(tied({ name: null, username: null }), 'Бот @my_town_bot работает. Компьютер привязан.');
    assert.equal(tied(null), 'Бот @my_town_bot работает. Компьютер привязан.');
    assert.equal(line({ ...works, bot: { state: 'polling', username: null } }, running).text, 'Бот работает. Компьютер пока не привязан.');

    // a collector that reports to a relay elsewhere, with a bot here or without
    const elsewhere: SetupComputer = { where: 'elsewhere', server: 'https://relay.example' };
    assert.deepEqual(line({ ...works, computer: elsewhere }, running), { text: 'Бот @my_town_bot работает. Сборщик этого компьютера отчитывается другому серверу: https://relay.example.', tone: 'plain' });
    assert.deepEqual(line({ computer: elsewhere }), { text: 'Своего бота нет. Сборщик этого компьютера отчитывается другому серверу: https://relay.example.', tone: 'plain' });

    // what the relay could not run with comes before all else
    assert.deepEqual(line({ token: 'file', trouble: 'PUBLIC_URL должен быть адресом', bot: BOT }, running), { text: 'PUBLIC_URL должен быть адресом', tone: 'bad' });
  });

  test('which of its parts it shows', () => {
    const parts = (telegram: Partial<SetupTelegram>) => text.partsShown(withState({ telegram }));
    assert.deepEqual(parts({}), { botForm: true, botHow: true, tokenHint: '123456789:AAE…', tokenButton: 'Подключить бота', link: null, sending: false, untie: false, telegramOff: false });
    // a bot that works, a computer tied to nobody: the link, and nothing of what the collector sends
    const link = 'https://t.me/my_town_bot?start=word';
    assert.deepEqual(parts({ token: 'file', bot: BOT, link }), { botForm: true, botHow: false, tokenHint: 'сохранён; новый заменит его', tokenButton: 'Заменить токен', link, sending: false, untie: false, telegramOff: true });
    // tied: no link; what the collector sends; and both can be undone
    assert.deepEqual(parts({ token: 'file', bot: BOT, computer: ANNA }), { botForm: true, botHow: false, tokenHint: 'сохранён; новый заменит его', tokenButton: 'Заменить токен', link: null, sending: true, untie: true, telegramOff: true });
    // a collector that reports elsewhere is not this window's to untie
    assert.deepEqual([parts({ computer: { where: 'elsewhere', server: 'https://relay.example' } }).sending, parts({ computer: { where: 'elsewhere', server: 'https://relay.example' } }).untie], [true, false]);
    // a token the environment names: no field for it, and nothing to switch off
    const fromEnvironment = parts({ token: 'environment', bot: BOT });
    assert.deepEqual([fromEnvironment.botForm, fromEnvironment.botHow, fromEnvironment.telegramOff], [false, false, false]);
  });
});

// ---------------------------------------------------------------------------------------------
// The sheet
// ---------------------------------------------------------------------------------------------

/** What the sheet reads of an element and sets on it (and what a test does to it): not a whole element of a page. */
type Part = {
  hidden: boolean, textContent: string, value: string, checked: boolean, className: string, dataset: Record<string, string>, attributes: Record<string, string>,
  href?: string, placeholder?: string, disabled?: boolean,
  classList: { toggle: (name: string, on: boolean) => unknown, has: (name: string) => boolean },
  addEventListener: (type: string, listener: (event: object) => void) => unknown,
  removeAttribute: (name: string) => void,
  happen: (type: string, event?: object) => void,
  querySelector?: (selector: string) => Part,
};

/** An element that remembers what is made of it, and lets a test do to it what a person would. */
function standInElement(about: Partial<Part> = {}) {
  const listeners: Array<[string, (event: object) => void]> = [];
  const classes = new Set<string>();
  const element: Part = {
    hidden: false, textContent: '', value: '', checked: false, className: '', dataset: {}, attributes: {},
    ...about,
    classList: { toggle: (name, on) => (on ? classes.add(name) : classes.delete(name)), has: name => classes.has(name) },
    addEventListener: (type, listener) => listeners.push([type, listener]),
    removeAttribute(name) {
      delete element.attributes[name];
      if (name === 'href') delete element.href;
    },
    /** something happens to it: a click, a change, a key */
    happen(type: string, event = {}) {
      for (const [itsType, listener] of listeners) if (itsType === type) listener({ target: element, ...event });
    },
  };
  return element;
}

/** The sheet of index.html, as far as ui/setup.ts reaches into it. */
function standInSheet() {
  const parts: Record<string, Part> = {};
  const buttons: Record<string, Part> = {};
  const root = standInElement({ hidden: true });
  root.querySelector = selector => {
    const part = /^\[data-part="([\w-]+)"\]$/.exec(selector);
    if (part) return (parts[part[1]] = parts[part[1]] || standInElement());
    const button = /^button\[data-action="([\w-]+)"\]$/.exec(selector);
    if (button) return (buttons[button[1]] = buttons[button[1]] || standInElement({ dataset: { action: button[1] } }));
    throw new Error(`the sheet was asked for something this stand-in does not know: ${selector}`);
  };
  /** A press of the button of an action (the sheet finds the button from where the press lands). */
  const press = (action: string) => root.happen('click', { target: { closest: () => ({ dataset: { action } }) } });
  return { root, part: (name: string) => root.querySelector!(`[data-part="${name}"]`), button: (name: string) => root.querySelector!(`button[data-action="${name}"]`), press };
}

describe('what the window says of the letters to the agents', () => {
  let text: typeof import('../public/js/ui/setuptext.ts');
  before(async () => {
    text = await import('../public/js/ui/setuptext.ts');
  });

  test('nothing while they are off, and nothing while they work: only what is the matter is said', () => {
    assert.equal(text.lettersLine(NO_LETTERS), null);
    assert.equal(text.lettersLine({ wanted: true, on: true, trouble: null }), null);
    assert.equal(text.lettersLine({ wanted: false, on: false, trouble: 'Файл настроек Claude Code не читается.' }), null, 'they are off: what is the matter with the file is not theirs to say');
    assert.deepEqual(text.lettersLine({ wanted: true, on: false, trouble: 'Файл настроек Claude Code не читается.' }), { text: 'Файл настроек Claude Code не читается.', tone: 'bad' });
    assert.deepEqual(text.lettersLine({ wanted: true, on: false, trouble: null }), { text: 'Хуков Агентограда сейчас нет в настройках Claude Code: выключите сообщения и включите снова.', tone: 'bad' });
  });
});

describe('the sheet', () => {
  let SetupSheet: typeof import('../public/js/ui/setup.ts').SetupSheet;
  const replaced = new Map<string, PropertyDescriptor | undefined>();
  /** what the stand-in town answers next, and what it was asked */
  let town: { state: SetupState, asked: Array<{ url: string, method: string, headers: Record<string, string>, body: unknown }>, answers: Array<{ status: number, body: unknown, wait?: Promise<unknown> }>, down: boolean };
  let timers: Array<{ work: () => void, every: number, cleared?: boolean }>;

  const standIn = (name: string, value: unknown) => {
    replaced.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
    Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
  };

  before(async () => {
    standIn('document', { activeElement: null });
    standIn('setInterval', (work: () => void, every: number) => {
      timers.push({ work, every });
      return timers.length;
    });
    standIn('clearInterval', (id: number) => {
      if (timers[id - 1]) timers[id - 1].cleared = true;
    });
    standIn('fetch', async (url: string, options: FetchOptions = {}) => {
      const asked = { url: String(url), method: options.method || 'GET', headers: options.headers || {}, body: options.body ? JSON.parse(options.body) : null };
      town.asked.push(asked);
      if (town.down) throw new TypeError('Failed to fetch');
      const answer = asked.method === 'GET' ? { status: 200, body: town.state } : town.answers.shift() || { status: 200, body: { said: '', ...town.state } };
      if (answer.wait) await answer.wait;
      return { ok: answer.status === 200, status: answer.status, json: async () => answer.body };
    });
    ({ SetupSheet } = await import('../public/js/ui/setup.ts'));
  });

  after(() => {
    for (const [name, descriptor] of replaced) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else delete (globalThis as Record<string, unknown>)[name];
    }
  });

  const settled = async () => {
    for (let i = 0; i < 5; i++) await new Promise(resolve => setImmediate(resolve));
  };

  /** A sheet over a stand-in town that tells `state`. */
  function made(state: SetupState = BARE) {
    town = { state, asked: [], answers: [], down: false };
    timers = [];
    const page = standInSheet();
    // (the stand-in of the window is no element of a browser: it has what the sheet reads and sets, and is handed as one here, the one place it meets the page's code)
    const sheet = new SetupSheet(page.root as unknown as HTMLElement);
    return { ...page, sheet, posts: () => town.asked.filter(asked => asked.method === 'POST') };
  }

  test('opened, it asks the town how things stand and shows it; and asks anew every two seconds until it is shut', async () => {
    const { sheet, root, part, button } = made();
    assert.equal(sheet.isOpen, false);
    assert.deepEqual([town.asked.length, timers.length], [0, 0], 'a shut sheet asks nothing');

    sheet.open();
    assert.deepEqual([sheet.isOpen, root.hidden], [true, false]);
    await settled();
    assert.deepEqual(town.asked.map(asked => [asked.method, asked.url]), [['GET', '/api/setup']]);
    assert.deepEqual([part('weather').textContent, part('weather').className], ['По часовому поясу этого компьютера город не определить: назовите его.', 'status']);
    assert.deepEqual([part('telegram').textContent, part('telegram').className], ['Свой бот не подключён: городок виден только на этом компьютере.', 'status plain']);
    // a computer nothing was set up on: how to get a bot, a field for its token; no link, nothing to undo
    assert.deepEqual([part('bot').hidden, part('bot-how').hidden, part('token').placeholder, button('token').textContent], [false, false, '123456789:AAE…', 'Подключить бота']);
    assert.deepEqual([part('link-step').hidden, part('sending').hidden, part('untie').hidden, part('telegram-off').hidden], [true, true, true, true]);
    assert.equal(part('telegram-actions').hidden, true, 'the row of what can be undone takes no room while it holds nothing');
    assert.equal(part('link').href, undefined);

    assert.deepEqual(timers.map(timer => [timer.every, Boolean(timer.cleared)]), [[2000, false]]);
    timers[0].work();
    await settled();
    assert.equal(town.asked.length, 2);
    sheet.close();
    assert.deepEqual([sheet.isOpen, root.hidden, timers[0].cleared], [false, true, true]);
    // opened, and opened once more while it is open: one asking goes on, not two
    sheet.open();
    sheet.open();
    assert.deepEqual(timers.map(timer => Boolean(timer.cleared)), [true, true, false]);
    sheet.close();
    assert.deepEqual(timers.map(timer => Boolean(timer.cleared)), [true, true, true]);
  });

  test('a town that is set up: its city in the field, the bot and the person in words, and what can be undone', async () => {
    const { sheet, part, button } = made(withState({ weather: TOMSK, telegram: { token: 'file', bot: BOT, address: 'https://x.lhr.life', computer: ANNA }, sending: { detail: 'full', digest: true, showCity: true, letters: NO_LETTERS }, programs: { server: 'running', tunnel: 'running', collector: 'running' } }));
    sheet.open();
    await settled();
    assert.deepEqual([part('weather').textContent, part('weather').className], ['Томск, Томская Область, Россия — город назван вами.', 'status online']);
    assert.deepEqual([part('telegram').textContent, part('telegram').className], ['Бот @my_town_bot работает. Компьютер привязан: Анна (@anna_k). Сборщик на связи.', 'status online']);
    assert.equal(part('city').value, 'Томск');
    assert.deepEqual([part('bot-how').hidden, part('token').placeholder, button('token').textContent], [true, 'сохранён; новый заменит его', 'Заменить токен']);
    assert.deepEqual([part('link-step').hidden, part('sending').hidden, part('untie').hidden, part('telegram-off').hidden], [true, false, false, false]);
    assert.equal(part('telegram-actions').hidden, false);
    assert.deepEqual([part('detail').value, part('digest').checked, part('showCity').checked], ['full', true, true]);
    assert.equal(part('token').value, '', 'the token is never shown: the town does not tell it');
  });

  test('a bot that works and a computer tied to nobody: the link to the bot, as the town gave it', async () => {
    const link = 'https://t.me/my_town_bot?start=the-word-of-the-moment-00';
    const { sheet, part } = made(withState({ telegram: { token: 'file', bot: BOT, link } }));
    sheet.open();
    await settled();
    assert.deepEqual([part('link-step').hidden, part('link').href], [false, link]);
    // (a bot, and a computer tied to nobody: of the two things that undo, the bot alone can be taken away)
    assert.deepEqual([part('telegram-actions').hidden, part('untie').hidden, part('telegram-off').hidden], [false, true, false]);
    // tied meanwhile (somebody pressed Start): the link is taken away at the next asking
    town.state = withState({ telegram: { token: 'file', bot: BOT, computer: ANNA } });
    timers[0].work();
    await settled();
    assert.deepEqual([part('link-step').hidden, part('link').href], [true, undefined]);
  });

  test('what the person changes goes to the town with the key of the page, as JSON; and what the town says of it is shown', async () => {
    const { sheet, part, press, posts } = made();
    sheet.open();
    await settled();
    town.answers.push({ status: 200, body: { said: 'Город городка: Томск, Томская Область, Россия.', ...withState({ weather: TOMSK }) } });
    part('city').value = 'Томск';
    press('city');
    assert.equal(part('said-weather').textContent, 'Минуту…');
    await settled();
    assert.deepEqual(posts(), [{ url: '/api/setup/city', method: 'POST', headers: { 'content-type': 'application/json', 'x-agentograd-setup': BARE.key }, body: { city: 'Томск' } }]);
    assert.deepEqual([part('said-weather').textContent, part('said-weather').classList.has('failed')], ['Город городка: Томск, Томская Область, Россия.', false]);
    assert.equal(part('weather').textContent, 'Томск, Томская Область, Россия — город назван вами.', 'how things stand now is shown at once');

    press('city-auto');
    await settled();
    press('city-off');
    await settled();
    press('untie');
    await settled();
    press('telegram-off');
    await settled();
    part('detail').happen('change', { target: { value: 'none' } });
    await settled();
    part('digest').happen('change', { target: { checked: true } });
    await settled();
    part('showCity').happen('change', { target: { checked: false } });
    await settled();
    assert.deepEqual(posts().slice(1).map(asked => [asked.url, asked.body]), [
      ['/api/setup/city', { auto: true }], ['/api/setup/city', { off: true }], ['/api/setup/computer', { untie: true }], ['/api/setup/telegram', { token: null }],
      ['/api/setup/sending', { detail: 'none' }], ['/api/setup/sending', { digest: true }], ['/api/setup/sending', { showCity: false }],
    ]);
    for (const asked of posts()) assert.equal(asked.headers['x-agentograd-setup'], BARE.key);
  });

  test('letters to the agents: the switch follows the town, a change goes to the town, and a switch the town did not take goes back', async () => {
    const tied = (letters: Letters) => withState({ weather: TOMSK, telegram: { token: 'file', bot: BOT, computer: ANNA }, sending: { detail: 'names', digest: false, showCity: false, letters } });
    const { sheet, part, posts } = made(tied(NO_LETTERS));
    sheet.open();
    await settled();
    assert.deepEqual([part('letters').checked, part('letters-status').hidden], [false, true]);

    // turned on: the town says what it did, where the switch is
    const box = { checked: true };
    town.answers.push({ status: 200, body: { said: 'Сообщения агентам включены.', ...tied({ wanted: true, on: true, trouble: null, ownWord: false }) } });
    part('letters').happen('change', { target: box });
    await settled();
    assert.deepEqual(posts().map(asked => [asked.url, asked.body]), [['/api/setup/sending', { letters: true }]]);
    assert.deepEqual([part('said-letters').textContent, part('said-sending').textContent, box.checked], ['Сообщения агентам включены.', '', true]);
    assert.deepEqual([part('letters').checked, part('letters-status').hidden], [true, true], 'on, and nothing the matter');

    // refused: the switch goes back to where it was, and why is said beside it
    town.state = tied(NO_LETTERS);
    const refusedBox = { checked: true };
    town.answers.push({ status: 400, body: { error: 'Файл настроек Claude Code не читается как настройки.' } });
    part('letters').happen('change', { target: refusedBox });
    await settled();
    assert.deepEqual([refusedBox.checked, part('said-letters').textContent, part('said-letters').classList.has('failed')], [false, 'Файл настроек Claude Code не читается как настройки.', true]);

    // on, but the hooks are not where they should be: said under the switch, in the colour of trouble
    town.state = tied({ wanted: true, on: false, trouble: null, ownWord: false });
    timers[0].work();
    await settled();
    assert.deepEqual([part('letters').checked, part('letters-status').hidden, part('letters-status').className], [true, false, 'status']);
    assert.match(part('letters-status').textContent, /^Хуков Агентограда сейчас нет в настройках Claude Code/);
    town.state = tied({ wanted: true, on: true, trouble: null, ownWord: false });
    timers[0].work();
    await settled();
    assert.equal(part('letters-status').hidden, true);
  });

  test('the questions of the agents in Telegram: a switch of the letters, not to be pressed without them; its change is a setting of what the collector does', async () => {
    const tied = (letters: Letters, questions: boolean) => withState({ weather: TOMSK, telegram: { token: 'file', bot: BOT, computer: ANNA }, sending: { detail: 'names', digest: false, showCity: false, letters, questions } });
    const { sheet, part, posts } = made(tied(NO_LETTERS, false));
    sheet.open();
    await settled();
    assert.deepEqual([part('questions').checked, part('questions').disabled], [false, true]);
    // (remembered from when letters were on: not shown as on while they are off)
    town.state = tied(NO_LETTERS, true);
    timers[0].work();
    await settled();
    assert.deepEqual([part('questions').checked, part('questions').disabled], [false, true]);

    town.state = tied({ wanted: true, on: true, trouble: null, ownWord: false }, false);
    timers[0].work();
    await settled();
    assert.deepEqual([part('questions').checked, part('questions').disabled], [false, false]);
    const box = { checked: true };
    town.answers.push({ status: 200, body: { said: 'Готово: вопросы агентов будут приходить и в Telegram.', ...tied({ wanted: true, on: true, trouble: null, ownWord: false }, true) } });
    part('questions').happen('change', { target: box });
    await settled();
    assert.deepEqual(posts().map(asked => [asked.url, asked.body]), [['/api/setup/sending', { questions: true }]]);
    assert.deepEqual([part('said-questions').textContent, part('said-letters').textContent, part('said-word').textContent, box.checked, part('questions').checked], ['Готово: вопросы агентов будут приходить и в Telegram.', '', '', true, true]);

    // refused: the switch goes back, and why is said beside it
    const refusedBox = { checked: false };
    town.answers.push({ status: 400, body: { error: 'Файл настроек Claude Code не читается как настройки.' } });
    part('questions').happen('change', { target: refusedBox });
    await settled();
    assert.deepEqual([refusedBox.checked, part('said-questions').textContent, part('said-questions').classList.has('failed')], [true, 'Файл настроек Claude Code не читается как настройки.', true]);
    // a town of an older version says nothing of the questions: taken for off
    town.state = withState({ weather: TOMSK, telegram: { token: 'file', bot: BOT, computer: ANNA }, sending: { detail: 'names', digest: false, showCity: false, letters: { wanted: true, on: true, trouble: null } as Letters } });
    timers[0].work();
    await settled();
    assert.deepEqual([part('questions').checked, part('questions').disabled], [false, false]);
  });

  test('a letter as the person\'s own word: the switch is theirs to press only where letters are taken, follows the town, and its change goes to the town by itself', async () => {
    const tied = (letters: Letters) => withState({ weather: TOMSK, telegram: { token: 'file', bot: BOT, computer: ANNA }, sending: { detail: 'names', digest: false, showCity: false, letters } });
    const { sheet, part, posts } = made(tied(NO_LETTERS));
    sheet.open();
    await settled();
    assert.deepEqual([part('ownWord').checked, part('ownWord').disabled], [false, true], 'letters are off: there is nothing to give the word to');

    town.state = tied({ wanted: true, on: true, trouble: null, ownWord: false });
    timers[0].work();
    await settled();
    assert.deepEqual([part('ownWord').checked, part('ownWord').disabled], [false, false], 'letters are on: the switch is the person\'s, and off until they press it');

    // turned on: asked of the town on a path of its own (it is no setting of what the collector sends)
    const said = 'Готово: сообщение из Telegram теперь ваше слово.';
    const box = { checked: true };
    town.answers.push({ status: 200, body: { said, ...tied({ wanted: true, on: true, trouble: null, ownWord: true }) } });
    part('ownWord').happen('change', { target: box });
    await settled();
    assert.deepEqual(posts().map(asked => [asked.url, asked.body, asked.headers['x-agentograd-setup']]), [['/api/setup/word', { on: true }, BARE.key]]);
    assert.deepEqual([part('said-word').textContent, part('said-letters').textContent, box.checked, part('ownWord').checked], [said, '', true, true]);

    // refused (the rule could not be taken away): the switch goes back to where it was, and why is said beside it
    town.state = tied({ wanted: true, on: true, trouble: null, ownWord: true });
    const refusedBox = { checked: false };
    town.answers.push({ status: 400, body: { error: 'Файл правила Claude Code не удалось удалить.' } });
    part('ownWord').happen('change', { target: refusedBox });
    await settled();
    assert.deepEqual([refusedBox.checked, part('said-word').textContent, part('said-word').classList.has('failed')], [true, 'Файл правила Claude Code не удалось удалить.', true]);
    assert.equal(part('ownWord').checked, true);

    // what is said of it is wiped by the next change elsewhere, like everything said in the window
    town.answers.push({ status: 200, body: { said: 'Сообщения агентам выключены.', ...tied(NO_LETTERS) } });
    part('letters').happen('change', { target: { checked: false } });
    await settled();
    assert.deepEqual([part('said-word').textContent, part('said-letters').textContent], ['', 'Сообщения агентам выключены.']);
    // and with the letters off the word is gone, as the town says: the switch follows, and is not to be pressed
    assert.deepEqual([part('ownWord').checked, part('ownWord').disabled], [false, true]);

    // a town of an older version says nothing of the word: taken for none
    town.state = tied({ wanted: true, on: true, trouble: null } as Letters);
    timers[0].work();
    await settled();
    assert.deepEqual([part('ownWord').checked, part('ownWord').disabled], [false, false]);

    // a word that stands although letters are off (its rule could not be removed with them) is shown, and can be taken back
    town.state = tied({ wanted: false, on: false, trouble: null, ownWord: true });
    timers[0].work();
    await settled();
    assert.deepEqual([part('ownWord').checked, part('ownWord').disabled], [true, false]);
  });

  test('what the town says of a change is shown where the change was made, and what was said of an earlier one is wiped', async () => {
    const { sheet, part, press } = made();
    const said = () => Object.fromEntries(['weather', 'telegram', 'sending', 'computer'].map(place => [place, part(`said-${place}`).textContent]));
    sheet.open();
    await settled();
    const answers = (text: string) => town.answers.push({ status: 200, body: { said: text, ...BARE } });
    // (a place of its own for what is said of the letters: wiped with the others)
    answers('о письмах');
    part('letters').happen('change', { target: { checked: true } });
    await settled();
    assert.equal(part('said-letters').textContent, 'о письмах');
    answers('о погоде');
    press('city-off');
    await settled();
    assert.deepEqual(said(), { weather: 'о погоде', telegram: '', sending: '', computer: '' });
    answers('о токене');
    press('token');
    await settled();
    assert.deepEqual(said(), { weather: '', telegram: 'о токене', sending: '', computer: '' });
    answers('об отправке');
    part('digest').happen('change', { target: { checked: true } });
    await settled();
    assert.deepEqual(said(), { weather: '', telegram: '', sending: 'об отправке', computer: '' });
    answers('об отвязке');
    press('untie');
    await settled();
    assert.deepEqual(said(), { weather: '', telegram: '', sending: '', computer: 'об отвязке' });
    answers('об отключении');
    press('telegram-off');
    await settled();
    assert.deepEqual(said(), { weather: '', telegram: '', sending: '', computer: 'об отключении' });
    // opened anew, the window says nothing of what was done before
    sheet.close();
    sheet.open();
    assert.deepEqual(said(), { weather: '', telegram: '', sending: '', computer: '' });
  });

  test('a token: sent as it was typed, and wiped from the field once the town has it; kept there when the town refuses it', async () => {
    const { sheet, part, press, posts } = made();
    sheet.open();
    await settled();
    town.answers.push({ status: 400, body: { error: 'Это не похоже на токен бота.' } });
    part('token').value = 'not a token';
    press('token');
    await settled();
    assert.deepEqual([part('said-telegram').textContent, part('said-telegram').classList.has('failed'), part('token').value], ['Это не похоже на токен бота.', true, 'not a token']);
    assert.deepEqual(['weather', 'sending', 'computer'].map(place => part(`said-${place}`).textContent), ['', '', ''], 'said beside the field of the token, and nowhere else');

    town.answers.push({ status: 200, body: { said: 'Токен сохранён в файле .env.', ...withState({ telegram: { token: 'file' } }) } });
    part('token').value = '4242:token-of-the-window-tests';
    // (Enter in the field does what the button does)
    part('token').happen('keydown', { key: 'Enter' });
    await settled();
    assert.deepEqual(posts().map(asked => asked.body), [{ token: 'not a token' }, { token: '4242:token-of-the-window-tests' }]);
    assert.deepEqual([part('said-telegram').textContent, part('said-telegram').classList.has('failed'), part('token').value], ['Токен сохранён в файле .env.', false, '']);
    part('city').happen('keydown', { key: 'a' });
    await settled();
    assert.equal(posts().length, 2, 'another key is a letter of the name');
  });

  test('while a change is on its way nothing else is sent; a town that does not answer is said, and the sheet goes on', async () => {
    const { sheet, part, press, posts } = made();
    sheet.open();
    await settled();
    let answer;
    town.answers.push({ status: 200, body: { said: 'Погода выключена.', ...BARE }, wait: new Promise(resolve => { answer = resolve; }) });
    press('city-off');
    press('city-auto');
    part('token').value = '4242:token-of-the-window-tests';
    part('token').happen('keydown', { key: 'Enter' });
    await settled();
    assert.equal(posts().length, 1, 'the others were not sent');
    answer!();
    await settled();
    assert.equal(part('said-weather').textContent, 'Погода выключена.');

    town.down = true;
    press('city-auto');
    await settled();
    assert.deepEqual([part('said-weather').textContent, part('said-weather').classList.has('failed')], ['Городок не отвечает. Попробуйте ещё раз.', true]);
    timers[0].work();
    await settled();
    assert.deepEqual([part('weather').textContent, part('weather').className, part('telegram').textContent], ['Городок не отвечает: настройки сейчас не узнать.', 'status', '']);
    town.down = false;
    press('city-auto');
    await settled();
    assert.equal(part('said-weather').classList.has('failed'), false, 'and the next change goes through');
  });

  test('what the person is changing is not written over by what the town tells meanwhile', async () => {
    const { sheet, part } = made(withState({ weather: TOMSK, telegram: { computer: ANNA }, sending: { detail: 'names', digest: false, showCity: false, letters: NO_LETTERS } }));
    sheet.open();
    await settled();
    assert.equal(part('city').value, 'Томск');
    // the person types another city; the town is asked again and tells the old one
    part('city').value = 'Барна';
    (globalThis.document as { activeElement: unknown }).activeElement = part('detail');
    part('detail').value = 'full';
    town.state = withState({ weather: TOMSK, telegram: { computer: ANNA }, sending: { detail: 'none', digest: true, showCity: true, letters: NO_LETTERS } });
    timers[0].work();
    await settled();
    assert.equal(part('city').value, 'Барна', 'the field is the person\'s once the window is open');
    assert.deepEqual([part('detail').value, part('digest').checked, part('showCity').checked], ['full', true, true], 'the switch that is held stays; the others follow the town');
    (globalThis.document as { activeElement: unknown }).activeElement = null;
    timers[0].work();
    await settled();
    assert.equal(part('detail').value, 'none');
    // opened anew, the field is the town's again
    sheet.close();
    sheet.open();
    await settled();
    assert.equal(part('city').value, 'Томск');
  });

  test('a settings file that cannot be read is said in place of the weather; before the town has given a key, nothing is sent', async () => {
    const { sheet, part, press, posts } = made({ ...BARE, trouble: 'Файл настроек повреждён.' });
    press('city-off');
    await settled();
    assert.equal(posts().length, 0, 'the sheet has no key yet');
    sheet.open();
    await settled();
    assert.deepEqual([part('weather').textContent, part('weather').className], ['Файл настроек повреждён.', 'status']);
  });
});

// ---------------------------------------------------------------------------------------------
// The button and the key
// ---------------------------------------------------------------------------------------------

describe('the window is opened from the town', () => {
  const { open, read, Canvas, font } = standInPage();
  const TOP = 5;

  test('by the cog-wheel among the buttons and by the key P; while it is open the keys are its own, but for the one that shuts it', async () => {
    const page = await open();
    page.run(1);
    const sheet = () => page.named('setup')!;
    assert.equal(sheet().hidden, true);
    const button = page.texts().find(entry => entry.text === read('⚙') && entry.y === TOP)!;
    assert.ok(button, 'the town of the computer itself has the button too');

    page.click(button.x + 2, TOP + 2);
    assert.equal(sheet().hidden, false, 'the button opens it');
    page.press('KeyH');
    assert.equal(page.has('КАК ЭТО РАБОТАЕТ'), false, 'a key that would open the help is a letter in a field now');
    page.press('Escape');
    assert.equal(sheet().hidden, true);
    page.press('KeyH');
    assert.equal(page.has('КАК ЭТО РАБОТАЕТ'), true);
    page.press('KeyH');

    page.press('KeyP');
    assert.equal(sheet().hidden, false, 'the key opens it');
    page.press('Escape');
    assert.equal(sheet().hidden, true);
  });

  test('the two pages have each a button of their own for it, and name its key by what it opens', async () => {
    const BUTTONS_TOP = 5;
    const top = (page: Awaited<ReturnType<typeof open>>) => page.texts().filter(entry => entry.y === BUTTONS_TOP).map(entry => entry.text);
    const here = await open();
    here.run(1);
    assert.ok(top(here).includes(read('⚙')) && !top(here).includes(read('ПК')), 'the town of the computer itself: a cog-wheel');
    here.press('KeyH');
    assert.ok(here.has('T ВРЕМЯ СУТОК · A АВТОКАМЕРА · P НАСТРОЙКИ'));

    const mini = await open({ telegram: true, window: [1100, 564, 1] });
    await mini.tell({ agents: [], day: null, collector: { online: true, seenAt: 1 }, settings: { notify: false, botCanWrite: false } });
    assert.ok(top(mini).includes(read('ПК')) && !top(mini).includes(read('⚙')), 'in Telegram: the person\'s computer');
    mini.press('KeyH');
    assert.ok(mini.has('T ВРЕМЯ СУТОК · A АВТОКАМЕРА · P ПК'));
  });

  test('the cog-wheel is a picture of the font: seven rows, as wide as it is high, the same from every side', async () => {
    const canvas = new Canvas();
    canvas.width = 20;
    canvas.height = 10;
    font().drawText(canvas.getContext(), '⚙', 0, 0, '#ffffff');
    assert.deepEqual(canvas.glyphs.map(glyph => glyph.w), [7], 'one glyph, seven pixels wide');
    assert.equal(font().textWidth('⚙'), 7);
    assert.notEqual(read('⚙'), read('?'), 'a glyph of its own, not the one of what the font does not know');
  });

  test('in the demo as well: what is set up is the computer, whatever the town shows', async () => {
    const page = await open({ demo: true });
    page.run(1);
    page.press('KeyP');
    assert.equal(page.named('setup')!.hidden, false);
  });

  test('in Telegram the same button and key open the sheet that connects a computer', async () => {
    const page = await open({ telegram: true });
    await page.tell({ agents: [], day: null, collector: { online: true, seenAt: 1 }, settings: { notify: false, botCanWrite: false } });
    assert.equal(page.named('pairing')!.hidden, true);
    assert.equal(page.named('setup'), undefined, 'the Mini App has no window that sets a computer up');
    page.press('KeyP');
    assert.equal(page.named('pairing')!.hidden, false);
    page.press('Escape');
    assert.equal(page.named('pairing')!.hidden, true);
  });

  test('the page says which machine it is shown on, so that its forms are dressed for that one', async () => {
    const page = await open();
    assert.deepEqual(page.marks(), { machine: 'sega' });
    page.press('Digit2');
    assert.deepEqual(page.marks(), { machine: 'dendy' });
    page.press('Digit1');
    assert.deepEqual(page.marks(), { machine: 'sega' });
    // a machine remembered from an earlier visit is said at once; in Telegram too, beside what the page serves
    assert.deepEqual((await open({ prefs: { styleId: 'dendy' } })).marks(), { machine: 'dendy' });
    assert.deepEqual((await open({ telegram: true })).marks(), { source: 'telegram', machine: 'sega' });
  });

  test('where the controls of the window stand: each button by what it acts on, and the one that shuts the window by itself', () => {
    const html = fs.readFileSync(path.join(import.meta.dirname, '..', 'public', 'index.html'), 'utf8');
    const sheet = html.slice(html.indexOf('<section id="setup"'), html.indexOf('</section>'));
    const at = (text: string) => {
      const index = sheet.indexOf(text);
      assert.ok(index >= 0 && sheet.indexOf(text, index + 1) === -1, `once in the window: ${text}`);
      return index;
    };
    /** the block (a row, a field) a control stands in: from the opening of the nearest div before it to its closing */
    const blockOf = (text: string) => {
      const from = sheet.lastIndexOf('<div', at(text));
      return sheet.slice(from, sheet.indexOf('</div>', at(text)));
    };
    // a field and the button that acts on it are one block
    assert.match(blockOf('data-action="city"'), /^<div class="field">[\s\S]*data-part="city"[\s\S]*data-action="city"/);
    assert.match(blockOf('data-action="token"'), /^<div class="field">[\s\S]*data-part="token"[\s\S]*data-action="token"/);
    // the two other ways of the weather stand together, under the field
    const ways = blockOf('data-action="city-auto"');
    assert.ok(ways.includes('data-action="city-off"') && !ways.includes('data-action="city"'), ways);
    // what undoes the Telegram side stands in the part about Telegram, in a row of its own
    const undo = blockOf('data-action="untie"');
    assert.match(undo, /^<div class="row choice" data-part="telegram-actions" hidden>/);
    assert.ok(undo.includes('data-action="telegram-off"') && !undo.includes('data-action="close"'));
    assert.ok(at('<h2>Telegram</h2>') < at('data-action="untie"') && at('data-action="untie"') < at('<h2>Что уходит в Telegram</h2>'));
    // the button that shuts the window is the last thing in it, alone in its row
    const shut = blockOf('data-action="close"');
    assert.match(shut, /^<div class="row end">\s*<button type="button" data-action="close">Закрыть<\/button>\s*$/);
    assert.ok(at('data-action="close"') > at('data-part="said-sending"'));
    // what is said of a change stands right after what was changed
    for (const [said, after, before] of [
      ['said-weather', 'data-action="city-off"', '<h2>Telegram</h2>'], ['said-telegram', 'data-action="token"', 'data-part="link-step"'],
      ['said-computer', 'data-action="telegram-off"', 'data-part="sending"'], ['said-sending', 'data-part="showCity"', '<h2>Сообщения агентам</h2>'],
      ['said-letters', 'data-part="letters"', 'data-part="questions"'], ['said-questions', 'data-part="questions"', 'data-part="ownWord"'],
      ['said-word', 'data-part="ownWord"', 'data-action="close"'],
    ]) {
      assert.ok(at(after) < at(`data-part="${said}"`) && at(`data-part="${said}"`) < at(before), said);
    }
    // the switch that makes a letter the person's own word stands with the letters, after the switch that turns them on,
    // and says what it is called: the agents name it to the person by these very words (server/letterText.ts)
    assert.ok(at('<h2>Сообщения агентам</h2>') < at('data-part="letters"') && at('data-part="letters"') < at('data-part="ownWord"'));
    assert.ok(sheet.slice(at('data-part="ownWord"')).startsWith(`data-part="ownWord"> ${SWITCH}:`), 'the switch is called as the letters call it');
    assert.match(sheet, /<h1 id="setup-title">Настройки<\/h1>/);
  });

  test('the forms have a dress for each machine: the 8-bit one is told apart by the mark of the page', () => {
    const css = fs.readFileSync(path.join(import.meta.dirname, '..', 'public', 'forms.css'), 'utf8');
    const dendy = css.split('\n').filter(line => line.includes('body[data-machine="dendy"] .sheet'));
    assert.ok(dendy.length >= 10, 'the card, the headings, the fields, the buttons, the lines that say how things stand');
    // (no bevels on the flat machine; and the page marks no machine but the two it has)
    assert.match(css, /body\[data-machine="dendy"\] \.sheet a\.button \{[^}]*box-shadow: none;/);
    assert.equal(/data-machine="(?!dendy")/.test(css), false);
  });
});
