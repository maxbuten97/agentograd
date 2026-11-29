/**
 * The settings of the local town, the window its cog-wheel opens: real HTML over the game, because a name of a city and
 * a token of a bot have to be typed. It shows what the town tells of how this computer is set up
 * (GET /api/setup), asked anew every couple of seconds while it is open, and sends what the person
 * changes (POST /api/setup/…, with the key the town gave this page). What it says is worked out in
 * ui/setuptext.ts.
 */

import { weatherLine, telegramLine, lettersLine, partsShown } from './setuptext.ts';
import { partIn, listen } from './parts.ts';
import type { SetupState } from './setuptext.ts';
import type { EventOf } from './parts.ts';

/** How often the town is asked how things stand, while the window is open. */
const ASK_EVERY_MS = 2000;

const TONES = { good: 'online', bad: '', plain: 'plain' };

/** The places of the window where what the town says of a change is shown: beside what was changed. */
const PLACES = ['weather', 'telegram', 'sending', 'letters', 'questions', 'word', 'computer'];

/**
 * The parts of the window that are more than a piece of the page, by the names index.html gives them
 * (`data-part`): the fields and the switches, and the link.
 */
interface SetupParts {
  city: HTMLInputElement;
  token: HTMLInputElement;
  link: HTMLAnchorElement;
  detail: HTMLSelectElement;
  digest: HTMLInputElement;
  showCity: HTMLInputElement;
  letters: HTMLInputElement;
  questions: HTMLInputElement;
  ownWord: HTMLInputElement;
}

export class SetupSheet {
  declare root: HTMLElement;
  declare part: <K extends string, E extends HTMLElement = HTMLElement>(name: K) => K extends keyof SetupParts ? SetupParts[K] : E;
  declare key: string|null;
  declare timer: ReturnType<typeof setInterval>|null;
  declare busy: boolean;
  declare filled: boolean;

  /** @param root the sheet element from index.html */
  constructor(root: HTMLElement) {
    this.root = root;
    /**
     * A part of the window by its name: the element SetupParts says for one of its names; for any other
     * name a piece of the page, or what whoever asks knows to be there.
     */
    this.part = name => partIn(root, `[data-part="${name}"]`);
    /** what a request that changes something carries: told by the town with the state */
    this.key = null;
    this.timer = null;
    /** a change is on its way: the buttons wait for it */
    this.busy = false;
    /** the fields are filled once, when the window opens: afterwards they are the person's */
    this.filled = false;

    // (what the town says of a change is shown where the change was made: the first word names that place)
    /** what a button of the window does, by the name the markup gives it (`data-action`) */
    const actions: Record<string, (() => unknown)|undefined> = {
      city: () => this.change('weather', '/api/setup/city', { city: this.part('city').value }),
      'city-auto': () => this.change('weather', '/api/setup/city', { auto: true }),
      'city-off': () => this.change('weather', '/api/setup/city', { off: true }),
      token: () => this.change('telegram', '/api/setup/telegram', { token: this.part('token').value }).then(done => {
        if (done) this.part('token').value = '';
      }),
      'telegram-off': () => this.change('computer', '/api/setup/telegram', { token: null }),
      untie: () => this.change('computer', '/api/setup/computer', { untie: true }),
      close: () => this.close(),
    };
    // (a change that is asked for while another is on its way is not sent: see `change`; the window can be shut at any moment)
    /** Does what a button of that name does; a name no button of the window has does nothing. */
    const act = (name: string|undefined) => {
      const action = name ? actions[name] : undefined;
      if (action) action();
    };
    listen(root, 'click', (event: EventOf<Element>) => {
      const button: HTMLButtonElement|null = event.target.closest('button[data-action]');
      if (button) act(button.dataset.action);
    });
    // (Enter in a field does what the button under it does)
    for (const field of ['city', 'token'] as const) {
      this.part(field).addEventListener('keydown', event => {
        if (event.key === 'Enter') act(field);
      });
    }
    listen(this.part('detail'), 'change', (event: EventOf<HTMLSelectElement>) => this.change('sending', '/api/setup/sending', { detail: event.target.value }));
    for (const name of ['digest', 'showCity'] as const) {
      listen(this.part(name), 'change', (event: EventOf<HTMLInputElement>) => this.change('sending', '/api/setup/sending', { [name]: event.target.checked }));
    }
    listen(this.part('letters'), 'change', async (event: EventOf<HTMLInputElement>) => {
      const box = event.target;
      // (a switch the town did not take stays as it was: what the town says beside it tells why)
      if (!await this.change('letters', '/api/setup/sending', { letters: box.checked })) box.checked = !box.checked;
    });
    // (the questions of the agents in Telegram too: a setting of the collector, like the letters they are a part of)
    listen(this.part('questions'), 'change', async (event: EventOf<HTMLInputElement>) => {
      const box = event.target;
      if (!await this.change('questions', '/api/setup/sending', { questions: box.checked })) box.checked = !box.checked;
    });
    // (whether a letter is the person's own word: a change of its own, it saves no setting of the collector)
    listen(this.part('ownWord'), 'change', async (event: EventOf<HTMLInputElement>) => {
      const box = event.target;
      if (!await this.change('word', '/api/setup/word', { on: box.checked })) box.checked = !box.checked;
    });
  }

  get isOpen() {
    return !this.root.hidden;
  }

