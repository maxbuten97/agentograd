/**
 * Агентоград — local server.
 *   GET /             the pixel town (static files from ./public)
 *   GET /api/state    current fact sheets of all agents (JSON)
 *   GET /api/events   the same, pushed as server-sent events whenever something changes
 *   GET /api/health   what the server is watching
 *   GET /api/setup    how this computer is set up; POST /api/setup/… changes it (server/setup.ts)
 *   GET /icon-<n>.png, /favicon.ico   the emblem of the town (server/icon.ts)
 *
 * It reads Claude Code transcripts on this machine and listens on 127.0.0.1. The one thing it asks
 * from anybody outside this computer is the weather of its town, from open-meteo.com: of the city it
 * was told (--city, or the «Подключение» window), or else of the city it finds the computer in (by
 * its internet address, asked from ipwho.is, or by its time zone); with --no-city, not even that
 * (see server/weather.ts). On this computer it speaks to the keeper and to the relay, when there are such.
 */

import http from 'http';
import path from 'path';
import config from './server/config.ts';
import { SessionWatcher } from './server/watcher.ts';
import { createStaticHandler, send, MIME } from './server/static.ts';
import { UsageError, readFlags, CITY_FLAGS, cityAsked, CITY_HELP } from './server/args.ts';
import { SettingsError } from './server/settings.ts';
import { openWeather } from './server/weather.ts';
import { cityOf } from './server/forecast.ts';
import { endWithStarter } from './server/lifeline.ts';
import { createSetup } from './server/setup.ts';
import * as icon from './server/icon.ts';
import type { WeatherWatch } from './server/weather.ts';
import type { Sheet } from './types/facts.ts';
import type { StreamState } from './types/stream.ts';

const HELP = `Агентоград: городок, в котором видно, чем заняты агенты Claude Code на этом компьютере.

${CITY_HELP}
  --help             эта справка

Порт задаётся переменной окружения PORT (сейчас ${config.port}).`;

/**
 * The page of the town holds a window that sets this computer up: no page of another site may show
 * it inside itself (and have a person press its buttons without seeing them).
 */
const PAGE_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'X-Frame-Options': 'DENY',
  'Content-Security-Policy': "frame-ancestors 'none'",
};

/** @returns `weather`: what was said of the city */
function parseArgs(argv: string[]): {weather: ReturnType<typeof cityAsked>, help: boolean} {
  const given = readFlags(argv, { ...CITY_FLAGS, '--help': 'switch' }, { '-h': '--help' });
  return { weather: cityAsked(given), help: Boolean(given['--help']) };
}

