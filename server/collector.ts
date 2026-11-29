/**
 * The collector: reads the Claude Code session logs of this computer (exactly like the local
 * server does) and sends the fact sheets, reduced to the chosen level of detail, to a relay.
 * It only makes outgoing requests; nothing on this computer is opened to the network.
 */

import crypto from 'crypto';
import config from './config.ts';
import { SessionWatcher } from './watcher.ts';
import { LEVELS, isLevel, redactFacts, redactDay } from './redact.ts';
import { failureReason } from './fetchFailure.ts';
import { UsageError, readFlags, CITY_FLAGS, cityAsked, CITY_HELP } from './args.ts';
import { SETTINGS_FILE, SettingsError, readSettings, saveSettings, forgetSettings } from './settings.ts';
import { openWeather } from './weather.ts';
import { cityOf } from './forecast.ts';
import { endWithStarter } from './lifeline.ts';
import { placeOf, setLetters, setOwnWord, lettersNow, HooksError } from './letters.ts';
import { letterboxAt } from './letterbox.ts';
import { createMailroom } from './mailroom.ts';
import type { Level } from './redact.ts';
import type { Sheet, Fact, Question } from '../types/facts.ts';
import type { Reported } from '../types/wire.ts';

/** Sent even when nothing changed, so the relay knows this computer is still there. */
const HEARTBEAT_MS = 15000;
const RETRY_MS = 5000;
const PUSH_TIMEOUT_MS = 10000;

const DETAIL_NOTES: Record<Level, string> = {
  none:'только вид занятия («пишет код», «выполняет команду»), без каких-либо названий',
  names: 'вид занятия и названия проектов, веток, файлов и инструментов; тексты команд и запросов не отправляются, заголовок сессии — только когда в одном проекте их открыто несколько (чтобы их различать)',
  full: 'всё, что видно в локальном городке: названия, тексты команд, запросов и заголовки всех сессий',
};

const HELP = `Сборщик Агентограда: отправляет на сервер, чем заняты агенты Claude Code на этом компьютере.

  --code <код>       личный код из бота (после первого запуска запоминается)
  --server <адрес>   адрес сервера Агентограда
  --detail <уровень> что отправлять: none, names (по умолчанию) или full
                       none  — ${DETAIL_NOTES.none}
                       names — ${DETAIL_NOTES.names}
                       full  — ${DETAIL_NOTES.full}
${CITY_HELP}
  --show-city        показывать название города в городке Telegram: тогда оно уходит на сервер
                     Агентограда (без этого параметра туда уходит только сама погода).
                     Запоминается; отменить: --hide-city
  --digest           присылать в Telegram выжимку отчёта агента, когда он закончил ход: его
                     собственный итог хода или начало отчёта, не длиннее 400 знаков. Тогда этот
                     текст уходит на сервер Агентограда, при любом уровне --detail.
                     Запоминается; отменить: --no-digest
  --letters          принимать сообщения, которые вы пишете агентам из Telegram, отвечая на
                     сообщения бота. Агент получает такое сообщение, как только закончит ход, и его
                     ответ уходит вам в Telegram целиком (тогда этот текст уходит на сервер
                     Агентограда). Для этого в настройки Claude Code добавляются два хука
                     (SessionStart и Stop); сессия, открытая раньше, начнёт принимать сообщения,
                     когда закончит очередной ход.
                     Запоминается; отменить: --no-letters
  --own-word         считать сообщение из Telegram вашим словом: агент примет в нём и «да» на
                     свой вопрос, и «коммить», как от вас в окне сессии. Без этого сообщение —
                     вопрос или поручение, но не согласие: так его помечает Claude Code. В ваши
                     правила Claude Code (папка rules рядом с его настройками) добавляется правило
                     от вашего имени; сессии, открытые раньше, нужно открыть заново. Кто получит
                     доступ к вашему Telegram, сможет распоряжаться агентами, как вы за
                     компьютером. Нужен --letters. Действует, пока не отмените: --no-own-word
  --questions        показывать в Telegram и вопросы агента с вариантами ответа: кнопками. В окне
                     сессии вопрос остаётся как был; ответить можно там или в Telegram, кто
                     первый. Для этого в настройки Claude Code добавляется ещё один хук
                     (PermissionRequest для AskUserQuestion), а текст вопроса и вариантов
                     уходит на сервер Агентограда при любом уровне --detail. Нужен --letters.
                     Запоминается; отменить: --no-questions
  --forget           удалить сохранённые настройки, все: код, адрес, город (${SETTINGS_FILE})
  --help             эта справка`;

