/**
 * Telegram Mini App side of the town: the sign-in Telegram gives the page, the Telegram window
 * itself, and the "connect a computer" sheet (real HTML, because its command has to be copied).
 */

import { partIn, listen } from '../ui/parts.ts';
import type { StreamState } from '../data/stream.ts';
import type { EventOf } from '../ui/parts.ts';

/** The Mini App of Telegram (`TelegramWebApp`, types/page.d.ts); null when the page is not inside Telegram, or its script did not load. */
const telegramApp = () => (window.Telegram && window.Telegram.WebApp) || null;
/** @param app @param version */
const atLeast = (app: TelegramWebApp, version: string) => typeof app.isVersionAtLeast === 'function' && app.isVersionAtLeast(version);

/**
 * The signed launch data, sent to the relay with every request to prove who is asking.
 * @returns '' when the page was opened outside Telegram
 */
export function signInData(): string {
  const app = telegramApp();
  if (app && app.initData) return app.initData;
  // Telegram's script may be unreachable; the same data is also passed in the address fragment.
  return new URLSearchParams(location.hash.slice(1)).get('tgWebAppData') || '';
}

/** Makes the Telegram window suit a game: full height, black frame, no accidental swipe-to-close. */
export function prepareWindow() {
  const app = telegramApp();
  if (!app) return;
  app.ready();
  app.expand();
  if (atLeast(app, '7.7')) app.disableVerticalSwipes();
  if (atLeast(app, '6.9')) {
    app.setHeaderColor('#000000');
    app.setBackgroundColor('#000000');
  }
}

/** A short vibration when an agent starts waiting for the user (phones only; ignored elsewhere). */
export function buzz() {
  const app = telegramApp();
  if (app && atLeast(app, '6.1')) app.HapticFeedback.notificationOccurred('warning');
}

/** What is said of a refusal of the relay, by its status (of any other, the status itself). */
const FAILURES: Record<number, string|undefined> = {
  401: 'Вход не подтверждён. Закройте городок и откройте его снова из чата с ботом.',
  403: 'Этот городок закрыт для новых жителей.',
  429: 'Слишком часто. Подождите немного.',
};

/** Why a request to the relay did not work, in words for the person: what it was refused with says so itself (see `call`). */
const whyOf = (failure: unknown) => (failure instanceof Error ? failure.message : String(failure));

/**
 * The parts of the sheet that are more than a piece of the page, by the names tg.html gives them
 * (`data-part`): the two commands, and the switch.
 */
type PairingParts = {windows: HTMLTextAreaElement, unix: HTMLTextAreaElement, notify: HTMLInputElement};

/**
 * What the relay answers to a request for the command that connects a computer (relay.ts, POST
 * /api/tg/code): the code, the command with it for either kind of computer, whether the command was
 * sent to the chat with the bot (false where that was not asked for), and the name of the bot.
 */
type Pairing = {code: string, windows: string, unix: string, sent: boolean, botUsername: string|null};

export class PairingSheet {
  declare root: HTMLElement;
  declare signIn: string;
  declare part: <K extends string, E extends HTMLElement = HTMLElement>(name: K) => K extends keyof PairingParts ? PairingParts[K] : E;

  /**
   * @param root the sheet element from tg.html
   * @param signIn Telegram sign-in data
   */
  constructor(root: HTMLElement, signIn: string) {
    this.root = root;
    this.signIn = signIn;
    /**
     * A part of the sheet by its name: the element PairingParts says for one of its names; for any other
     * name a piece of the page, or what whoever asks knows to be there.
     */
    this.part = name => partIn(root, `[data-part="${name}"]`);

    /** what a button of the sheet does, by the name the markup gives it (`data-action`) */
    const actions: Record<string, ((button: HTMLButtonElement) => void)|undefined> = {
      copy: button => this.copy(button),
      send: () => this.send(),
      rotate: () => this.rotate(),
      close: () => this.close(),
    };
    listen(root, 'click', (event: EventOf<Element>) => {
      const button: HTMLButtonElement|null = event.target.closest('button[data-action]');
      // (a name no button of the sheet has does nothing)
      const action = button && button.dataset.action ? actions[button.dataset.action] : undefined;
      if (button && action) action(button);
    });
    listen(this.part('notify'), 'change', (event: EventOf<HTMLInputElement>) => this.setNotify(event.target.checked));
  }