function main(argv: string[]) {
  let args;
  try {
    args = parseArgs(argv);
  } catch (err) {
    if (!(err instanceof UsageError)) throw err;
    console.error(`${err.message}\n\n${HELP}`);
    process.exitCode = 2;
    return;
  }
  if (args.help) {
    console.log(HELP);
    return;
  }

  const serveStatic = createStaticHandler(path.join(import.meta.dirname, 'public'), { headers: PAGE_HEADERS });
  const watcher = new SessionWatcher(config);
  const streams = new Set<http.ServerResponse>();
  let lastDiscovery = 0;
  let agents: Sheet[] = [];
  /** what the streams were last told, to tell them again only when it changes */
  let toldJson = '';

  /** The weather of the city this computer was told about; null when there is none. */
  let weather: WeatherWatch|null = null;
  /**
   * Begins watching the weather as asked: at start as the command line says, and anew whenever the
   * «Подключение» window names another city (the watch there was is stopped).
   * @param asked see server/args.ts cityAsked
   */
  function reopenWeather(asked: {city: string|null, auto: boolean, forget: boolean}) {
    if (weather) weather.stop();
    weather = null;
    try {
      weather = openWeather(asked);
    } catch (err) {
      if (!(err instanceof SettingsError)) throw err;
      // the town itself needs no settings: it runs, without the weather, and says why
      console.error(`${err.message} Погода не показывается.`);
    }
  }
  reopenWeather(args.weather);
  /** setting this computer up from the page (server/setup.ts) */
  const setup = createSetup({ town: { weather: () => weather, reopenWeather } });

  /** The weather of the town now, and the name of the city it is the weather of; nulls for what is not known. */
  const airNow = (now: number) => ({
    weather: weather ? weather.current(now) : null,
    place: weather && weather.place ? cityOf(weather.place) : null,
  });

  /**
   * `serverTime` is the clock the timestamps inside the fact sheets are measured against;
   * `day` is what every session did today (see SessionWatcher.dayReport);
   * `weather` is the weather of the town's city (server/weather.ts), or null when it is not known;
   * `place` is the name of that city, or null when there is none.
   */
  function payload() {
    const now = Date.now();
    return JSON.stringify({ serverTime: now, agents, day: watcher.dayReport(now), ...airNow(now) } satisfies StreamState);
  }

  function pushState(res: http.ServerResponse) {
    res.write(`event: state\ndata: ${payload()}\n\n`);
  }

  function tick() {
    const now = Date.now();
    if (now - lastDiscovery >= config.discoveryMs) {
      watcher.discover(now);
      lastDiscovery = now;
    }
    watcher.poll(now);
    const next = watcher.snapshot(now);
    const json = JSON.stringify([next, airNow(now)]);
    if (json === toldJson) return;
    agents = next;
    toldJson = json;
    for (const res of streams) pushState(res);
  }

  function safeTick() {
    try {
      tick();
    } catch (err) {
      // One unreadable transcript must not stop the monitor; the error is reported, the next tick retries.
      console.error('[agentograd] tick failed:', err);
    }
  }

  /** Only requests addressed to this machine by a loopback name are served (blocks DNS-rebinding reads). */
  const LOOPBACK_HOST = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i;

  const server = http.createServer((req, res) => {
    if (!LOOPBACK_HOST.test(req.headers.host || '')) return send(res, 403, 'Forbidden');
    // (a request that comes to a server names what it asks for: Node leaves that open only for what is no such request)
    if (req.url === undefined || !URL.canParse(req.url, 'http://localhost')) return send(res, 400, 'Bad request');
    const { pathname } = new URL(req.url, 'http://localhost');
    // (the one place where the page changes anything: it has its own rules about who may)
    if (pathname === '/api/setup' || pathname.startsWith('/api/setup/')) return setup.handle(req, res, pathname);
    if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, 'Method not allowed');

    if (pathname === '/api/state') return send(res, 200, payload(), MIME['.json']);

    if (pathname === '/api/health') {
      return send(res, 200, JSON.stringify({
        projectsDir: config.projectsDir,
        projectsDirFound: watcher.rootAvailable,
        trackedTranscripts: watcher.tracked.size,
        agents: agents.length,
        unparsedLines: watcher.badLines,
        windowHours: config.windowMs / 3600e3,
        // where the town stands, how that was found (named, by the address, by the time zone), and whether its weather is known now
        weather: weather ? { place: weather.place ? weather.place.name : null, by: weather.place ? weather.by : null, known: weather.current(Date.now()) !== null } : null,
      }), MIME['.json']);
    }

    if (pathname === '/api/events') {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-store, no-transform',
        Connection: 'keep-alive',
      });
      res.write('retry: 2000\n\n');
      pushState(res);
      streams.add(res);
      req.on('close', () => streams.delete(res));
      return undefined;
    }

    // the emblem of the town: the icon of the page, and of its window when it is shown in one of its own
    const emblem = icon.fileAt(pathname);
    if (emblem) return send(res, 200, emblem.body, emblem.type);

    return serveStatic(res, pathname);
  });

  server.on('error', (err: NodeJS.ErrnoException) => {
    if (err.code === 'EADDRINUSE') {
      console.error(`Порт ${config.port} уже занят: возможно, Агентоград уже запущен. Другой порт задаётся переменной окружения PORT.`);
    } else {
      console.error(err);
    }
    process.exit(1);
  });

  safeTick();
  setInterval(safeTick, config.pollMs);
  setInterval(() => { for (const res of streams) res.write(': ping\n\n'); }, 15000);
  // (started by the keeper: the town has nothing to save, it just ends with it)
  endWithStarter(() => process.exit(0));

  server.listen(config.port, config.host, () => {
    console.log(`Агентоград: http://localhost:${config.port}`);
    console.log(`Слежу за сессиями в ${config.projectsDir}`);
  });
}

main(process.argv.slice(2));