/** The relay refused this collector for good (wrong code): retrying cannot help. */
class Rejected extends Error {}

/** How this program ends when it will not run with its settings: whoever started it need not start it again. */
const REFUSED = 2;

/** What the collector accepts on its command line (see readFlags of server/args.ts). */
const FLAGS = {
  '--code': 'value', '--server': 'value', '--detail': 'value', ...CITY_FLAGS,
  '--show-city': 'switch', '--hide-city': 'switch', '--digest': 'switch', '--no-digest': 'switch',
  '--letters': 'switch', '--no-letters': 'switch', '--own-word': 'switch', '--no-own-word': 'switch',
  '--questions': 'switch', '--no-questions': 'switch',
  '--forget': 'switch', '--help': 'switch',
} satisfies Record<string, 'value'|'switch'>;

function parseArgs(argv: string[]) {
  const given = readFlags(argv, FLAGS, { '-h': '--help' });
  for (const [on, off] of [['--show-city', '--hide-city'], ['--digest', '--no-digest'], ['--letters', '--no-letters'], ['--own-word', '--no-own-word'], ['--questions', '--no-questions']] as const) {
    if (given[on] && given[off]) throw new UsageError(`Параметры ${on} и ${off} вместе не имеют смысла: укажите один.`);
  }
  /** a switch that is remembered: said in this run to be on (true) or off (false), or not said (null) */
  const said = (on: keyof typeof FLAGS, off: keyof typeof FLAGS) => (given[on] ? true : given[off] ? false : null);
  return {
    code: given['--code'] || null,
    server: given['--server'] || null,
    detail: given['--detail'] || null,
    weather: cityAsked(given),
    /** whether the name of the city may go to the relay */
    showCity: said('--show-city', '--hide-city'),
    /** whether the gist of an agent's report may go to the relay */
    digest: said('--digest', '--no-digest'),
    /** whether letters from Telegram are taken for the agents of this computer */
    letters: said('--letters', '--no-letters'),
    /**
     * whether such a letter is the person's own word. Not kept with the settings: what remembers it
     * is the rule itself, among the person's rules of Claude Code (server/lettersRule.ts)
     */
    ownWord: said('--own-word', '--no-own-word'),
    /** whether the questions an agent asks with variants are held for Telegram as well (server/asker.ts) */
    questions: said('--questions', '--no-questions'),
    forget: Boolean(given['--forget']),
    help: Boolean(given['--help']),
  };
}

/** A text of the settings file: what stands there and is no text is taken for nothing said. */
const textOf = (saved: unknown): string|null => (typeof saved === 'string' && saved ? saved : null);

/**
 * The collector's own part of the settings file (server/settings.ts).
 * @param args what was said in this run (`parseArgs`)
 * @param saved what the file remembers: whatever stands there, each field looked at as it is taken
 * @param defaults `defaultServer`: the relay that handed this program out, when one did
 * @throws {UsageError} when there is no code, no address of a server, or no such level of detail
 */
function resolveSettings(args: ReturnType<typeof parseArgs>, saved: Record<string, unknown>, defaults: {defaultServer?: string}) {
  const code = args.code || textOf(saved.code);
  const server = String(args.server || saved.server || defaults.defaultServer || '').replace(/\/+$/, '');
  const detail = args.detail || saved.detail || 'names';
  if (!code) throw new UsageError('Нужен личный код: получите его в боте командой /code и передайте как --code <код>.');
  if (!/^https?:\/\//.test(server) || !URL.canParse(server)) {
    throw new UsageError('Нужен адрес сервера: --server https://…');
  }
  if (!isLevel(detail)) throw new UsageError(`Уровень деталей должен быть одним из: ${LEVELS.join(', ')}.`);
  return {
    code,
    server,
    detail,
    /** distinguishes several computers of one person */
    machine: textOf(saved.machine) || crypto.randomUUID(),
    /** the name of the town's city is sent along with its weather; kept in the file only while it is so */
    showCity: (args.showCity === null ? saved.showCity === true : args.showCity) || null,
    /** the gist of what an agent wrote at the end of its turn is sent with its sheet; kept likewise */
    digest: (args.digest === null ? saved.digest === true : args.digest) || null,
    /** letters people write to their agents from Telegram are taken here (server/letters.ts); kept likewise */
    letters: (args.letters === null ? saved.letters === true : args.letters) || null,
    /** the questions of the agents are held for Telegram too: a part of the letters; kept likewise */
    questions: (args.questions === null ? saved.questions === true : args.questions) || null,
  };
}

