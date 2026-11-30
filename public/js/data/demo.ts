/**
 * Demo source: invented sessions that produce the same fact sheets as the live server,
 * so the whole day of an agent (work, break, town, home, sleep) can be watched in a minute.
 */

import { seededRandom } from '../gfx/pixels.ts';
import { seasonOf } from '../sim/weather.ts';
import type { Sheet, Activity, Kind, Weather, Sky } from '../../../types/facts.ts';
import type { StreamState } from './stream.ts';

const SESSIONS = [
  { title: 'Корзина: скидки и промокоды', project: 'shop-frontend', model: 'claude-fable-5-2', entrypoint: 'claude-desktop', branch: 'feature/promo' },
  { title: 'Миграция базы на Postgres 17', project: 'billing-api', model: 'claude-opus-5-5', entrypoint: 'claude-vscode', branch: 'pg17' },
  { title: 'Починить нестабильные e2e-тесты', project: 'web-app', model: 'claude-fable-5-2', entrypoint: 'cli', branch: 'fix/flaky-tests' },
  { title: 'Новый лендинг к запуску', project: 'landing', model: 'claude-sonnet-5-5', entrypoint: 'claude-desktop', branch: 'main' },
  { title: 'Отчёт по продажам за квартал', project: 'analytics', model: 'claude-opus-5-5', entrypoint: 'claude-vscode', branch: 'report-q3' },
  { title: 'Обновить зависимости и линтер', project: 'mobile-app', model: 'claude-haiku-5-5', entrypoint: 'cli', branch: 'chore/deps' },
];

const FILES = ['app.tsx', 'server.ts', 'cart.ts', 'schema.sql', 'routes.py', 'README.md', 'api.ts', 'styles.css', 'utils.go', 'index.html', 'auth.ts', 'config.yaml'];
const COMMANDS = ['npm test', 'git status', 'npm run build', 'pytest -q', 'docker compose up -d', 'eslint .', 'go test ./...', 'npm install'];
const SEARCHES = ['useCart', 'TODO', 'handleSubmit', 'deprecated', 'priceWithDiscount'];
const QUERIES = ['postgres 17 migration guide', 'react use hook', 'playwright flaky tests', 'css container queries'];
const SITES = ['docs.python.org', 'developer.mozilla.org', 'github.com', 'postgresql.org'];
const HELPER_TASKS = ['Найти все вызовы API', 'Проверить тесты корзины', 'Собрать список зависимостей', 'Изучить схему базы', 'Сравнить варианты миграции'];
const QUESTIONS = ['Выкатывать сразу на прод?', 'Удалить старую таблицу?', 'Какой вариант дизайна оставить?'];
/** A call of a tool in an invented turn: what it is about and how long it takes. `fails`: the call fails; `helpers`: it starts that many helpers. */
type Call = {seconds: number, kind: Kind, tool: string, detail: string|null, fails?: boolean, helpers?: number};
/** A step of an invented turn: a pause to think (its `seconds` alone), or a call of a tool. */
type Step = {seconds: number, kind?: undefined} | Call;

/** As in the real fact sheets, a detail says what it is: the name of a file, or free text. */
const FILE_TOOLS = new Set(['Read', 'Edit', 'Write']);
/** @param step @returns */
const detailTypeOf = (step: Call): Activity['detailType'] => (step.detail == null ? null : FILE_TOOLS.has(step.tool) ? 'file' : 'text');

/** seconds of rest after a turn: short ones end in the lounge, long ones in bed */
const RESTS = [14, 44, 8, 75, 24, 95];

/**
 * The weather of the demo: a year's worth in a few minutes, each sky for WEATHER_SECONDS.
 * What falls is rain or snow by the season the calendar says it is; so is how warm it is.
 */
const WEATHER_SECONDS = 30;
/**
 * The skies of the show, in their order: a sky as a report names it, or 'wet' for whatever falls in the
 * season; how hard it falls; how much of the sky is covered (0..100); and how many degrees warmer than
 * an ordinary day of the month it is.
 */
