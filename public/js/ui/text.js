/**
 * Everything the town says about an agent, in Russian.
 * Pure text: used by the page and, on the relay, by the Telegram bot.
 */

import { lookup } from '../lookup.js';

/**
 * @import { Sheet, Activity } from '../../../types/facts.js'
 * @import { Intent } from '../sim/presence.js'
 */

/**
 * What a call of a tool is called. Most wordings stand by themselves ("ПРАВИТ ФАЙЛ") and take their
 * subject after a colon. A pair is a short label that needs its subject ("КОМАНДА: npm test"),
 * followed by what to say when the subject is not known ("ВЫПОЛНЯЕТ КОМАНДУ"): a collector can be
 * told to keep the texts of commands on its computer.
 */
const TOOL_PHRASES = lookup({
  Edit: 'ПРАВИТ ФАЙЛ',
  MultiEdit: 'ПРАВИТ ФАЙЛ',
  Write: 'ПИШЕТ ФАЙЛ',
  NotebookEdit: 'ПРАВИТ НОУТБУК',
  Read: ['ЧИТАЕТ', 'ЧИТАЕТ ФАЙЛ'],
  Grep: 'ИЩЕТ В КОДЕ',
  Glob: 'ИЩЕТ ФАЙЛЫ',
  LS: 'СМОТРИТ ПАПКУ',
  Bash: ['КОМАНДА', 'ВЫПОЛНЯЕТ КОМАНДУ'],
  PowerShell: ['КОМАНДА', 'ВЫПОЛНЯЕТ КОМАНДУ'],
  Monitor: 'СЛЕДИТ ЗА ПРОЦЕССОМ',
  BashOutput: 'ЧИТАЕТ ВЫВОД КОМАНДЫ',
  TaskOutput: 'ЧИТАЕТ ВЫВОД ЗАДАЧИ',
  TaskStop: 'ОСТАНАВЛИВАЕТ ЗАДАЧУ',
  KillShell: 'ОСТАНАВЛИВАЕТ КОМАНДУ',
  WebSearch: 'ИЩЕТ В СЕТИ',
  WebFetch: 'ЧИТАЕТ САЙТ',
  Agent: 'ЗОВЁТ ПОМОЩНИКА',
  Task: 'ЗОВЁТ ПОМОЩНИКА',
  Workflow: 'ЗАПУСКАЕТ КОНВЕЙЕР',
  SendMessage: 'ПИШЕТ ПОМОЩНИКУ',
  TodoWrite: 'ВЕДЁТ ПЛАН',
  EnterPlanMode: 'СОСТАВЛЯЕТ ПЛАН',
  ExitPlanMode: 'ЖДЁТ УТВЕРЖДЕНИЯ ПЛАНА',
  AskUserQuestion: 'СПРАШИВАЕТ ВАС',
  Skill: 'ПРИМЕНЯЕТ НАВЫК',
  ToolSearch: 'ИЩЕТ ИНСТРУМЕНТ',
  SubagentHandback: 'СДАЁТ ОТЧЁТ',
  SendUserFile: 'ОТПРАВЛЯЕТ ФАЙЛ',
  Artifact: 'ПУБЛИКУЕТ СТРАНИЦУ',
});

const KIND_PHRASES = lookup({
  code: 'ПИШЕТ КОД',
  research: 'ИЗУЧАЕТ КОД',
  terminal: 'ВЫПОЛНЯЕТ КОМАНДУ',
  web: 'РАБОТАЕТ В БРАУЗЕРЕ',
  delegate: 'РАБОТАЕТ С ПОМОЩНИКАМИ',
  plan: 'ВЕДЁТ ПЛАН',
  ask: 'ЖДЁТ ВАС',
  integration: 'РАБОТАЕТ С ИНСТРУМЕНТОМ',
  report: 'ПОДВОДИТ ИТОГ',
  compact: 'СЖИМАЕТ КОНТЕКСТ',
  other: 'РАБОТАЕТ С ИНСТРУМЕНТОМ',
});

/** Kinds of work as headings of the day's totals. */
const KIND_NAMES = lookup({
  code: 'КОД',
  research: 'ЧТЕНИЕ',
  terminal: 'КОМАНДЫ',
  web: 'СЕТЬ',
  delegate: 'ПОМОЩНИКИ',
  plan: 'ПЛАН',
  ask: 'ВОПРОСЫ',
  integration: 'ИНСТРУМЕНТЫ',
  report: 'ОТЧЁТЫ',
  other: 'ПРОЧЕЕ',
});