/**
 * The fact sheets as they leave this computer: reduced to what the person lets be sent, and each
 * saying whether a letter to its agent would be taken here now.
 * @param facts the sheets of the watcher
 * @param settings what the person lets be sent
 * @param takes whether a session takes letters now; null where letters are off
 * @param asked the question the agent of a session
 *        holds for its person now (server/asker.ts); null where questions are not held for Telegram
 */
function outgoing(facts: Sheet[], settings: {detail: Level, digest?: boolean|null}, takes: ((session: string) => boolean)|null, asked: ((session: string) => (Question|null))|null = null): Fact[] {
  return redactFacts(facts, settings.detail, { digest: settings.digest === true, letters: takes !== null })
    // (which of the sessions a letter would reach: only their own computer can tell, and only for agents)
    .map(fact => ({ ...fact, takesLetters: takes !== null && fact.role === 'main' && takes(fact.id) }))
    // What an agent asks its person, with the variants: sent where the person asked for exactly that,
    // at any level, like the answers to their letters. `asksHere` says that this computer does hold such
    // questions: whoever tells the person that an agent waits can wait a moment for the question itself.
    // (Of agents alone: a helper asks nobody.)
    .map(fact => {
      const asks = asked !== null && fact.role === 'main';
      return { ...fact, asksHere: asks, question: asks ? asked(fact.id) : null };
    });
}

/**
 * @param settings where the relay is, and who reports to it
 * @param report what goes to the relay besides who sends it and when (posted as a
 *        `CollectorReport` of types/wire.d.ts: with the name of this computer and the moment of the sending)
 */