  open() {
    this.root.hidden = false;
    this.say(null, '');
    // (the fields are filled anew: see `show`)
    this.filled = false;
    this.ask();
    // (opened while it is open: the asking it had begun is not left running beside the new one)
    if (this.timer) clearInterval(this.timer);
    this.timer = setInterval(() => this.ask(), ASK_EVERY_MS);
  }

  close() {
    this.root.hidden = true;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /**
   * Says something where a change was made, and nothing in the other places (what was said there
   * was of an earlier change).
   * @param where null: nowhere, the places are only emptied
   * @param failed what is said is why the change was not made
   */
  say(where: 'weather'|'telegram'|'sending'|'letters'|'questions'|'word'|'computer'|null, text: string, failed: boolean = false) {
    for (const place of PLACES) {
      const line = this.part(`said-${place}`);
      line.textContent = place === where ? text : '';
      // (a place that says nothing takes no room and has no colour to show: forms.css)
      line.classList.toggle('failed', failed);
    }
  }

  /** Asks the town how things stand, and shows it. */
  async ask() {
    try {
      const response = await fetch('/api/setup', { cache: 'no-store' });
      if (!response.ok) throw new Error(`the town answered ${response.status}`);
      this.show(await response.json());
    } catch (err) {
      // (the town itself does not answer: the notice in the middle of it says what to do)
      this.line('weather', { text: 'Городок не отвечает: настройки сейчас не узнать.', tone: 'bad' });
      this.line('telegram', { text: '', tone: 'plain' });
    }
  }

  /**
   * Sends a change, and shows how things stand after it.
   * @param where the place of the window the change was made in
   * @param path of the town's own address the change is sent to
   * @param body what is asked for
   * @returns whether the town did what was asked
   */
  async change(where: 'weather'|'telegram'|'sending'|'letters'|'questions'|'word'|'computer', path: string, body: Record<string, string|boolean|null>): Promise<boolean> {
    if (this.busy || !this.key) return false;
    this.busy = true;
    this.say(where, 'Минуту…');
    try {
      const response = await fetch(path, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-agentograd-setup': this.key },
        body: JSON.stringify(body),
      });
      const answer = await response.json();
      if (!response.ok) {
        this.say(where, answer.error || `Городок ответил ошибкой ${response.status}.`, true);
        return false;
      }
      this.say(where, answer.said || '');
      this.show(answer);
      return true;
    } catch (err) {
      this.say(where, 'Городок не отвечает. Попробуйте ещё раз.', true);
      return false;
    } finally {
      this.busy = false;
    }
  }

  /** @param name @param line */
  line(name: 'weather'|'telegram'|'letters-status', { text, tone }: import('./setuptext.ts').Line) {
    const element = this.part(name);
    element.textContent = text;
    element.className = `status ${TONES[tone]}`.trim();
  }

  /** @param state what the town tells its page (server/setup.ts) */
  show(state: SetupState) {
    this.key = state.key || this.key;
    this.line('weather', state.trouble ? { text: state.trouble, tone: 'bad' } : weatherLine(state.weather));
    this.line('telegram', telegramLine(state.telegram, state.programs));

    const parts = partsShown(state);
    this.part('bot').hidden = !parts.botForm;
    this.part('bot-how').hidden = !parts.botHow;
    this.part('token').placeholder = parts.tokenHint;
    partIn(this.root, 'button[data-action="token"]').textContent = parts.tokenButton;
    this.part('link-step').hidden = !parts.link;
    if (parts.link) this.part('link').href = parts.link;
    else this.part('link').removeAttribute('href');
    this.part('sending').hidden = !parts.sending;
    this.part('untie').hidden = !parts.untie;
    this.part('telegram-off').hidden = !parts.telegramOff;
    // (the row the two stand in takes no room while it holds neither)
    this.part('telegram-actions').hidden = !parts.untie && !parts.telegramOff;

    // What the person may be changing at this moment is not written over: the fields are filled when
    // the window opens, and the switches follow the town only while nobody holds them.
    if (!this.filled) {
      this.filled = true;
      this.part('city').value = state.weather.mode === 'named' && state.weather.city ? state.weather.city : '';
    }
    const detail = this.part('detail');
    if (document.activeElement !== detail) detail.value = state.sending.detail;
    for (const name of ['digest', 'showCity', 'letters'] as const) {
      const box = this.part(name);
      if (document.activeElement === box) continue;
      box.checked = name === 'letters' ? state.sending.letters.wanted : state.sending[name];
    }
    // (the questions come and are answered the way letters are: without letters the switch is not to be pressed)
    const questions = this.part('questions');
    questions.disabled = !state.sending.letters.wanted;
    if (document.activeElement !== questions) questions.checked = state.sending.letters.wanted && state.sending.questions === true;
    // A letter can be the person's own word only where letters are taken: without them the switch is not theirs to
    // press. (But a word that stands although letters are off — it could not be taken back with them — can be taken back here.)
    const word = this.part('ownWord');
    const given = state.sending.letters.ownWord === true;
    word.disabled = !state.sending.letters.wanted && !given;
    if (document.activeElement !== word) word.checked = given;
    // (said only when letters are on and something is the matter with them)
    const amiss = lettersLine(state.sending.letters);
    this.part('letters-status').hidden = !amiss;
    if (amiss) this.line('letters-status', amiss);
  }
}
