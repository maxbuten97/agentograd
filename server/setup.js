'use strict';

/**
 * Setting this computer up from the «Настройки» window of the town, for whoever would rather not
 * do it from a command line. What the window can do is what a person can do by hand:
 *
 *   the city of the weather     as --city, --city auto and --no-city of the programs;
 *   a bot of one's own          its token is written into the file of secrets of the project (.env);
 *   this computer in Telegram   the collector is given the code of whoever pressed Start by the link
 *                               that the relay of this computer makes (relay/local.js);
 *   what the collector sends    as its --detail, --digest and --show-city;
 *   letters to the agents       as its --letters: whether what the person writes to an agent from
 *                               Telegram is handed to it (server/letters.js);
 *   the word of a letter        as its --own-word: whether such a letter is the person's own word,
 *                               their consent included (server/lettersRule.js);
 *   the questions of the agents as its --questions: whether what an agent asks with variants to choose
 *                               from is put to the person in Telegram as well (server/asker.js);
 *
 * and after each of them the programs whose settings have changed are started anew by the keeper.
 *
 * The page is told how things stand and never a secret: not the token, not the code. What changes
 * anything is taken from the page of this very town only (see `guard`).
 */

const crypto = require('crypto');
const path = require('path');
const { HttpError, sendJson, readJson } = require('./http');
const { SettingsError, readSettings, saveSettings } = require('./settings');
const { cityAsked } = require('./args');
const { writeSecret } = require('./secrets');
const { LEVELS } = require('./redact');
const { failureReason } = require('./fetchFailure');
const { placeOf, setLetters, setOwnWord, lettersNow, HooksError } = require('./letters');
const { ROOT, SECRETS, environmentOf } = require('../keeper/programs');
const { stateDir, ask } = require('../keeper/control');
const { readConfig, ConfigError, isBotToken } = require('../relay/config');
const { localAuthorization } = require('../relay/local');

/**
 * @import { WeatherWatch } from './weather'
 * @import { SetupState } from '../types/setup'
 */

/**
 * The settings file as it is read here (server/settings.js): whatever is saved there, each field looked
 * at where it is used. Two of them are looked at in ways the compiler does not follow, and so are of
 * any type to it: `person` (whoever this computer reports for, { name, username }: each of the two is
 * read through `shown`) and `detail` (looked up among the levels there are).
 * @typedef {Record<string, unknown> & {person?: any, detail?: any}} Saved
 */

/** The variable of the file of secrets that holds the token of the bot. */
const TOKEN = 'TELEGRAM_BOT_TOKEN';
/** A name of a city longer than this is no name of a city. */
const CITY_MAX = 80;
/** How long a city that was named is looked for before the town is left as it was. */
const CITY_WAIT_MS = 12000;
/** How often the relay of this computer is asked whether somebody has pressed Start by its link. */
const TEND_MS = 3000;
/** The relay and the keeper are on this computer: an answer that takes longer than this is none. */
const LOCAL_TIMEOUT_MS = 2000;
/** What the page sends is a few short fields. */
const BODY_MAX = 4096;

/** What the person asked cannot be done; the message says why, in words for them. */
class Refusal extends Error {}

const pause = ms => new Promise(resolve => setTimeout(resolve, ms));