async function push(settings: {server: string, code: string, machine: string}, report: Reported) {
  let response;
  try {
    response = await fetch(`${settings.server}/api/collector/push`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${settings.code}` },
      body: JSON.stringify({ machine: settings.machine, sentAt: Date.now(), ...report }),
      signal: AbortSignal.timeout(PUSH_TIMEOUT_MS),
    });
  } catch (err) {
    throw new Error(failureReason(err));
  }
  if (response.status === 401 || response.status === 403) throw new Rejected();
  if (!response.ok) throw new Error(`сервер ответил ${response.status}`);
  return response.json();
}

/**
 * @param argv command-line arguments
 * @param defaults `defaultServer`: set by the relay when it
 *        hands out this program; `program`: the file this program runs from, when it is one (server/program.ts)
 */
async function main(argv: string[], defaults: {defaultServer?: string, program?: string|null} = {}) {
  /** where letters are turned on and off; what a hook starts is this very program, when it runs from a file */
  const place = placeOf(defaults.program || null);
  let settings: ReturnType<typeof resolveSettings>;
  let asked;
  /** whether the person said in this run that a letter is their own word (true), or is not (false); null: they said nothing of it */
  let ownWord = null;
  try {
    const args = parseArgs(argv);
    if (args.help) {
      console.log(HELP);
      return;
    }
    if (args.forget) {
      forgetSettings();
      console.log('Сохранённые настройки удалены.');
      // (with the settings goes what they had turned on outside this program)
      try {
        setLetters(false, place);
      } catch (err) {
        if (!(err instanceof HooksError)) throw err;
        console.error(`Если сообщения агентам были включены, их хуки остались в настройках Claude Code. ${err.message}`);
      }
      return;
    }
    settings = resolveSettings(args, readSettings(), defaults);
    asked = args.weather;
    ownWord = args.ownWord;
    // (it is a word about letters: on a computer that takes none there is nothing to give it to)
    if (ownWord && !settings.letters) throw new UsageError('Параметр --own-word действует только вместе с сообщениями агентам: добавьте --letters.');
    // (the answers to the questions come the way letters do)
    if (args.questions && !settings.letters) throw new UsageError('Параметр --questions действует только вместе с сообщениями агентам: добавьте --letters.');
    // only the collector's own fields are written: whatever else the file remembers (the city) stays
    saveSettings(settings);
  } catch (err) {
    if (!(err instanceof UsageError || err instanceof SettingsError || err instanceof HooksError)) throw err;
    console.error(`${err.message}\n\n${HELP}`);
    process.exitCode = REFUSED;
    return;
  }

  // Letters are on or off as the person chose, whatever state the last run left: the hooks of Claude
  // Code and the letterbox are made to agree with the choice here, at every start.
  let mail: ReturnType<typeof createMailroom>|null = null;
  try {
    setLetters(settings.letters === true, place, { questions: settings.questions === true });
    if (settings.letters) mail = createMailroom({ server: settings.server, code: settings.code, machine: settings.machine, box: letterboxAt(place.lettersDir) });
  } catch (err) {
    if (!(err instanceof HooksError)) throw err;
    // (with letters off there is nothing that does not work: only that the file could not be looked into)
    if (settings.letters) console.error(`Сообщения агентам из Telegram сейчас не работают. ${err.message}`);
  }
  // The person's word on what a letter stands for is given, or taken back, only when they say so in
  // this very run: a start of the collector by itself changes nothing in their rules of Claude Code.
  // (Without letters there is no such rule to change: turning them off has taken it away.)
  if (mail && ownWord !== null) {
    try {
      setOwnWord(ownWord, place);
    } catch (err) {
      if (!(err instanceof HooksError)) throw err;
      console.error(`Правило о сообщениях из Telegram не изменено. ${err.message}`);
    }
  }

  console.log(`Агентоград, сборщик. Сервер: ${settings.server}`);
  console.log(`Отправляю: ${DETAIL_NOTES[settings.detail]}.`);
  console.log(`Читаю журналы в ${config.projectsDir}. Остановить: Ctrl+C.`);
  if (settings.digest) console.log('Когда агент заканчивает ход, отправляется выжимка его отчёта: бот пришлёт её в Telegram. Отменить: --no-digest.');
  if (mail) console.log('Принимаю сообщения агентам из Telegram: ответ агента на такое сообщение отправляется целиком. Отменить: --no-letters.');
  if (mail && settings.questions) console.log('Вопросы агентов с вариантами ответа показываю и в Telegram: ответить можно там или в окне сессии, кто первый. Отменить: --no-questions.');
  if (mail && lettersNow(place, { questions: settings.questions === true }).ownWord) console.log('Сообщение из Telegram считается вашим словом, с вашим согласием: так сказано в ваших правилах Claude Code. Отменить: --no-own-word.');

  const watcher = new SessionWatcher(config);
  /** the weather of this computer's town (the city named, or the one the program finds); null with --no-city: then nothing is asked or sent */
  const weather = openWeather(asked);
  // (said only where there is a weather to send a name with)
  if (settings.showCity && weather) console.log('Название города отправляется вместе с погодой: его видно в городке. Отменить: --hide-city.');
  let lastDiscovery = 0;
  let sentJson: string|null = null;
  let nextPushAt = 0;
  let busy = false;
  /** whether the last report reached the relay; null: none has been sent yet */
  let online: boolean|null = null;

  async function tick() {
    const now = Date.now();
    if (now - lastDiscovery >= config.discoveryMs) {
      watcher.discover(now);
      lastDiscovery = now;
    }
    watcher.poll(now);
    const agents = outgoing(watcher.snapshot(now), settings, mail && mail.takes, mail && settings.questions ? mail.asked : null);
    const air = weather ? weather.current(now) : null;
    // the name of the city leaves this computer only when the person said so (--show-city)
    const town = settings.showCity && weather && weather.place ? cityOf(weather.place) : null;
    // what the town would show differently: the agents and the weather (the day's totals change only with the agents)
    const json = JSON.stringify([agents, air, town]);
    if (busy || (json === sentJson && now < nextPushAt)) return;

    busy = true;
    try {
      await push(settings, { agents, day: redactDay(watcher.dayReport(now), settings.detail), weather: air, place: town, letters: mail !== null });
      sentJson = json;
      nextPushAt = Date.now() + HEARTBEAT_MS;
      if (online !== true) console.log(`На связи. Агентов сейчас: ${agents.filter(agent => agent.role === 'main').length}.`);
      online = true;
    } catch (err) {
      if (err instanceof Rejected) {
        console.error('Сервер не принял код. Получите новый в боте командой /code и запустите сборщик с ним.');
        process.exit(REFUSED);
      }
      sentJson = null;
      nextPushAt = Date.now() + RETRY_MS;
      if (online !== false) console.error(`Нет связи с сервером (${(err as Error).message}). Повторяю каждые ${RETRY_MS / 1000} с.`);
      online = false;
    } finally {
      busy = false;
    }
  }

  const safeTick = () => tick().catch(err => {
    // one unreadable transcript must not stop the collector: reported, and the next tick retries
    console.error('Сбой при чтении журналов:', err);
  });
  safeTick();
  setInterval(safeTick, config.pollMs);
  if (mail) mail.start();
  // (started by the keeper: the collector has nothing to save, it just ends with it)
  endWithStarter(() => process.exit(0));
}

export { main, outgoing };