/** @param {string} kind a kind of work (`Kind` of types/facts.d.ts; any other name is "the rest") @returns {string} */
export const kindName = kind => KIND_NAMES[kind] || 'ПРОЧЕЕ';

/** @param {string} name */
const readable = name => String(name).replace(/[_-]+/g, ' ').trim();

/**
 * What an activity is called and what it is about.
 * The tool name and the detail may be absent: a collector can be told not to send them.
 * @param {Activity} activity
 * @returns {{phrase: string, detail: string|null}}
 */
function activityParts(activity) {
  const wording = TOOL_PHRASES[activity.tool];
  let detail = activity.detail || null;
  let phrase = Array.isArray(wording) ? wording[detail ? 0 : 1] : wording;
  if (!phrase && activity.tool && activity.tool.startsWith('mcp__')) {
    const [, server, tool] = activity.tool.split('__');
    phrase = activity.kind === 'integration' ? `ИНСТРУМЕНТ ${readable(server)}` : KIND_PHRASES[activity.kind];
    detail = detail || readable(tool || '') || null;
  }
  if (!phrase) phrase = KIND_PHRASES[activity.kind] || readable(activity.tool || '');
  return { phrase, detail };
}

/** "ПРАВИТ ФАЙЛ: app.js" @param {Activity|null} activity */
function describeActivity(activity) {
  if (!activity) return '';
  const { phrase, detail } = activityParts(activity);
  return (detail ? `${phrase}: ${detail}` : phrase) + (activity.failed ? ' (ОШИБКА)' : '');
}

/**
 * "правит файл: app.js" — the same for running text (a chat message): the wording in lower case, the subject as it is written.
 * @param {Activity} activity
 */
export function activityPhrase(activity) {
  const { phrase, detail } = activityParts(activity);
  return detail ? `${phrase.toLowerCase()}: ${detail}` : phrase.toLowerCase();
}

const ERRORS = lookup({
  rate_limit: 'ЛИМИТ ЗАПРОСОВ',
  invalid_request: 'ЗАПРОС ОТКЛОНЁН',
  server_error: 'СБОЙ СЕРВЕРА',
  authentication_failed: 'НЕТ АВТОРИЗАЦИИ',
});

/** @param {string|null} code what a turn ended with (`error` of a sheet) @returns {string} */
export const errorName = code => ERRORS[code] || readable(code || '');

// ---------------------------------------------------------------------------------------------
// The limits of the account (the readings of sim/presence.js limitAt and limitsAt)
// ---------------------------------------------------------------------------------------------

const LIMIT_NAMES = lookup({ hours: '5-ЧАСОВОЙ ЛИМИТ', week: 'НЕДЕЛЬНЫЙ ЛИМИТ', model: 'ЛИМИТ МОДЕЛИ', other: 'ЛИМИТ' });

/**
 * What a limit is called: "5-ЧАСОВОЙ ЛИМИТ", "ЛИМИТ FABLE 5.2".
 * @param {{kind: string, model: string|null}} limit
 */
export function limitName({ kind, model }) {
  return kind === 'model' && model ? `ЛИМИТ ${modelName(model)}` : LIMIT_NAMES[kind] || LIMIT_NAMES.other;
}

/**
 * How long is left, to the minute: "2 ДН 5 Ч", "2 Ч 14 МИН", "14 МИН".
 * @param {number|null} ms null when that is not known
 * @returns {string|null} null when it is less than a minute, or not known
 */
export function timeLeft(ms) {
  if (ms === null) return null;
  const minutes = Math.floor(Math.max(0, ms) / 60e3);
  if (minutes < 1) return null;
  if (minutes < 60) return `${minutes} МИН`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return minutes % 60 ? `${hours} Ч ${minutes % 60} МИН` : `${hours} Ч`;
  // (of days, the minutes say nothing)
  return hours % 24 ? `${Math.floor(hours / 24)} ДН ${hours % 24} Ч` : `${Math.floor(hours / 24)} ДН`;
}

/**
 * What stands in the way of a session whose turn a limit broke off: "5-ЧАСОВОЙ ЛИМИТ: ЕЩЁ 2 Ч 14 МИН".
 * @param {{kind: string, model: string|null, leftMs: number|null, lifted: boolean}} limit
 */
export function limitLine(limit) {
  const name = limitName(limit);
  if (limit.lifted) return `${name} СНЯТ: МОЖНО ПРОДОЛЖАТЬ`;
  if (limit.leftMs === null) return `${name} ИСЧЕРПАН`;
  const left = timeLeft(limit.leftMs);
  return left ? `${name}: ЕЩЁ ${left}` : `${name}: ВОТ-ВОТ СНИМУТ`;
}