const WEATHER_SHOW: Array<{sky: Sky|'wet', force: number, cloud: number, warmer: number}> = [
  { sky: 'clear', force: 0, cloud: 20, warmer: 2 },
  { sky: 'cloudy', force: 0, cloud: 55, warmer: 1 },
  { sky: 'wet', force: 2, cloud: 100, warmer: -2 },
  { sky: 'storm', force: 3, cloud: 100, warmer: -3 },
  { sky: 'overcast', force: 0, cloud: 95, warmer: -1 },
  { sky: 'clear', force: 0, cloud: 10, warmer: 3 },
  { sky: 'fog', force: 0, cloud: 100, warmer: -2 },
  { sky: 'wet', force: 1, cloud: 90, warmer: -1 },
];
/** Degrees of an ordinary day, by month (January first): below zero in the winter months, above it in the others. */
const USUAL_DEGREES = [-7, -5, 4, 10, 16, 21, 24, 22, 16, 9, 5, -4];

/** One turn as a list of steps: thinking pauses and tool calls with their durations in seconds. */
function writeTurn(random: () => number, traits: DemoSession['traits']): Step[] {
  const steps: Step[] = [];
  const pick = (list: string[]) => list[Math.floor(random() * list.length)];
  const between = (a: number, b: number) => a + random() * (b - a);
  const think = (a: number, b: number) => steps.push({ seconds: between(a, b) });
  const tool = (kind: Kind, name: string, detail: string|null, a: number, b: number, extra?: Pick<Call, 'fails'|'helpers'>) => steps.push({ kind, tool: name, detail, seconds: between(a, b), ...extra });

  think(1.5, 3);
  for (let i = 0, n = 6 + Math.floor(random() * 3); i < n; i++) {
    if (random() < 0.65) tool('research', 'Read', pick(FILES), 1.6, 3);
    else tool('research', 'Grep', pick(SEARCHES), 1.4, 2.4);
    if (random() < 0.4) think(0.6, 1.2);
  }
  tool('plan', 'TodoWrite', 'Составить план работ', 6, 8);
  think(1, 2);
  if (traits.web) {
    tool('web', 'WebSearch', pick(QUERIES), 4, 6);
    tool('web', 'WebFetch', pick(SITES), 4, 6);
    think(0.8, 1.5);
  }
  // the agent waits for its helpers for a while (long enough to go down to them), then goes on beside them
  if (traits.helpers) tool('delegate', 'Agent', pick(HELPER_TASKS), 8, 10, { helpers: 2 + Math.floor(random() * 2) });
  for (let i = 0, n = 3 + Math.floor(random() * 3); i < n; i++) {
    tool('code', random() < 0.25 ? 'Write' : 'Edit', pick(FILES), 2.5, 5);
    think(0.8, 1.8);
    if (random() < 0.45) {
      tool('terminal', 'Bash', pick(COMMANDS), 2, 3.5);
      think(0.6, 1.4);
    }
  }
  // every other time the tests fail first: a fix, and they are run again
  if (random() < 0.5) {
    tool('terminal', 'Bash', 'npm test', 5, 7, { fails: true });
    think(1, 1.8);
    tool('code', 'Edit', pick(FILES), 2.5, 4);
  }
  tool('terminal', 'Bash', 'npm test', 13, 17);
  think(1, 2);
  if (traits.asks) tool('ask', 'AskUserQuestion', pick(QUESTIONS), 7, 9);
  tool('code', 'Edit', pick(FILES), 2.5, 4);
  tool('report', 'mcp__ccd_turn__wrap_up', null, 1, 1.5);
  think(1.5, 2.5);
  return steps;
}

