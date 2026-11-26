#!/usr/bin/env node
'use strict';

/**
 * Агентоград — relay: the public server behind the Telegram Mini App.
 *
 *   collectors (people's computers)  --POST /api/collector/push-->  relay  --SSE /api/tg/events-->  Mini App
 *
 *   GET  /                      the Mini App page (static files from ./public, entry tg.html)
 *   GET  /collector.js          the collector as one file, with this relay's address built in
 *   POST /api/collector/push    a report from a collector; "Authorization: Bearer <personal code>"
 *   POST /api/collector/letters the letters people wrote to the agents of that computer (relay/post.js); the same code
 *   GET  /api/tg/events         a person's town as server-sent events
 *   POST /api/tg/code           the command that connects a computer; { rotate, send }
 *   POST /api/tg/settings       { notify }
 *   GET  /api/local/link        for the computer the relay runs on: how the bot stands, and the link
 *   POST /api/local/link/take   that ties the computer to its person (relay/local.js); "Authorization: Local <key>"
 *   GET  /api/health            counters, nothing personal
 *
 * Mini App requests carry "Authorization: tma <Telegram initData>"; the signature in it says who
 * is asking, and every answer is built from that person's own entry only.
 *
 * Start:  node --env-file=.env relay.js        (see relay/config.js for the settings)
 *         node relay.js --dev                  (no Telegram: test sign-ins, loopback only)
 */

const http = require('http');
const path = require('path');
const { readConfig, ConfigError } = require('./relay/config');
const { loadTown } = require('./relay/town');
const { Store } = require('./relay/store');
const { Hub } = require('./relay/hub');
const { createCodes } = require('./relay/codes');
const { cleanFacts, cleanDay, cleanWeather, cleanPlace } = require('./relay/sanitize');
const { readSignIn, writeSignIn } = require('./relay/telegramAuth');
const { createNotifier } = require('./relay/notifier');
const { createStatusLine, createDayLines } = require('./relay/status');
const { pairingCommands } = require('./relay/pairing');
const { createBot, telegramApi } = require('./relay/bot');
const { createLocal } = require('./relay/local');
const { createPost } = require('./relay/post');
const { Threads } = require('./relay/threads');
const { buildCollector } = require('./relay/bundle');
const { createStaticHandler, send, MIME } = require('./server/static');
const { HttpError, sendJson, readJson } = require('./server/http');
const { endWithStarter } = require('./server/lifeline');

/**
 * The page runs inside Telegram: scripts only from here and from telegram.org (the Mini App
 * script), no requests anywhere else, and only Telegram's web client may frame it.
 */
const PAGE_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Content-Security-Policy': [
    "default-src 'self'",
    "script-src 'self' https://telegram.org",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data:",
    "connect-src 'self'",
    "frame-ancestors 'self' https://web.telegram.org https://*.telegram.org",
    "base-uri 'none'",
    "form-action 'none'",
  ].join('; '),
};

