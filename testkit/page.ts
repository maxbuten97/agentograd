/**
 * A stand-in page for tests: public/js/main.ts with everything it draws, run without a browser.
 * Its canvas paints nothing but remembers every piece of text drawn on it, so a test can check what
 * a person would read on the screen. The clock is moved by hand, the stream of states is fed by the
 * test, and nothing leaves this computer: the page's `fetch` is a function of the kit.
 *
 * (Kept outside test/: the test runner takes every file of that folder for a test.)
 */

import { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { pageUrl } from './modules.ts';
import type { Sheet, Weather } from '../types/facts.ts';
import type { StreamState } from '../types/stream.ts';

/** A glyph of the font drawn on a stand-in canvas: where it stands in the font's atlas, and where, how wide, in which colour and how many times larger it was drawn. */
type Glyph = {at: number, w: number, x: number, y: number, color: string, scale: number};
/** A text read back from the glyphs of a picture. */
type Text = {text: string, x: number, y: number, right: number, color: string, scale: number};
/** What the page registers to be told of: a key pressed, a pointer put down. (A test tells it only what the page reads of such an event.) */
type Listener = (event: object) => void;
/** Anything of a page that is asked for and not looked at (see `element` below): whatever is asked of it, it has. */
type Part = {hidden: boolean, textContent: string, [name: string|symbol]: unknown};
/** What a scenario has registered with the stand-in browser. */
interface Browser {
  telegram: boolean;
  touch: boolean;
  calm: boolean;
  forgetful: boolean;
  prefs: object|null;
  /** what the visit has remembered (the page's sessionStorage) */
  visit: Map<string, string>;
  listeners: {window: Array<[string, Listener]>, canvas: Array<[string, Listener]>};
  timers: Array<{work: () => void, every: number, next: number}>;
  /** who waits for the next piece of the stream of states */
  reads: Array<(piece: {value: Uint8Array|undefined, done: boolean}) => void>;
  warnings: string[];
  named: Record<string, Part|undefined>;
  down: boolean;
  /** what the page wants called for its next picture */
  frame: ((now: number) => void)|null;
  screen: StandInCanvas;
  /** what a screen reader is told */
  lines: string[];
  roster: {replaceChildren: (...items: Array<{textContent: string}>) => void};
  body: {dataset: Record<string, string|undefined>, classList: {toggle: () => void}};
}
/** The canvas of the kit, as the types above name it (the class itself is made inside `standInPage`). */
interface StandInCanvas {
  width: number;
  height: number;
  glyphs: Glyph[];
  tint: string|null;
  getContext(): CanvasRenderingContext2D;
}

/** Every character the town writes with (the font has no lower case). */
const ALPHABET = 'АБВГДЕЁЖЗИЙКЛМНОПРСТУФХЦЧШЩЪЫЬЭЮЯABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789 .,:;!?-+=/\\()[]{}<>\'"`_*#%&@$~^°|·…►◄▲▼→←✓♥●⚙';
const WEEKDAYS = ['ВС', 'ПН', 'ВТ', 'СР', 'ЧТ', 'ПТ', 'СБ'];

/** 23 November 2026, a Monday, 14:45 UTC. */
const START = Date.UTC(2026, 10, 23, 14, 45, 0);

/**
 * Puts the stand-ins of a browser in place for the tests of the suite it is called in (and takes
 * them away after the last one).
 * @returns what a test opens the page with and reads it by; see the end of the function
 */
function standInPage() {
  const RealDate = Date;
  const noop = () => {};
  /** the globals a browser gives a page, as they were before the stand-ins were put in */
  const replaced = new Map<string, PropertyDescriptor|undefined>();
  const clock = { now: START, perf: 1000 };
  /** what the scenario in progress has registered with the stand-in browser */
  let browser: Browser;
  let font: typeof import('../public/js/gfx/font.ts');
  let GLYPH_H: number;
  /** where a glyph stands in the font's atlas -> the character it is read as */
  const readAs = new Map<number, string>();
  let runs = 0;

  function standIn(name: string, value: unknown) {
    replaced.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
    Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
  }

  /** A canvas that paints nothing and remembers the glyphs of the font drawn on it, with where and in which colour. */
  class Canvas implements StandInCanvas {
    declare width: number;
    declare height: number;
    declare style: {};
    declare glyphs: Glyph[];
    declare tint: string|null;
    declare context: CanvasRenderingContext2D|null;

    constructor() {
      this.width = 1;
      this.height = 1;
      this.style = {};
      this.glyphs = [];
      /** the colour the whole canvas was filled with last: how the font tints a copy of its atlas */
      this.tint = null;
      this.context = null;
    }

    getContext() {
      if (this.context) return this.context;
      const canvas = this;
      const shift = { x: 0, y: 0 };
      const own: {fillStyle: unknown, [name: string|symbol]: unknown} = {
        canvas,
        fillStyle: '#000',
        setTransform(a: number, b: number, c: number, d: number, e: number, f: number) {
          shift.x = e;
          shift.y = f;
        },
        fillRect(x: number, y: number, w: number, h: number) {
          // (a fill that is no colour — a gradient, a pattern — tints nothing)
          if (x === 0 && y === 0 && w === canvas.width && h === canvas.height) canvas.tint = typeof this.fillStyle === 'string' ? this.fillStyle : null;
        },
        // (drawn whole, a picture is handed with a place alone: the first two numbers; what follows is there only for a part of one)
        drawImage(source: Partial<StandInCanvas>|null, sx: number, sy: number, sw?: number, sh?: number, dx?: number, dy?: number, dw = sw, dh = sh) {
          // a glyph: a strip of a tinted copy of the atlas, as high as the font; drawn `scale` times larger
          if (dy === undefined || !source || !source.tint || source.height !== GLYPH_H || sh !== GLYPH_H) return;
          // (with a `dy`, everything before it was given too)
          canvas.glyphs.push({ at: sx, w: dw!, x: dx! + shift.x, y: dy + shift.y, color: source.tint, scale: dh! / GLYPH_H });
        },
        getImageData: (x: number, y: number, w: number, h: number) => ({ data: new Uint8ClampedArray(Math.max(0, w * h * 4)), width: w, height: h }),
        createLinearGradient: () => ({ addColorStop: noop }),
        createRadialGradient: () => ({ addColorStop: noop }),
        createPattern: () => ({}),
        measureText: () => ({ width: 0 }),
      };
      // Whatever a page asks of a context, this one has: what is not written out above does nothing.
      // That is why it is handed out as a whole context, which the compiler cannot see for itself.
      this.context = new Proxy(own, {
        get: (target, name) => (name in target ? target[name] : noop),
        set: (target, name, value) => {
          target[name] = value;
          return true;
        },
      }) as unknown as CanvasRenderingContext2D;
      return this.context;
    }

    toDataURL() {
      return 'data:,';
    }

    addEventListener(type: string, listener: Listener) {
      browser.listeners.canvas.push([type, listener]);
    }

    setPointerCapture() {}

    getBoundingClientRect() {
      return { left: 0, top: 0 };
    }
  }

  /** Anything of a page that is asked for and not looked at: an element with whatever is wanted of it. */
  const element = (): Part => new Proxy<Part>({ hidden: true, classList: { toggle: noop, add: noop, remove: noop }, style: {}, dataset: {}, textContent: '' }, {
    get: (target, name) => (name in target ? target[name] : name === 'querySelector' || name === 'closest' ? () => element() : name === 'querySelectorAll' ? () => [] : noop),
    set: (target, name, value) => {
      target[name] = value;
      return true;
    },
  });

  before(async () => {
    class MovedDate extends RealDate {
      constructor(...args: unknown[]) {
        if (args.length === 0) super(clock.now);
        // (a date is made of a moment or of its parts, and the compiler wants to know which: here it is made of whatever the page made it of)
        else super(...args as ConstructorParameters<typeof Date>);
      }

      static now() {
        return clock.now;
      }
    }
    standIn('Date', MovedDate);
    standIn('performance', { now: () => clock.perf });
    standIn('window', globalThis);
    standIn('addEventListener', (type: string, listener: Listener) => browser.listeners.window.push([type, listener]));
    // what the page asks of the device: whether it is touched rather than pointed at, and whether its person wants less motion
    standIn('matchMedia', (query: string) => ({ matches: /pointer:\s*coarse/.test(query) ? browser.touch : /reduced-motion/.test(query) ? browser.calm : false }));
    standIn('localStorage', { getItem: () => (browser.prefs ? JSON.stringify(browser.prefs) : null), setItem: noop });
    // what a visit remembers: here, whether its machine has been switched on already
    standIn('sessionStorage', {
      getItem(key: string) {
        if (browser.forgetful) throw new Error('this browser keeps nothing');
        return browser.visit.has(key) ? browser.visit.get(key) : null;
      },
      setItem(key: string, value: unknown) {
        if (browser.forgetful) throw new Error('this browser keeps nothing');
        browser.visit.set(key, String(value));
      },
    });
    standIn('requestAnimationFrame', (frame: (now: number) => void) => {
      browser.frame = frame;
      return 1;
    });
    standIn('setInterval', (work: () => void, every: number) => {
      browser.timers.push({ work, every, next: clock.perf + every });
      return browser.timers.length;
    });
    // (what the page puts off is done when the stand-in clock gets there, not when the real one does)
    standIn('setTimeout', (work: () => void, after = 0) => {
      browser.timers.push({ work, every: Infinity, next: clock.perf + after });
      return browser.timers.length;
    });
    standIn('clearTimeout', (id: number) => {
      if (browser.timers[id - 1]) browser.timers[id - 1].next = Infinity;
    });
    // what the page complains of is kept for the test, not printed among the results of the tests
    standIn('console', Object.create(console, { warn: { value: (...said: unknown[]) => browser.warnings.push(said.join(' ')) } }));
    standIn('fetch', async (url: string|URL) => {
      if (browser.down) throw new TypeError('Failed to fetch');
      if (String(url).startsWith('/api/tg/code')) return { ok: true, status: 200, json: async () => ({ windows: 'w', unix: 'u', sent: false, botUsername: null }) };
      // (how the computer is set up is no business of this stand-in: its town has nothing to tell of that)
      if (String(url).startsWith('/api/setup')) return { ok: false, status: 503, json: async () => ({ error: 'the stand-in town tells nothing of its settings' }) };
      // the stream of states: the test says what comes down it, and when
      return { ok: true, status: 200, body: { getReader: () => ({ read: () => new Promise(resolve => browser.reads.push(resolve)) }) } };
    });
    standIn('document', {
      // (whatever else the page asks for by its name is one thing for as long as the page lives: a test can look at it)
      getElementById: (id: string) => (id === 'screen' ? browser.screen : id === 'roster' ? browser.roster : (browser.named[id] = browser.named[id] || element())),
      createElement: (tag: string) => (tag === 'canvas' ? new Canvas() : element()),
      // (the body of the page is one thing for as long as the page lives: what the page marks on it stays)
      get body() {
        return browser.body;
      },
      documentElement: { style: { setProperty: noop } },
      title: '',
      activeElement: null,
    });
    standIn('location', { search: '', hash: '' });
    for (const name of ['innerWidth', 'innerHeight', 'devicePixelRatio']) standIn(name, 1);

    font = await import('../public/js/gfx/font.ts');
    ({ GLYPH_H } = font);
    // every character is drawn once on a canvas of its own, to learn where its glyph stands
    // (no page is open yet: this is a browser nothing has been asked of — it only has where to keep what is registered with it meanwhile)
    browser = { listeners: { window: [], canvas: [] }, timers: [], reads: [], warnings: [], named: {} } as Partial<Browser> as Browser;
    for (const character of ALPHABET) {
      const probe = new Canvas();
      font.drawText(probe.getContext(), character, 0, 0, '#010203');
      assert.equal(probe.glyphs.length, 1, `the stand-in canvas does not see the glyph of «${character}»`);
      if (!readAs.has(probe.glyphs[0].at)) readAs.set(probe.glyphs[0].at, character);
    }
  });

  after(() => {
    for (const [name, descriptor] of replaced) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else delete (globalThis as Record<string, unknown>)[name];
    }
  });

  /** A text as the stand-in canvas reads it back: letters that look alike in two alphabets are one glyph. */
  const read = (text: string) => [...String(text).toUpperCase()].map(character => {
    const probe = new Canvas();
    font.drawText(probe.getContext(), character, 0, 0, '#010203');
    return readAs.get(probe.glyphs[0].at);
  }).join('');

  /**
   * Opens the page.
   * @param how.telegram as the Mini App (tg.html) rather than the local page
   * @param how.window width and height of the window in CSS pixels, and its pixel density
   * @param how.touch fingers, not a mouse
   * @param how.firstLoad the first load of a visit: the machine is switched on before the town is shown
   *        (otherwise it has been already, as in a page loaded anew)
   * @param how.calm the person has asked their system for less motion
   * @param how.forgetful the browser lets a page remember nothing of a visit
   * @param how.prefs what the browser has kept of an earlier visit (the machine, the sound…)
   * @param how.settle how many seconds pass before the page is handed to the test
   */
  async function open({ telegram = false, demo = false, window: [width, height, density] = [800, 564, 1], touch = false, firstLoad = false, calm = false, forgetful = false, prefs = null, settle = 1 }: {
    telegram?: boolean;
    demo?: boolean;
    window?: [number, number, number];
    touch?: boolean;
    firstLoad?: boolean;
    calm?: boolean;
    forgetful?: boolean;
    prefs?: object|null;
    settle?: number;
  } = {}) {
    clock.now = START;
    browser = {
      telegram, touch, calm, forgetful, prefs, visit: new Map(firstLoad ? [] : [['agentograd.booted', '1']]), listeners: { window: [], canvas: [] }, timers: [], reads: [], warnings: [], named: {}, down: false, frame: null, screen: new Canvas(), lines: [],
      roster: { replaceChildren: (...items) => { browser.lines = items.map(item => item.textContent); } },
      body: { dataset: telegram ? { source: 'telegram' } : {}, classList: { toggle: noop } },
    };
    globalThis.innerWidth = width;
    globalThis.innerHeight = height;
    globalThis.devicePixelRatio = density;
    // (what the page reads of where it is: nothing else of a location is here)
    globalThis.location = { search: demo ? '?demo' : '', hash: telegram ? '#tgWebAppData=test-sign-in' : '' } as Location;
    await import(`${pageUrl('main.ts')}?opened=${++runs}`);
    /** Lets the page go on with what it was waiting for (an answer, a pause that is over). */
    const settled = async (turns = 5) => {
      for (let i = 0; i < turns; i++) await new Promise(resolve => setImmediate(resolve));
    };
    const page = {
      width: browser.screen.width,
      height: browser.screen.height,
      /**
       * Lets time pass, a tenth of a second at a time: the page's timers run, and it draws. (What the
       * page does once something it waits for has come is not done within this: see `pass`.)
       */
      run(seconds: number) {
        for (let i = 0; i < Math.round(seconds * 10); i++) {
          clock.perf += 100;
          clock.now += 100;
          for (const timer of browser.timers) {
            while (clock.perf >= timer.next) {
              timer.next += timer.every;
              timer.work();
            }
          }
          browser.screen.glyphs = [];
          browser.frame!(clock.perf);
        }
      },
      /**
       * Lets time pass as `run` does, and between its tenths of a second lets the page go on with
       * what it was waiting for: so it asks the server again when its pause is over.
       */
      async pass(seconds: number) {
        for (let i = 0; i < Math.round(seconds * 10); i++) {
          page.run(0.1);
          await settled(2);
        }
      },
      /** Sends a state down the stream, as the server (or the relay) would. */
      async tell(state: Partial<StreamState>) {
        for (let i = 0; i < 50 && !browser.reads.length; i++) await settled(1);
        assert.ok(browser.reads.length, 'the page is not listening to the stream');
        browser.reads.shift()!({ value: new TextEncoder().encode(`event: state\ndata: ${JSON.stringify({ serverTime: clock.now, ...state })}\n\n`), done: false });
        await settled();
        page.run(1);
      },
      /** The server is gone: the stream ends, and whoever asks for it again gets no answer. */
      async cut() {
        browser.down = true;
        for (const read of browser.reads.splice(0)) read({ value: undefined, done: true });
        await settled();
      },
      /** The server is there again: the page finds that out when it asks next. */
      back() {
        browser.down = false;
      },
      /** what the page has complained of (console.warn) */
      warnings: () => browser.warnings,
      /** a thing of the page that it asked for by its name (a sheet over the game): what the page has made of it */
      named: (id: string) => browser.named[id],
      /** what the page has marked on its body (which place it serves, which machine it is shown on) */
      marks: () => ({ ...browser.body.dataset }),
      press(code: string) {
        for (const [type, listener] of browser.listeners.window) {
          if (type === 'keydown') listener({ code, ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, preventDefault: noop });
        }
        page.run(0.5);
      },
      /** A click at a point of the picture, in game pixels. */
      click(x: number, y: number) {
        const pixel = width / browser.screen.width;
        const event = { clientX: (x + 0.5) * pixel, clientY: (y + 0.5) * pixel, pointerId: 1, pointerType: 'mouse' };
        for (const wanted of ['pointerdown', 'pointerup']) {
          for (const [type, listener] of browser.listeners.canvas) if (type === wanted) listener(event);
        }
        page.run(0.5);
      },
      /** The texts on the screen in the last picture drawn, outlines and shadows left out. */
      texts(): Text[] {
        const found: Text[] = [];
        let last: Text|null = null;
        for (const glyph of browser.screen.glyphs) {
          // (a pixel of the font stands between two letters of one text: as many pixels of the screen as the text is larger)
          const goesOn = last && glyph.color === last.color && glyph.y === last.y && glyph.scale === last.scale && glyph.x === last.right + 1 + glyph.scale;
          if (!goesOn) {
            last = { text: '', x: glyph.x, y: glyph.y, right: glyph.x - 1, color: glyph.color, scale: glyph.scale };
            found.push(last);
          }
          last!.text += readAs.get(glyph.at) || '\uFFFD';
          last!.right = glyph.x + glyph.w - 1;
        }
        // (an outline is the same text in near-black, a pixel away in every direction: it is not another text)
        return found.filter(entry => !/^#0{4}[0-9a-f]{2}$/i.test(entry.color) && entry.text.trim());
      },
      /** The texts whose top is at `y`, from left to right; the name of the town, which stands before them where there is room, left out. */
      row(y: number) {
        return page.texts().filter(entry => entry.y === y && entry.text !== read('АГЕНТОГРАД')).sort((a, b) => a.x - b.x).map(entry => entry.text);
      },
      has(text: string, where: {x?: number, y?: number} = {}) {
        const wanted = read(text);
        return page.texts().some(entry => entry.text === wanted && (where.y === undefined || entry.y === where.y) && (where.x === undefined || entry.x === where.x));
      },
      /** what a screen reader is told (the text mirror of the scene) */
      lines: () => browser.lines,
      /** what the visit has remembered (the page's sessionStorage) */
      visit: () => Object.fromEntries(browser.visit),
    };
    page.run(settle);
    return page;
  }

  const agent = (id: string): Sheet => ({
    id, role: 'main', parentId: null, title: 'Задача', agentType: null, finished: false, project: 'shop', branch: 'main', model: 'claude-fable-5-2', entrypoint: 'cli',
    phase: 'done', ended: 'completed', endId: `end-${id}`, endedAt: START - 60e3, error: null, limit: null, activity: null, pending: [], apiRetry: null, lastEventAt: START - 60e3, turnStartedAt: null, recent: [], turn: { calls: 0, failed: 0, files: 0 },
    report: null, letter: null, answer: null,
  });
  /** An overcast +3° in a city whose clock is `offsetMin` ahead of UTC. */
  const overcast = (offsetMin: number | null): Weather => ({
    sky: 'overcast', force: 0, tempC: 3, windKmh: 4, windFrom: 93, cloud: 100, snowCm: 0, south: false,
    sun: offsetMin === null ? null : { rise: 9, set: 17.5, offsetMin }, offsetMin, at: START - 5 * 60e3,
  });
  const clockAt = (date: Date) => `${WEEKDAYS[date.getUTCDay()]} ${String(date.getUTCHours()).padStart(2, '0')}:${String(date.getUTCMinutes()).padStart(2, '0')}`;
  /** What a clock that is `offsetMin` ahead of UTC shows at the moment the stand-in clock is at. */
  const clockThere = (offsetMin: number) => clockAt(new RealDate(clock.now + offsetMin * 60e3));
  const clockHere = () => clockThere(-new RealDate(clock.now).getTimezoneOffset());
  /** A city three hours ahead of this computer, wherever the tests are run: its clock is not the device's. */
  const AHEAD = -new RealDate(START).getTimezoneOffset() + 180;

  return {
    open,
    read,
    Canvas,
    /** the font of the page (gfx/font.ts), once the suite has begun */
    font: () => font,
    /** the stand-in clock: `now` is what the page takes for the time */
    clock,
    clockThere,
    clockHere,
    AHEAD,
    agent,
    overcast,
  };
}

export { standInPage, START };