/** What session number `i` had done today before the demo began; as in a real report, the calls are the calls of all kinds. */
function dayBefore(i: number) {
  const kinds: Partial<Record<Kind, number>> = { research: 18 + i * 6, code: 14 + i * 5, terminal: 9 + i * 4, plan: 3, ...(i % 3 === 1 ? { web: 6 } : {}) };
  return {
    turns: 2 + i,
    workMs: (24 + i * 11) * 60e3,
    calls: Object.values(kinds).reduce((sum, calls) => sum + calls, 0),
    failed: i % 3,
    files: new Set(FILES.slice(0, 3 + i)),
    helperCalls: i % 3 === 0 ? 12 : 0,
    kinds,
  };
}

/** The part of a real report that sums up the sessions it does not list: the demo lists all of its own. */
const NO_REST = { sessions: 0, turns: 0, workMs: 0, calls: 0, failed: 0, files: 0, kinds: {}, helperCalls: 0 };

/**
 * An invented session: its sheet; what kind of work it does (`traits`); the turn it is in (`steps`: null
 * between turns; `index`: the step it is at); when its next step comes; how many times it has rested;
 * what it has done today; and, of its latest turn, the files that turn has changed and up to when the
 * time of the turn has been counted into its day (both begun anew with every turn).
 */
interface DemoSession {
  id: string;
  profile: typeof SESSIONS[number];
  traits: {web: boolean, helpers: boolean, asks: boolean};
  steps: Step[]|null;
  index: number;
  nextAt: number;
  rests: number;
  day: ReturnType<typeof dayBefore>;
  fact: Sheet;
  turnFiles: Set<string>;
  workedUntil: number;
}

/**
 * An invented helper: its sheet, when its next step comes, when its work ends, and when its sheet is
 * taken away (never, while it works).
 */
type DemoHelper = {nextAt: number, endsAt: number, goneAt: number, fact: Sheet};

export class DemoSource {
  declare connected: boolean;
  declare denied: boolean;
  declare meta: Partial<StreamState>;
  declare startedAt: number;
  declare random: () => number;
  declare helpers: DemoHelper[];
  declare helperCount: number;
  declare callCount: number;
  declare endCount: number;
  declare sessions: DemoSession[];

  /** @param now the moment the demo begins at */
  constructor(now: number) {
    this.connected = true;
    this.denied = false;
    /** what a server sends beside the sheets, invented: the day's report and the weather */
    this.meta = {};
    this.startedAt = now;
    this.random = seededRandom(20261119);
    this.helpers = [];
    this.helperCount = 0;
    /** every tool call has an id of its own, as in the real fact sheets, and so has every end of a turn */
    this.callCount = 0;
    this.endCount = 0;
    this.sessions = SESSIONS.map((profile, i) => ({
      id: `demo-${i + 1}`,
      profile,
      traits: { web: i % 3 === 1, helpers: i % 3 === 0, asks: i === 2 },
      steps: null,
      index: 0,
      nextAt: 0,
      rests: i,
      // the day so far, as the server's report would have it: everybody has done something before the demo begins
      day: dayBefore(i),
      turnFiles: new Set<string>(),
      workedUntil: now,
      fact: {
        id: `demo-${i + 1}`, role: 'main', parentId: null, title: profile.title, agentType: null, finished: false,
        project: profile.project, branch: profile.branch, model: profile.model, entrypoint: profile.entrypoint,
        phase: 'done', ended: 'completed', endId: `demo-start-${i}`, endedAt: now, error: null, limit: null, activity: null, pending: [], apiRetry: null,
        lastEventAt: now, turnStartedAt: null, recent: [], turn: { calls: 0, failed: 0, files: 0 },
        // (nobody of the demo runs into a limit, writes a report for Telegram or gets a letter: a real sheet says so with nulls)
        report: null, letter: null, answer: null,
      },
    }));
    // opening scene: some at work, the others at various stages of their time off
    const idleFor = [null, 20, null, 46, null, 80];
    this.sessions.forEach((session, i) => {
      if (idleFor[i] === null) {
        this.beginTurn(session, now - 1000);
      } else {
        // (their turn was over that long ago, and nothing was written since)
        session.fact.lastEventAt = now - idleFor[i] * 1000;
        session.fact.endedAt = session.fact.lastEventAt;
        session.nextAt = now + (6 + i * 5) * 1000;
      }
    });
    this.advance(now);
  }