/**
 * The limit that holds the town up, and until when: "5-ЧАСОВОЙ ЛИМИТ ДО 21:00".
 * @param {{kind: string, model: string|null}} limit
 * @param {string|null} until the moment it is lifted at, as the town's clock will show it (see untilText);
 *        null when that moment is not known
 */
export function limitUntil(limit, until) {
  return until === null ? `${limitName(limit)} ИСЧЕРПАН` : `${limitName(limit)} ДО ${until}`;
}

/**
 * The same with how long is left, worded from the fullest to the shortest, for whoever shows it to
 * take the first that fits: "5-ЧАСОВОЙ ЛИМИТ ДО 21:00 · ЕЩЁ 2 Ч 14 МИН" … "ЛИМИТ ДО 21:00".
 * @param {{kind: string, model: string|null, leftMs: number|null}} limit
 * @param {string|null} until as for limitUntil
 * @returns {string[]}
 */
export function limitNote(limit, until) {
  const whole = limitUntil(limit, until);
  const left = timeLeft(limit.leftMs);
  return [...new Set([left ? `${whole} · ЕЩЁ ${left}` : whole, whole, limitUntil({ kind: 'other', model: null }, until)])];
}

/**
 * The same for the roof sign, which is narrow: two lines it shows one after the other,
 * "ЛИМИТ" and "ДО 21:00".
 * @param {string|null} until as for limitNote
 * @returns {string[]}
 */
export const limitSign = until => ['ЛИМИТ', until === null ? 'ИСЧЕРПАН' : `ДО ${until}`];

/** What the roof sign says when a limit begins to hold the town up, and when its time is up. */
export const LIMIT_NEWS = { reached: 'ЛИМИТ ВЫШЕЛ', lifted: 'ЛИМИТ СНЯТ' };

/**
 * What the agent itself is doing, according to its transcript.
 * @param {Sheet} fact
 * @param {Intent} intent what its sheet comes to now (sim/presence.js)
 * @returns {string}
 */
export function statusLine(fact, intent) {
  switch (intent.mode) {
    case 'work':
      if (!intent.thinking) return describeActivity(fact.activity);
      if (fact.apiRetry) {
        const { attempt, max } = fact.apiRetry;
        return attempt && max ? `СБОЙ API, ПОВТОР ${attempt} ИЗ ${max}` : 'СБОЙ API, ПОВТОРЯЕТ ЗАПРОС';
      }
      return 'ДУМАЕТ…';
    case 'attention':
      if (intent.reason === 'approval') return `ПОХОЖЕ, ЖДЁТ ВАШЕГО РАЗРЕШЕНИЯ: ${describeActivity(intent.waitingFor)}`;
      return describeActivity(intent.waitingFor);
    case 'supervise':
      return `ЖДЁТ ПОМОЩНИКОВ: ${intent.helpers}`;
    case 'done':
      return 'ЗАДАНИЕ ВЫПОЛНЕНО';
    default:
      // (a turn a limit broke off: what the limit does now says more than that an error it was)
      if (intent.limit) return limitLine(intent.limit);
      if (fact.ended === 'completed') return 'ЗАКОНЧИЛ ХОД, ЖДЁТ НОВУЮ ЗАДАЧУ';
      if (fact.ended === 'interrupted') return 'ОСТАНОВЛЕН ВАМИ';
      if (fact.ended === 'error') return `ОШИБКА API: ${errorName(fact.error)}`;
      if (fact.phase === 'thinking' || fact.phase === 'tool') return 'ХОД НЕ ЗАВЕРШЁН, АКТИВНОСТИ НЕТ';
      return 'АКТИВНОСТИ НЕТ';
  }
}

const PLACES = lookup({
  desk: 'ОФИС · ЗА СТОЛОМ',
  archive: 'ОФИС · АРХИВ',
  server: 'ОФИС · СЕРВЕРНАЯ',
  board: 'ОФИС · У ДОСКИ',
  comms: 'КРЫША · УЗЕЛ СВЯЗИ',
  botbay: 'ОФИС · БОТ-ЦЕХ',
  dispatch: 'ОФИС · У СВОИХ РОБОТОВ',
  report: 'ОФИС · СДАЁТ ОТЧЁТ',
  garage: 'ОФИС · ГАРАЖ',
  bed: 'ДОМА · СПИТ',
});