  get isOpen() {
    return !this.root.hidden;
  }

  /**
   * Asks the relay for something, signed in as the person, and gives back its answer as it was read
   * out of JSON: what is in it depends on what was asked (see `load` and `setNotify`).
   */
  async call(path: string, body: Record<string, boolean>) {
    let response;
    try {
      response = await fetch(path, {
        method: 'POST',
        headers: { authorization: `tma ${this.signIn}`, 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
    } catch (err) {
      throw new Error('Нет связи с сервером. Проверьте интернет и попробуйте ещё раз.');
    }
    if (!response.ok) throw new Error(FAILURES[response.status] || `Сервер ответил ошибкой ${response.status}.`);
    return response.json();
  }

  /** @param text @param [failed] what is said is why something did not work */
  say(text: string, failed: boolean = false) {
    const line = this.part('message');
    line.textContent = text;
    line.classList.toggle('failed', failed);
  }

  /**
   * Runs a request and shows the commands it returns, or says in words why it did not work.
   * @param body what is asked for besides the commands
   * @param done what to say once it has worked
   */
  async load(body: {send?: boolean, rotate?: boolean}, done?: (pairing: Pairing) => string) {
    this.say('Минуту…');
    try {
      const pairing: Pairing = await this.call('/api/tg/code', body);
      this.part('windows').value = pairing.windows;
      this.part('unix').value = pairing.unix;
      this.say(done ? done(pairing) : '');
    } catch (err) {
      this.say(whyOf(err), true);
    }
  }

  open() {
    this.root.hidden = false;
    this.load({});
  }

  close() {
    this.root.hidden = true;
  }

  /** @param button the button under a command: `data-field` names the part the command is in */
  async copy(button: HTMLButtonElement) {
    // (a button that names no part has nothing to copy)
    const named = button.dataset.field;
    if (!named) return;
    const field: HTMLTextAreaElement = this.part(named);
    field.focus();
    field.select();
    // the clipboard API is missing or forbidden in some Telegram clients; copying the selection still works there
    let copied = false;
    if (navigator.clipboard) copied = await navigator.clipboard.writeText(field.value).then(() => true, () => false);
    if (!copied) copied = document.execCommand('copy');
    this.say(copied ? 'Команда скопирована.' : 'Не получилось скопировать: выделите команду и скопируйте вручную.', !copied);
  }

  send() {
    this.load({ send: true }, pairing => (pairing.sent
      ? 'Команда отправлена в чат с ботом: откройте его на компьютере.'
      : 'Бот пока не может вам писать: откройте чат с ним и нажмите «Старт», потом повторите.'));
  }

  rotate() {
    this.load({ rotate: true }, () => 'Код заменён. Сборщики со старым кодом остановятся: запустите команду заново.');
  }

  /** @param notify whether the bot is to write when an agent waits or has finished */
  async setNotify(notify: boolean) {
    try {
      await this.call('/api/tg/settings', { notify });
      this.say(notify ? 'Уведомления включены.' : 'Уведомления выключены.');
    } catch (err) {
      this.say(whyOf(err), true);
    }
  }

  /** @param meta the last message of the relay: collector state and settings */
  update(meta: Partial<StreamState>) {
    if (!meta.collector) return;
    const { online, seenAt } = meta.collector;
    const status = this.part('status');
    status.textContent = online ? 'Компьютер на связи.' : seenAt ? 'Компьютер сейчас не на связи.' : 'Компьютер ещё не подключён.';
    status.classList.toggle('online', online);
    const notify = this.part('notify');
    if (meta.settings && document.activeElement !== notify) notify.checked = meta.settings.notify;
  }
}