  /** @param session @param at */
  beginTurn(session: DemoSession, at: number) {
    session.steps = writeTurn(this.random, session.traits);
    session.index = -1;
    session.nextAt = at;
    Object.assign(session.fact, { phase: 'thinking', ended: null, endId: null, endedAt: null, turnStartedAt: at, lastEventAt: at, turn: { calls: 0, failed: 0, files: 0 } });
    session.turnFiles = new Set();
    session.workedUntil = at;
  }

  /** Moves a session to its next step at time `at`. @param session @param at */
  step(session: DemoSession, at: number) {
    const fact = session.fact;
    if (!session.steps) return this.beginTurn(session, at);
    // the same counting the server does: the time of a turn is the day's as the turn goes on, …
    session.day.workMs += at - session.workedUntil;
    session.workedUntil = at;

    // the step that ends now gets its result (the same object is listed in `recent`)
    const ending = session.steps[session.index];
    if (ending && ending.kind && ending.fails) {
      // (the call that ends is the one the sheet shows as its activity)
      if (fact.activity) fact.activity.failed = true;
      fact.turn = { ...fact.turn, failed: fact.turn.failed + 1 };
      session.day.failed++;
    } else if (ending && ending.kind === 'code' && ending.detail !== null) {
      // … a file is changed by the call that went through, …
      session.turnFiles.add(ending.detail);
      session.day.files.add(ending.detail);
      fact.turn = { ...fact.turn, files: session.turnFiles.size };
    }

    session.index++;
    const step = session.steps[session.index];
    fact.lastEventAt = at;
    if (!step) {
      Object.assign(fact, { phase: 'done', ended: 'completed', endId: `demo-end-${++this.endCount}`, endedAt: at, pending: [] });
      session.day.turns++;
      session.steps = null;
      session.nextAt = at + RESTS[session.rests++ % RESTS.length] * 1000;
      return undefined;
    }
    if (step.kind) {
      const activity: Activity = { id: `demo-${++this.callCount}`, kind: step.kind, tool: step.tool, detail: step.detail, detailType: detailTypeOf(step), at, failed: false };
      fact.activity = activity;
      fact.recent = [...fact.recent, activity].slice(-14);
      Object.assign(fact, { phase: 'tool', pending: [activity] });
      // … and a call is counted when it is issued
      fact.turn = { ...fact.turn, calls: fact.turn.calls + 1 };
      session.day.calls++;
      session.day.kinds[step.kind] = (session.day.kinds[step.kind] || 0) + 1;
      for (let i = 0; i < (step.helpers || 0); i++) this.spawnHelper(session, at + i * 900);
    } else {
      Object.assign(fact, { phase: 'thinking', pending: [] });
    }
    session.nextAt = at + step.seconds * 1000;
    return undefined;
  }

  /** @param session the session the helper works for @param at */
  spawnHelper(session: DemoSession, at: number) {
    const random = this.random;
    this.helpers.push({
      nextAt: at,
      endsAt: at + (14 + random() * 12) * 1000,
      goneAt: Infinity,
      fact: {
        id: `${session.id}/helper-${++this.helperCount}`, role: 'sub', parentId: session.id,
        title: HELPER_TASKS[Math.floor(random() * HELPER_TASKS.length)], agentType: random() < 0.5 ? 'Explore' : 'general-purpose',
        finished: false, project: session.profile.project, branch: session.profile.branch, model: session.profile.model,
        entrypoint: session.profile.entrypoint, phase: 'thinking', ended: null, endId: null, endedAt: null, error: null, limit: null, activity: null,
        pending: [], apiRetry: null, lastEventAt: at, turnStartedAt: at, recent: [], turn: { calls: 0, failed: 0, files: 0 },
        report: null, letter: null, answer: null,
      },
    });
  }

