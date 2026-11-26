/**
 * Telegram Mini App side of the town: the sign-in Telegram gives the page, the Telegram window
 * itself, and the "connect a computer" sheet (real HTML, because its command has to be copied).
 */

const telegramApp = () => (window.Telegram && window.Telegram.WebApp) || null;
const atLeast = (app, version) => typeof app.isVersionAtLeast === 'function' && app.isVersionAtLeast(version);

/**
 * The signed launch data, sent to the relay with every request to prove who is asking.
 * @returns {string} '' when the page was opened outside Telegram
 */
export function signInData() {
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

const FAILURES = {
  401: 'Вход не подтверждён. Закройте городок и откройте его снова из чата с ботом.',
  403: 'Этот городок закрыт для новых жителей.',
  429: 'Слишком часто. Подождите немного.',
};

export class PairingSheet {
  /**
   * @param {HTMLElement} root the sheet element from tg.html
   * @param {string} signIn Telegram sign-in data
   */
  constructor(root, signIn) {
    this.root = root;
    this.signIn = signIn;
    this.part = name => root.querySelector(`[data-part="${name}"]`);

    const actions = {
      copy: button => this.copy(button),
      send: () => this.send(),
      rotate: () => this.rotate(),
      close: () => this.close(),
    };
    root.addEventListener('click', event => {
      const button = event.target.closest('button[data-action]');
      if (button) actions[button.dataset.action](button);
    });
    this.part('notify').addEventListener('change', event => this.setNotify(event.target.checked));
  }

  get isOpen() {
    return !this.root.hidden;
  }

  async call(path, body) {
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

  say(text, failed = false) {
    const line = this.part('message');
    line.textContent = text;
    line.classList.toggle('failed', failed);
  }

  /** Runs a request and shows the commands it returns, or says in words why it did not work. */
  async load(body, done) {
    this.say('Минуту…');
    try {
      const pairing = await this.call('/api/tg/code', body);
      this.part('windows').value = pairing.windows;
      this.part('unix').value = pairing.unix;
      this.say(done ? done(pairing) : '');
    } catch (err) {
      this.say(err.message, true);
    }
  }

  open() {
    this.root.hidden = false;
    this.load({});
  }

  close() {
    this.root.hidden = true;
  }

  async copy(button) {
    const field = this.part(button.dataset.field);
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

  async setNotify(notify) {
    try {
      await this.call('/api/tg/settings', { notify });
      this.say(notify ? 'Уведомления включены.' : 'Уведомления выключены.');
    } catch (err) {
      this.say(err.message, true);
    }
  }

  /** @param {object} meta the last message of the relay: collector state and settings */
  update(meta) {
    if (!meta.collector) return;
    const { online, seenAt } = meta.collector;
    const status = this.part('status');
    status.textContent = online ? 'Компьютер на связи.' : seenAt ? 'Компьютер сейчас не на связи.' : 'Компьютер ещё не подключён.';
    status.classList.toggle('online', online);
    const notify = this.part('notify');
    if (document.activeElement !== notify) notify.checked = meta.settings.notify;
  }
}