async function main() {
  let config;
  try {
    config = readConfig(process.argv.slice(2), process.env);
  } catch (err) {
    if (!(err instanceof ConfigError)) throw err;
    console.error(err.message);
    process.exit(2);
  }

  // the reading of fact sheets and the wording are the page's own
  const town = await loadTown();

  const store = new Store(config.dataDir);
  const codes = createCodes(store.secret());
  const hub = new Hub(config);
  const notifier = createNotifier(town);
  const statusOf = createStatusLine(town);
  const dayLines = createDayLines(town);
  const collectorProgram = buildCollector(config.publicUrl);
  const serveStatic = createStaticHandler(path.join(__dirname, 'public'), { index: 'tg.html', headers: PAGE_HEADERS });
  const streams = new Set();
  const lastReportAt = new Map();
  /** which message of the bot was about which agent: an answer to one is a letter to that agent */
  const threads = new Threads(config.dataDir);
  /** the letters on their way to people's computers; what becomes of each is told to its writer by the bot */
  const post = createPost({ outcome: (userId, letter, outcome) => bot && bot.settled(userId, letter, outcome) });

  function admit(userId) {
    if (config.allowUsers && !config.allowUsers.has(userId)) return 'closed';
    if (!store.get(userId) && store.users.size >= config.maxUsers) return 'full';
    return 'ok';
  }

  function forget(userId) {
    store.remove(userId);
    hub.forget(userId);
    notifier.forget(userId);
    lastReportAt.delete(userId);
    post.forget(userId);
    threads.forget(userId);
  }

  // (the tie to the computer this relay runs on: only where there is a bot to press Start in)
  const local = config.botEnabled ? createLocal({ botToken: config.botToken }) : null;
  const bot = config.botEnabled
    ? createBot({ api: telegramApi(config.botToken), config, store, codes, hub, admit, forget, statusOf, dayLines, local, post, threads })
    : null;

  const tell = (userId, messages) => {
    if (bot) for (const message of messages) bot.notify(userId, message);
  };

  /** Tells a person in Telegram about what just changed in their town, if anything deserves it. */
  function announce(userId, now) {
    const view = hub.view(userId, now);
    if (!view.collector.online) return; // an old report says nothing about what is happening now
    tell(userId, notifier.review(userId, view.agents, now, { watched: hub.isWatched(userId), weather: view.weather }));
  }

  // ---- collectors -----------------------------------------------------------------------------

  /** Whose collector is asking: by the personal code it carries. */
  function ownerOf(req) {
    const header = req.headers.authorization || '';
    const owner = header.startsWith('Bearer ') ? codes.read(header.slice(7)) : null;
    const user = owner ? store.get(owner.userId) : null;
    if (!user || user.generation !== owner.generation || admit(owner.userId) !== 'ok') throw new HttpError(401, 'code');
    return owner;
  }

  /** The name a computer gives itself among the computers of its person; null for what is no such name. */
  const machineOf = body => (typeof body.machine === 'string' && /^[\w-]{1,64}$/.test(body.machine) ? body.machine : null);

  async function acceptReport(req, res) {
    const owner = ownerOf(req);

    const arrivedAt = Date.now();
    if (arrivedAt - (lastReportAt.get(owner.userId) || 0) < config.minPushIntervalMs) throw new HttpError(429, 'slow down');
    lastReportAt.set(owner.userId, arrivedAt);

    const body = await readJson(req, config.maxBodyBytes);
    const now = Date.now();
    const machine = machineOf(body);
    // the sender's clock may be off: its timestamps are moved onto this server's clock
    const agents = cleanFacts(body.agents, Number.isFinite(body.sentAt) ? now - body.sentAt : 0);
    if (!machine || !agents) throw new HttpError(400, 'report');

    hub.accept(owner.userId, machine, agents, now, { day: cleanDay(body.day), weather: cleanWeather(body.weather), place: cleanPlace(body.place), letters: body.letters === true });
    announce(owner.userId, now);
    sendJson(res, 200, { ok: true });
  }

  /**
   * A collector asks for the letters written to the agents of its computer, and tells what became
   * of those it was given. With nothing for it, the answer waits for a letter (for a while).
   */
  async function handLetters(req, res) {
    const owner = ownerOf(req);
    const body = await readJson(req, 64 * 1024);
    const machine = machineOf(body);
    if (!machine) throw new HttpError(400, 'machine');
    sendJson(res, 200, { letters: await post.ask(owner.userId, machine, { wait: body.wait === true, have: body.have, done: body.done }) });
  }

  // ---- the Mini App ---------------------------------------------------------------------------

  function openStream(req, res, userId) {
    const write = view => {
      const user = store.get(userId);
      const settings = { notify: Boolean(user && user.notify), botCanWrite: Boolean(bot && user && user.started) };
      res.write(`event: state\ndata: ${JSON.stringify({ serverTime: Date.now(), ...view, settings })}\n\n`);
    };
    const leave = hub.watch(userId, write);
    if (!leave) throw new HttpError(429, 'too many windows');
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-store, no-transform',
      'X-Accel-Buffering': 'no',
      Connection: 'keep-alive',
    });
    res.write('retry: 2000\n\n');
    write(hub.view(userId, Date.now()));
    streams.add(res);
    req.on('close', () => {
      leave();
      streams.delete(res);
    });
  }

  const pairingOf = userId => pairingCommands(config.publicUrl, codes.issue(userId, store.get(userId).generation));

  async function miniApp(req, res, pathname) {
    const header = req.headers.authorization || '';
    const person = header.startsWith('tma ') ? readSignIn(header.slice(4), config.botToken, { maxAgeSec: config.signInMaxAgeSec }) : null;
    if (!person) throw new HttpError(401, 'sign-in');
    const admission = admit(person.id);
    if (admission !== 'ok') throw new HttpError(403, admission);
    const user = store.ensure(person.id, Date.now());

    if (pathname === '/api/tg/events') {
      if (req.method !== 'GET') throw new HttpError(405, 'method');
      return openStream(req, res, person.id);
    }
    if (req.method !== 'POST') throw new HttpError(405, 'method');
    const body = await readJson(req, 4096);

    if (pathname === '/api/tg/code') {
      if (body.rotate === true) store.update(person.id, { generation: user.generation + 1 });
      // sending is possible only when a bot runs here and Telegram lets it write to this person
      const sent = body.send === true && bot ? await bot.sendPairing(person.id) : false;
      return sendJson(res, 200, { ...pairingOf(person.id), sent, botUsername: bot ? bot.username : null });
    }
    if (pathname === '/api/tg/settings') {
      if (typeof body.notify === 'boolean') store.update(person.id, { notify: body.notify });
      hub.publish(person.id, Date.now());
      return sendJson(res, 200, { notify: store.get(person.id).notify });
    }
    throw new HttpError(404, 'not found');
  }

  // ---- the computer this relay runs on (relay/local.js) -----------------------------------------

  function thisComputer(req, res, pathname) {
    // (to whoever has no key there is nothing here: not even a door to knock at)
    if (!local || !local.allows(req.headers.authorization)) throw new HttpError(404, 'not found');

    // how the bot stands, where the town is open to Telegram, and the link that ties the computer to its person
    if (pathname === '/api/local/link' && req.method === 'GET') {
      return sendJson(res, 200, {
        bot: { state: bot.state, username: bot.username },
        address: config.miniAppReady ? config.publicUrl : null,
        link: bot.username ? `https://t.me/${bot.username}?start=${local.word}` : null,
        ...hub.counts(Date.now()),
      });
    }
    // whoever pressed Start by that link, with the code their collector reports by: handed over once
    if (pathname === '/api/local/link/take' && req.method === 'POST') {
      const person = local.take();
      const user = person ? store.get(person.id) : null;
      return sendJson(res, 200, { linked: user ? { name: person.name, username: person.username, code: codes.issue(person.id, user.generation) } : null });
    }
    throw new HttpError(404, 'not found');
  }

  // ---- routing --------------------------------------------------------------------------------

  async function route(req, res) {
    if (!URL.canParse(req.url, 'http://relay')) throw new HttpError(400, 'address');
    const { pathname } = new URL(req.url, 'http://relay');

    if (pathname === '/api/collector/push') {
      if (req.method !== 'POST') throw new HttpError(405, 'method');
      return acceptReport(req, res);
    }
    if (pathname === '/api/collector/letters') {
      if (req.method !== 'POST') throw new HttpError(405, 'method');
      return handLetters(req, res);
    }
    if (pathname.startsWith('/api/tg/')) return miniApp(req, res, pathname);
    if (pathname.startsWith('/api/local/')) return thisComputer(req, res, pathname);
    if (req.method !== 'GET' && req.method !== 'HEAD') throw new HttpError(405, 'method');
    if (pathname === '/api/health') {
      return sendJson(res, 200, { people: store.users.size, ...hub.counts(Date.now()), bot: bot ? bot.state : 'off', miniApp: config.miniAppReady });
    }
    if (pathname === '/collector.js') return send(res, 200, collectorProgram, MIME['.js']);
    return serveStatic(res, pathname);
  }

  const server = http.createServer((req, res) => {
    route(req, res).catch(err => {
      const expected = err instanceof HttpError;
      if (!expected) console.error('[ретранслятор]', err);
      if (res.headersSent) return res.end();
      if (expected && err.status === 413) res.on('finish', () => req.destroy());
      return sendJson(res, expected ? err.status : 500, { error: expected ? err.message : 'internal' });
    });
  });

  server.on('error', /** @param {NodeJS.ErrnoException} err */ err => {
    console.error(err.code === 'EADDRINUSE' ? `Порт ${config.port} уже занят. Другой порт задаётся переменной окружения PORT.` : err);
    process.exit(1);
  });

  setInterval(() => {
    const now = Date.now();
    hub.sweep(now);
    // "waits for approval" is inferred from time passing, so the towns are reviewed between reports too
    for (const [userId] of hub.reports(now)) announce(userId, now);
    // a limit of the account is lifted by the clock, whether or not anybody's computer reports by then
    for (const [userId, messages] of notifier.due(now)) tell(userId, messages);
    // a letter whose computer has fallen silent is lost: its writer is told
    post.sweep(now);
  }, 5000);
  setInterval(() => { for (const res of streams) res.write(': ping\n\n'); }, 15000);

  const shutdown = () => {
    if (bot) bot.stop();
    post.stop();
    store.flush();
    threads.flush();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
  // A program that runs this relay (tunnel.js) asks it to stop with a message: on Windows a signal
  // ends a process before it can save anything. If that program is gone, the relay stops as well:
  // nobody would restart it under the tunnel's next address.
  endWithStarter(shutdown);

  server.listen(config.port, config.host, () => {
    console.log(`Агентоград, ретранслятор: http://${config.host}:${config.port}`);
    if (config.dev) {
      console.log('РЕЖИМ ОТЛАДКИ: подписи входа можно подделать, поэтому сервер доступен только с этого компьютера.');
      const issuedAt = Math.floor(Date.now() / 1000);
      for (const id of [1001, 1002]) {
        store.ensure(String(id), Date.now());
        const signIn = writeSignIn({ id, first_name: `Отладка ${id}` }, config.botToken, issuedAt);
        console.log(`  житель ${id}: ${config.publicUrl}/#tgWebAppData=${encodeURIComponent(signIn)}&tgWebAppVersion=8.0&tgWebAppPlatform=tdesktop`);
        console.log(`    сборщик: node collector.js --server ${config.publicUrl} --code ${codes.issue(String(id), 1)}`);
      }
    } else if (config.miniAppReady) {
      console.log(`Адрес для Telegram: ${config.publicUrl}`);
    } else {
      console.log('PUBLIC_URL не задан (нужен https): Mini App в Telegram не откроется, работают бот, уведомления и сборщики с этого компьютера.');
    }
  });

  if (bot) {
    // (a Telegram that cannot be reached is tried again by the bot itself; what ends here is a token Telegram refuses)
    bot.start().then(
      me => console.log(`Бот: @${me.username}`),
      err => console.error(`Бот не запущен (${err.message}). Остальное работает; после исправления перезапустите сервер.`),
    );
  }
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