  /** @param helper @param at */
  stepHelper(helper: DemoHelper, at: number) {
    const random = this.random;
    const fact = helper.fact;
    fact.lastEventAt = at;
    if (at >= helper.endsAt) {
      Object.assign(fact, { finished: true, phase: 'done', ended: 'completed', endId: `demo-end-${++this.endCount}`, endedAt: at, pending: [] });
      // like the real server, the sheet of a finished helper stays for a while: time to bring the report upstairs
      helper.goneAt = at + 24000;
      helper.nextAt = Infinity;
    } else if (fact.phase === 'tool') {
      Object.assign(fact, { phase: 'thinking', pending: [] });
      helper.nextAt = at + (600 + random() * 900);
    } else {
      const shell = random() < 0.35;
      const activity: Activity = {
        id: `demo-${++this.callCount}`,
        kind: shell ? 'terminal' : 'research',
        tool: shell ? 'Bash' : 'Read',
        detail: shell ? COMMANDS[Math.floor(random() * COMMANDS.length)] : FILES[Math.floor(random() * FILES.length)],
        detailType: shell ? 'text' : 'file',
        at,
        failed: false,
      };
      fact.activity = activity;
      fact.recent = [...fact.recent, activity].slice(-14);
      Object.assign(fact, { phase: 'tool', pending: [activity] });
      helper.nextAt = at + (1500 + random() * 1800);
    }
  }

  /** Lets everything happen that was to happen by `now`. @param now */
  advance(now: number) {
    for (const session of this.sessions) {
      while (now >= session.nextAt) this.step(session, session.nextAt);
    }
    for (const helper of this.helpers) {
      while (now >= helper.nextAt) this.stepHelper(helper, helper.nextAt);
    }
    this.helpers = this.helpers.filter(helper => now < helper.goneAt);
  }

  /** The weather report the server would send (server/forecast.ts `Weather`), invented. */
  weatherAt(now: number): Weather {
    const date = new Date(now);
    const frost = seasonOf(date) === 'winter';
    const show = WEATHER_SHOW[Math.floor((now - this.startedAt) / (WEATHER_SECONDS * 1000)) % WEATHER_SHOW.length];
    // in the frosty months what falls is snow, and a thunderstorm is a snowstorm
    const sky = show.sky === 'wet' ? (frost ? 'snow' : 'rain') : show.sky === 'storm' && frost ? 'snow' : show.sky;
    return {
      sky,
      force: show.force,
      tempC: USUAL_DEGREES[date.getMonth()] + show.warmer,
      windKmh: show.force ? 22 : 8,
      windFrom: 270,
      cloud: show.cloud,
      snowCm: frost ? 14 : 0,
      south: false,
      // (the demo town is nowhere: its sky and its clock go by this device)
      sun: null,
      offsetMin: null,
      at: now,
    };
  }

  /** Demo sessions are stamped with this device's own clock. */
  now() {
    return Date.now();
  }

  /** @param now @returns current fact sheets */
  read(now: number): Sheet[] {
    this.advance(now);
    const date = new Date(now);
    const two = (n: number) => String(n).padStart(2, '0');
    // what the server sends beside the sheets: the day's report and the weather
    this.meta = {
      day: {
        date: `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}`,
        sessions: this.sessions.map(({ id, profile, day }) => ({ id, project: profile.project, ...day, files: day.files.size, kinds: { ...day.kinds } })),
        rest: NO_REST,
      },
      weather: this.weatherAt(now),
    };
    return [...this.sessions.map(session => session.fact), ...this.helpers.map(helper => helper.fact)];
  }

  close() {}
}