const PASTIMES = lookup({
  coffee: 'ОФИС · ПЬЁТ КОФЕ',
  water: 'ОФИС · У КУЛЕРА',
  sofa: 'ОФИС · НА ДИВАНЕ',
  bench: 'ПАРК · НА СКАМЕЙКЕ',
  fountain: 'ПАРК · У ФОНТАНА',
  cafe: 'ГОРОД · В КАФЕ',
  arcade: 'ГОРОД · ИГРОВЫЕ АВТОМАТЫ',
  console: 'ДОМА · ИГРАЕТ В ПРИСТАВКУ',
  tv: 'ДОМА · СМОТРИТ ТЕЛЕВИЗОР',
  cook: 'ДОМА · ГОТОВИТ',
  tea: 'ДОМА · ПЬЁТ ЧАЙ',
  paint: 'ДОМА · РИСУЕТ',
  plants: 'ДОМА · ПОЛИВАЕТ ЦВЕТЫ',
});

const ON_THE_WAY = lookup({
  desk: 'СПЕШИТ К СТОЛУ',
  archive: 'ИДЁТ В АРХИВ',
  server: 'ИДЁТ В СЕРВЕРНУЮ',
  board: 'ИДЁТ К ДОСКЕ',
  comms: 'ПОДНИМАЕТСЯ НА КРЫШУ',
  dispatch: 'ИДЁТ К РОБОТАМ',
  lounge: 'ИДЁТ ЗА КОФЕ',
  town: 'ИДЁТ ПО СВОИМ ДЕЛАМ',
  home: 'ИДЁТ ДОМОЙ',
  bed: 'ИДЁТ СПАТЬ',
  botbay: 'ЕДЕТ К ТЕРМИНАЛУ',
  report: 'ВЕЗЁТ ОТЧЁТ',
  garage: 'ЕДЕТ В ГАРАЖ',
});

/**
 * Where the body is and what it is busy with there.
 * @param {{arrived: boolean, spot: {zone: string, act?: string}, easelTitle?: string|null}} actor an actor
 *        of the town (sim/actor.js), as far as this needs it: the spot it is on or goes to (world/map.js),
 *        and the title of the picture it paints (sim/director.js)
 * @returns {string}
 */
export function placeLine(actor) {
  const spot = actor.spot;
  if (!actor.arrived) return ON_THE_WAY[spot.zone] || 'В ПУТИ';
  if (spot.act === 'paint' && actor.easelTitle) return `ДОМА · РИСУЕТ «${actor.easelTitle}»`;
  return PASTIMES[spot.act] || PLACES[spot.zone] || '';
}