/** Whether two texts are the same, found out in a time that does not tell how much of them is. */
function same(given, wanted) {
  const [a, b] = [Buffer.from(String(given)), Buffer.from(wanted)];
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

/** A text of the settings file as it is shown: a string, or nothing. */
const shown = text => (typeof text === 'string' && text ? text : null);

/**
 * @param {object} options
 * @param {{weather: () => InstanceType<typeof WeatherWatch>|null, reopenWeather: (asked: ReturnType<typeof cityAsked>) => void}} options.town
 *        the town's own weather: the watch it has now, and a way to have it begin anew as asked
 * @param {string} [options.root] the folder of the project
 * @param {typeof globalThis.fetch} [options.fetch]
 * @param {() => number} [options.clock]
 * @param {import('./letters').Place} [options.letters] where letters are turned on and off; the usual places when not said
 */
function createSetup({ town, root = ROOT, fetch = globalThis.fetch, clock = Date.now, letters }) {
  /** what a request of the town's own page carries: told to the page with the state, and to nobody else */
  const pageKey = crypto.randomBytes(18).toString('base64url');
  const secretsFile = path.join(root, SECRETS);
  /**
   * Where letters are turned on and off. What a hook is to start is the collector of this folder, run
   * by the node that runs this town (the keeper runs both with one).
   */
  const lettersPlace = letters || placeOf(path.join(root, 'collector.js'));

  // ---- how things stand -----------------------------------------------------------------------

  /**
   * The settings file, as far as it can be read: one that cannot is said, and taken for an empty one.
   * @returns {{settings: Saved, trouble: string|null}}
   */
  function settingsNow() {
    try {
      return { settings: readSettings(), trouble: null };
    } catch (err) {
      if (!(err instanceof SettingsError)) throw err;
      return { settings: {}, trouble: err.message };
    }
  }

  /**
   * The Telegram side as its programs will find it when the keeper starts them: where its token
   * comes from, the token itself when it is one, and the port its relay listens on.
   * @returns {{from: 'none'|'file'|'environment', token: string|null, port: number|null, trouble: string|null}}
   */
  function telegramSide() {
    const env = environmentOf('tunnel', { root });
    const given = typeof env[TOKEN] === 'string' && env[TOKEN] !== '';
    const from = !given ? 'none' : process.env[TOKEN] ? 'environment' : 'file';
    try {
      const config = readConfig([], env);
      return { from, token: config.botToken, port: config.port, trouble: null };
    } catch (err) {
      if (!(err instanceof ConfigError)) throw err;
      // (no token at all is no trouble: the person has no bot yet)
      return { from, token: null, port: null, trouble: given ? err.message : null };
    }
  }

  /**
   * Asks the relay of this computer; null when it does not answer, or answers with a refusal.
   * @returns {Promise<any>} its answer, as it was parsed: what the relay says of its bot ({ bot, address,
   *          link, online }), or of whoever pressed Start ({ linked }) — see `thisComputer` of relay.js.
   *          It is the answer of another program: of any shape to the compiler, and read here field by field
   */
  async function askRelay(side, pathname, method) {
    try {
      const response = await fetch(`http://127.0.0.1:${side.port}${pathname}`, {
        method,
        headers: { authorization: localAuthorization(side.token) },
        signal: AbortSignal.timeout(LOCAL_TIMEOUT_MS),
      });
      return response.ok ? await response.json() : null;
    } catch (err) {
      return null;
    }
  }

  /** Whether an address of a relay is that of the relay of this computer. */
  function isLocalRelay(address, port) {
    if (typeof address !== 'string' || !URL.canParse(address)) return false;
    const { protocol, hostname, port: itsPort } = new URL(address);
    return protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(hostname) && Number(itsPort || 80) === port;
  }

  /** How the keeper's programs stand, by name; null when no keeper runs. */
  async function programsNow() {
    const status = await ask(stateDir(), 'status', LOCAL_TIMEOUT_MS).catch(() => null);
    return status && Array.isArray(status.programs) ? Object.fromEntries(status.programs.map(program => [program.name, program.state])) : null;
  }

  /**
   * The weather of the town: whose it is, and whether it is known.
   * @param {Saved} settings
   * @returns {SetupState['weather']}
   */
  function weatherNow(settings) {
    const watch = town.weather();
    // (none: there is no weather, and the program cannot find the place by itself: a clock set to no place)
    if (!watch) return { mode: settings.city === false ? 'off' : 'none', city: null, place: null, by: null, known: false };
    const named = watch.zone === null;
    return {
      mode: named ? 'named' : 'auto',
      city: named ? watch.city : null,
      place: watch.place ? watch.place.name : null,
      by: watch.place ? watch.by : null,
      known: watch.current(clock()) !== null,
    };
  }

  /**
   * What the page is told: how everything the window shows stands now.
   * @returns {Promise<SetupState>}
   */
  async function state() {
    const { settings, trouble } = settingsNow();
    const side = telegramSide();
    const [relay, programs] = await Promise.all([side.token ? askRelay(side, '/api/local/link', 'GET') : null, programsNow()]);
    const hasCode = Boolean(shown(settings.code));
    const here = hasCode && side.port !== null && isLocalRelay(settings.server, side.port);
    const person = settings.person && typeof settings.person === 'object' ? { name: shown(settings.person.name), username: shown(settings.person.username) } : null;
    return {
      trouble,
      weather: weatherNow(settings),
      telegram: {
        /** where the token of the bot comes from: there is none, the file of secrets, or the environment (not ours to change) */
        token: side.from,
        trouble: side.trouble,
        /** how the bot stands, as its relay tells; null when the relay does not answer */
        bot: relay ? relay.bot : null,
        /** the address Telegram opens the town at, when the relay has one */
        address: relay ? relay.address : null,
        /** the link that ties this computer to whoever presses Start by it: while the computer is tied to nobody */
        link: relay && !hasCode ? relay.link : null,
        /**
         * whom the collector of this computer reports to: nobody (null); the relay of this computer,
         * and then on whose behalf, as far as that is known; or a relay elsewhere, by its address
         */
        computer: !hasCode ? null : here ? { where: 'here', person, online: relay ? relay.online > 0 : null } : { where: 'elsewhere', server: shown(settings.server) },
      },
      sending: {
        detail: LEVELS.includes(settings.detail) ? settings.detail : 'names',
        digest: settings.digest === true,
        showCity: settings.showCity === true,
        /**
         * letters to the agents: whether the person has them on (`wanted`), whether the sessions of
         * Claude Code do get waiters now (`on`), and why that cannot be told, when it cannot (`trouble`);
         * and whether a letter is the person's own word (`ownWord`: their rule is among the rules of Claude Code)
         */
        letters: { wanted: settings.letters === true, ...lettersNow(lettersPlace, { questions: settings.questions === true }) },
        /** whether the questions an agent asks with variants are put to the person in Telegram as well (a part of the letters: on only while they are) */
        questions: settings.questions === true,
      },
      /** how the keeper's programs stand ({ server: 'running', tunnel: 'refused', … }); null: no keeper runs them */
      programs,
    };
  }

  // ---- what the person changes ----------------------------------------------------------------

  /**
   * Has the keeper start programs anew, with the settings they find now.
   * @returns {Promise<string[]|null>} those it started; null when there is no keeper to do it
   */
  async function restart(names) {
    const reply = await ask(stateDir(), 'restart', 30000, { programs: names }).catch(() => null);
    return reply && Array.isArray(reply.restarted) ? reply.restarted : null;
  }

  /**
   * What is said after a change when the programs that are to take it up were not started anew:
   * there is no keeper to do it, or the keeper that runs was told to keep other programs than these.
   */
  const taken = (restarted, names) => (restarted === null
    ? ' Смотритель сейчас не запущен: изменение вступит в силу, когда он будет запущен (ярлык «Агентоград» или node keeper.js start).'
    : names.every(name => restarted.includes(name)) ? '' : ' Смотритель запущен без этой программы: остановите его и запустите заново (node keeper.js stop, затем start).');

  /**
   * The city of the weather: { city: "<name>" } names it, { auto: true } has the program find it,
   * { off: true } is no weather at all. A city the weather service does not know, or cannot be
   * asked about now, changes nothing: the town keeps the weather it had.
   */
  async function setCity(body) {
    // (the collector has a weather watch of its own, for what it sends to Telegram: where the keeper
    // runs one, it is started anew to take the city up; where there is none, nothing is amiss)
    if (body.off === true) {
      town.reopenWeather(cityAsked({ '--no-city': true }));
      await restart(['collector']);
      return 'Погода выключена: ничего и ни у кого не запрашивается.';
    }
    const city = body.auto === true ? 'auto' : typeof body.city === 'string' ? body.city.trim() : '';
    // (a name that begins with a dash is a parameter of a command line, and no city)
    if (!city || city.length > CITY_MAX || city.startsWith('-') || /[\u0000-\u001f]/.test(city)) throw new Refusal('Назовите город: например «Казань» или «Берлин, США».');
    const asked = cityAsked({ '--city': city });
    town.reopenWeather(asked);
    if (asked.auto) {
      // The program finds the place by the zone of the computer's clock, and checks an address by it.
      // A clock set to no place (UTC) leaves it nothing to go by: then all is as it was (server/weather.js).
      const watch = town.weather();
      if (!watch || watch.zone === null) throw new Refusal('По часовому поясу этого компьютера город не определить: назовите его сами.');
      await restart(['collector']);
      return 'Город определяется сам: по интернет-адресу компьютера, а за VPN — по часовому поясу.';
    }
    // the watch looks the city up; it is kept only once it is found (that is when it is saved, too)
    const watch = town.weather();
    for (const until = clock() + CITY_WAIT_MS; watch && !watch.place && !watch.notFound && !watch.failing && clock() < until;) await pause(100);
    if (watch && watch.place) {
      await restart(['collector']);
      return `Город городка: ${watch.place.name}.`;
    }
    // as it was: what is saved has not changed, and the town goes back to it
    town.reopenWeather(cityAsked({}));
    throw new Refusal(watch && watch.notFound
      ? `Город «${city}» не найден на open-meteo.com. Проверьте название или уточните страну: «Город, Страна».`
      : 'Служба погоды open-meteo.com сейчас не отвечает, поэтому город проверить не удалось. Попробуйте чуть позже.');
  }

  /**
   * Unties the collector of this computer from whoever it reports for, when that is to the relay of
   * this computer. Whoever may have pressed Start by a link of the relay meanwhile pressed it while
   * the computer was tied: that is taken from the relay and dropped, so that the next tie is made by
   * a Start that comes after this.
   * @returns {Promise<boolean>} whether there was such a tie
   */
  async function untieHere(side) {
    const { settings } = settingsNow();
    if (!shown(settings.code) || side.port === null || !isLocalRelay(settings.server, side.port)) return false;
    if (side.token) await askRelay(side, '/api/local/link/take', 'POST');
    // Letters go with the tie: they were turned on for the person the computer reported for, and no
    // hook of ours stays in the sessions of a computer that reports for nobody.
    try {
      setLetters(false, lettersPlace);
    } catch (err) {
      if (!(err instanceof HooksError)) throw err;
      console.error(`Подключение: хуки сообщений агентам остались в настройках Claude Code. ${err.message}`);
    }
    saveSettings({ code: null, server: null, person: null, letters: null, questions: null });
    return true;
  }

  /**
   * A bot of one's own: { token: "<the token @BotFather gave>" } connects it, { token: null } takes
   * it away again (and with it this computer's tie to whoever it reports for through that bot).
   */
  async function setToken(body) {
    const side = telegramSide();
    if (side.from === 'environment') throw new Refusal(`Токен бота задан переменной окружения ${TOKEN}: отсюда его не изменить.`);
    if (body.token === null) {
      // (the tie is undone while the port of the relay is still known: by the settings the token goes with)
      const untied = await untieHere(side);
      writeSecret(secretsFile, TOKEN, null);
      const names = untied ? ['tunnel', 'collector'] : ['tunnel'];
      return `Telegram отключён: токен бота убран из файла ${SECRETS}.${taken(await restart(names), names)}`;
    }
    const token = typeof body.token === 'string' ? body.token.trim() : '';
    if (!isBotToken(token)) throw new Refusal('Это не похоже на токен бота. Он выглядит так: 123456789:AAE… — скопируйте его целиком из сообщения @BotFather.');
    writeSecret(secretsFile, TOKEN, token);
    return `Токен сохранён в файле ${SECRETS}. Запускаю бота: это занимает несколько секунд.${taken(await restart(['tunnel']), ['tunnel'])}`;
  }

  /** { untie: true }: this computer reports for nobody any more, until somebody presses Start by the link again. */
  async function setComputer(body) {
    if (body.untie !== true) throw new Refusal('Неизвестное действие.');
    if (!(await untieHere(telegramSide()))) throw new Refusal('Этот компьютер и не был привязан через своего бота.');
    return `Компьютер отвязан.${taken(await restart(['collector']), ['collector'])}`;
  }

  /**
   * What the collector sends: { detail: 'none'|'names'|'full', digest: boolean, showCity: boolean };
   * whether it takes letters for the agents: { letters: boolean }; and whether the agents' questions
   * are put to the person in Telegram too: { questions: boolean }; any of them.
   */
  async function setSending(body) {
    // Everything that is asked for is looked at before anything is done: a request that cannot be
    // taken whole changes nothing.
    for (const name of ['letters', 'questions', 'digest', 'showCity']) {
      if (body[name] !== undefined && typeof body[name] !== 'boolean') throw new Refusal('Неизвестное значение.');
    }
    if (body.detail !== undefined && !LEVELS.includes(body.detail)) throw new Refusal(`Уровень деталей должен быть одним из: ${LEVELS.join(', ')}.`);
    const { settings } = settingsNow();
    const letters = body.letters !== undefined ? body.letters : settings.letters === true;
    const questions = body.questions !== undefined ? body.questions : settings.questions === true;
    // (the answers come the way letters do: without letters there is nothing to hold a question for)
    if (body.questions && !letters) throw new Refusal('Сначала включите сообщения агентам.');

    const changes = {};
    let said = 'Сохранено.';
    // The hooks of Claude Code are made to agree with it here, at once: a collector that does not run
    // would not do it, and one that is started anew finds it done; the sessions that are open pick them
    // up. What cannot be done is said, and nothing is saved.
    if (body.letters !== undefined || (body.questions !== undefined && letters)) {
      try {
        setLetters(letters, lettersPlace, { questions });
      } catch (err) {
        if (!(err instanceof HooksError)) throw err;
        throw new Refusal(err.message);
      }
    }
    if (body.letters !== undefined) {
      changes.letters = body.letters || null;
      said = body.letters
        ? 'Сообщения агентам включены. Сессия Claude Code, открытая раньше, начнёт принимать их, когда закончит очередной ход; если не начнёт — откройте её заново.'
        : 'Сообщения агентам выключены.';
    }
    if (body.questions !== undefined) {
      changes.questions = body.questions || null;
      said = body.questions
        ? 'Готово: вопросы агентов с вариантами ответа будут приходить и в Telegram, кнопками. В окне сессии вопрос остаётся как был: ответить можно там или в Telegram, кто первый.'
        : 'Выключено: вопросы агентов остаются только в окне сессии.';
    }
    if (body.detail !== undefined) changes.detail = body.detail;
    // (kept in the file only while they are on: see server/collector.js)
    for (const name of ['digest', 'showCity']) if (body[name] !== undefined) changes[name] = body[name] || null;
    if (!Object.keys(changes).length) throw new Refusal('Нечего менять.');
    saveSettings(changes);
    return `${said}${taken(await restart(['collector']), ['collector'])}`;
  }

  /**
   * Whether a letter is the person's own word: { on: boolean }. Their rule is put among their rules of
   * Claude Code, or taken away, here and at once; it is kept nowhere else, and the waiters look at
   * that very file: no setting is saved for it, and no program is started anew.
   */
  async function setWord(body) {
    if (typeof body.on !== 'boolean') throw new Refusal('Неизвестное значение.');
    // (it is a word about letters: on a computer that takes none there is nothing to give it to)
    if (body.on && settingsNow().settings.letters !== true) throw new Refusal('Сначала включите сообщения агентам.');
    try {
      setOwnWord(body.on, lettersPlace);
    } catch (err) {
      if (!(err instanceof HooksError)) throw err;
      throw new Refusal(err.message);
    }
    return body.on
      ? 'Готово: сообщение из Telegram теперь ваше слово. Правило записано в ваши правила Claude Code. Сессия читает их, когда её открывают: открытые раньше откройте заново.'
      : 'Выключено: правило убрано. Сообщение из Telegram снова вопрос или поручение, но не согласие.';
  }

  /**
   * Ties this computer to whoever has pressed Start by the link of its relay, if somebody has: the
   * collector gets their code, and is started anew with it. Done on a timer of its own, so that it
   * happens whether or not the window is still open.
   */
  async function tend() {
    const { settings } = settingsNow();
    if (shown(settings.code)) return; // (tied already: by the window, or by a command of the person)
    const side = telegramSide();
    if (!side.token) return;
    const answer = await askRelay(side, '/api/local/link/take', 'POST');
    const linked = answer && answer.linked;
    if (!linked || typeof linked.code !== 'string') return;
    saveSettings({ code: linked.code, server: `http://localhost:${side.port}`, person: { name: shown(linked.name), username: shown(linked.username) } });
    console.log(`Подключение: этот компьютер привязан в Telegram${shown(linked.username) ? ` к @${linked.username}` : ''}. Запускаю сборщик.`);
    await restart(['collector']);
  }

  let tending = false;
  const timer = setInterval(() => {
    if (tending) return;
    tending = true;
    tend().catch(err => console.error(`Подключение: не удалось привязать компьютер (${failureReason(err)}).`)).finally(() => {
      tending = false;
    });
  }, TEND_MS);
  timer.unref();

  // ---- the requests of the page ---------------------------------------------------------------

  /**
   * A request that changes something is taken only from the page of this town: it carries the key
   * that page was told, says JSON (which a page of another site cannot send here without asking
   * first, and is not allowed when it asks), and, where the browser says where it comes from, comes
   * from this very address.
   */
  function guard(req) {
    const origin = req.headers.origin;
    if (origin !== undefined && origin !== `http://${req.headers.host}`) throw new HttpError(403, 'origin');
    const site = req.headers['sec-fetch-site'];
    if (site !== undefined && site !== 'same-origin') throw new HttpError(403, 'origin');
    if (!/^application\/json\s*(;|$)/i.test(req.headers['content-type'] || '')) throw new HttpError(415, 'JSON');
    const key = req.headers['x-agentograd-setup'];
    if (typeof key !== 'string' || !same(key, pageKey)) throw new HttpError(403, 'key');
  }

  const ACTIONS = { '/api/setup/city': setCity, '/api/setup/telegram': setToken, '/api/setup/computer': setComputer, '/api/setup/sending': setSending, '/api/setup/word': setWord };
  /**
   * One change at a time. (A change takes a moment: a city is looked up, programs are started anew.
   * Two of them at once, from two windows of the town, would undo each other half way.)
   */
  let changing = false;

  /**
   * Answers a request for /api/setup or something under it.
   * @returns {Promise<void>}
   */
  async function handle(req, res, pathname) {
    try {
      if (pathname === '/api/setup') {
        if (req.method !== 'GET') throw new HttpError(405, 'method');
        return sendJson(res, 200, { key: pageKey, ...(await state()) });
      }
      const action = Object.hasOwn(ACTIONS, pathname) ? ACTIONS[pathname] : null;
      if (!action) throw new HttpError(404, 'not found');
      if (req.method !== 'POST') throw new HttpError(405, 'method');
      guard(req);
      const body = await readJson(req, BODY_MAX);
      // (a settings file that cannot be read can be neither gone by nor written into: that is what is said)
      const { trouble } = settingsNow();
      if (trouble) throw new SettingsError(trouble);
      if (changing) throw new Refusal('Предыдущее изменение ещё применяется: подождите несколько секунд.');
      changing = true;
      let said;
      try {
        said = await action(body);
      } finally {
        changing = false;
      }
      return sendJson(res, 200, { said, ...(await state()) });
    } catch (err) {
      if (res.headersSent) return res.end();
      if (err instanceof Refusal) return sendJson(res, 400, { error: err.message });
      if (err instanceof SettingsError) return sendJson(res, 409, { error: err.message });
      if (err instanceof HttpError) return sendJson(res, err.status, { error: err.message });
      console.error('[agentograd] подключение:', err);
      return sendJson(res, 500, { error: 'Не получилось: сбой в программе. Что случилось, записано в журнале городка.' });
    }
  }

  return { handle, state, tend, stop: () => clearInterval(timer) };
}

module.exports = { createSetup };