/** "45 С", "12 МИН", "2 Ч 14 МИН" @param {number} ms */
export function duration(ms) {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  if (seconds < 60) return `${seconds} С`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes} МИН`;
  const hours = Math.floor(minutes / 60);
  return minutes % 60 ? `${hours} Ч ${minutes % 60} МИН` : `${hours} Ч`;
}

/**
 * The score of a turn: how long it has run and what it has done, worded from the fullest to the
 * shortest, for whoever shows it to take the first that fits. Empty when the sheet has no count.
 * A turn whose beginning was not read has no known length, and its counts are those of the part
 * that was read: they are given as "from".
 * @param {Pick<Sheet, 'turn'|'turnStartedAt'>} fact
 * @param {number} until up to when the turn has run, on the clock the sheet is stamped with: now
 *        while it runs, the time of its last entry once it is over
 * @returns {string[]}
 */
export function turnScore(fact, until) {
  const turn = fact.turn;
  if (!turn || !turn.calls) return [];
  const whole = Boolean(fact.turnStartedAt);
  const from = whole ? '' : 'ОТ ';
  const time = whole ? duration(until - fact.turnStartedAt) : null;
  const calls = `ДЕЙСТВИЙ: ${from}${turn.calls}`;
  const files = `ФАЙЛОВ: ${from}${turn.files}`;
  const failed = turn.failed ? `ОШИБОК: ${from}${turn.failed}` : null;
  /** @param {Array<string|null>} parts */
  const worded = parts => parts.filter(Boolean).join(' · ');
  return [...new Set([worded([time && `ХОД: ${time}`, calls, files, failed]), worded([time, calls, files]), worded([calls, files]), calls])];
}

/** 'claude-fable-5-2' -> 'Fable 5.2': a model by its name, as running text has it @param {string|null} model */
export function modelTitle(model) {
  if (!model) return '';
  const parts = model.replace(/^claude-/, '').split('-');
  const words = parts.filter(part => !/^\d+$/.test(part)).map(word => word.charAt(0).toUpperCase() + word.slice(1));
  const numbers = parts.filter(part => /^\d{1,2}$/.test(part));
  return [words.join(' '), numbers.join('.')].filter(Boolean).join(' ');
}

/** 'claude-fable-5-2' -> 'FABLE 5.2': the same as the town writes it @param {string|null} model */
export const modelName = model => modelTitle(model).toUpperCase();

const ENTRYPOINTS = lookup({ 'claude-desktop': 'DESKTOP', 'claude-vscode': 'VS CODE', cli: 'CLI', 'sdk-cli': 'CLI' });
/** @param {string|null} entrypoint what the session was started from (`entrypoint` of a sheet) @returns {string} '' for one the town has no word for */
export const entrypointName = entrypoint => ENTRYPOINTS[entrypoint] || '';

// ---------------------------------------------------------------------------------------------
// The weather (the air of sim/weather.js)
// ---------------------------------------------------------------------------------------------

const SKY_NAMES = lookup({ clear: 'ЯСНО', cloudy: 'ОБЛАЧНО', overcast: 'ПАСМУРНО', fog: 'ТУМАН', rain: 'ДОЖДЬ', snow: 'СНЕГ', storm: 'ГРОЗА' });
/** What falls, by how hard it falls (1..3). */
const FALL_NAMES = lookup({ rain: ['ДОЖДИК', 'ДОЖДЬ', 'ЛИВЕНЬ'], snow: ['СНЕЖОК', 'СНЕГ', 'СНЕГОПАД'] });

/** A kind of sky by its name. @param {string} sky @returns {string} */
export const skyName = sky => SKY_NAMES[sky] || '';

/** "+3°", "−12°", "0°" @param {number} tempC */
export const degrees = tempC => `${tempC > 0 ? '+' : tempC < 0 ? '−' : ''}${Math.abs(tempC)}°`;

/**
 * What the sky does, in a word: "ПАСМУРНО", "СНЕГОПАД", "ГРОЗА".
 * @param {import('../sim/weather.js').Air} air
 */
export function skyWord(air) {
  return air.thunder || !air.fall ? skyName(air.sky) : FALL_NAMES[air.fall][air.force - 1];
}

/**
 * The weather in a few words: "−3° СНЕГОПАД", or the sky alone when the temperature is not known.
 * @param {import('../sim/weather.js').Air} air
 */
export function weatherLine(air) {
  return air.tempC === null ? skyWord(air) : `${degrees(air.tempC)} ${skyWord(air)}`;
}

/**
 * What the roof sign says when the weather turns; null when the change is not worth a headline.
 * @param {import('../sim/weather.js').Air} before
 * @param {import('../sim/weather.js').Air} after
 */
export function weatherNews(before, after) {
  if (after.thunder && !before.thunder) return 'ГРОЗА!';
  if (after.fall && after.fall !== before.fall) return after.fall === 'snow' ? 'ПОШЁЛ СНЕГ' : 'ПОШЁЛ ДОЖДЬ';
  if (!after.fall && before.fall) return before.fall === 'snow' ? 'СНЕГ УТИХ' : 'ДОЖДЬ УТИХ';
  if (after.sky === 'fog' && before.sky !== 'fog') return 'ТУМАН';
  if (after.sky === 'clear' && before.sky !== 'clear') return 'ПРОЯСНИЛОСЬ';
  return null;
}

const WEEKDAYS = ['ВС', 'ПН', 'ВТ', 'СР', 'ЧТ', 'ПТ', 'СБ'];

/**
 * "ПН 09:05"
 * @param {{weekday: number, hour: number, minute: number}} clock what the town's clock shows (sim/weather.js townClock)
 */
export function clockText(clock) {
  return `${WEEKDAYS[clock.weekday]} ${timeText(clock)}`;
}

/** "09:05" @param {{hour: number, minute: number}} clock */
export function timeText({ hour, minute }) {
  /** @param {number} n */
  const two = n => String(n).padStart(2, '0');
  return `${two(hour)}:${two(minute)}`;
}

const DAY_MS = 24 * 3600e3;

/**
 * A moment to come, as the town's clock will show it: "21:00" while that is still today, "ЧТ 09:00"
 * when it is another day.
 * @param {{weekday: number, hour: number, minute: number}} then what the clock will show at that moment
 * @param {{weekday: number}} today what it shows now (both of sim/weather.js townClock)
 * @param {number} aheadMs how far ahead that moment is
 */
export function untilText(then, today, aheadMs) {
  return then.weekday === today.weekday && aheadMs < DAY_MS ? timeText(then) : clockText(then);
}
