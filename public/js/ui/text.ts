/**
 * Everything the town says about an agent, in Russian.
 * Pure text: used by the page and, on the relay, by the Telegram bot.
 */

import { lookup } from '../lookup.ts';
import type { Sheet, Activity } from '../../../types/facts.ts';
import type { Intent } from '../sim/presence.ts';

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

/** @param kind a kind of work (`Kind` of types/facts.d.ts; any other name is "the rest") @returns */
export const kindName = (kind: string): string => KIND_NAMES[kind] || 'ПРОЧЕЕ';

const readable = (name: string) => String(name).replace(/[_-]+/g, ' ').trim();

/**
 * What an activity is called and what it is about.
 * The tool name and the detail may be absent: a collector can be told not to send them.
 */
function activityParts(activity: Activity): {phrase: string, detail: string|null} {
  const wording = activity.tool ? TOOL_PHRASES[activity.tool] : undefined;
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

/** "ПРАВИТ ФАЙЛ: app.js" @param activity */
function describeActivity(activity: Activity|null) {
  if (!activity) return '';
  const { phrase, detail } = activityParts(activity);
  return (detail ? `${phrase}: ${detail}` : phrase) + (activity.failed ? ' (ОШИБКА)' : '');
}

/** "правит файл: app.js" — the same for running text (a chat message): the wording in lower case, the subject as it is written. */
export function activityPhrase(activity: Activity) {
  const { phrase, detail } = activityParts(activity);
  return detail ? `${phrase.toLowerCase()}: ${detail}` : phrase.toLowerCase();
}

const ERRORS = lookup({
  rate_limit: 'ЛИМИТ ЗАПРОСОВ',
  invalid_request: 'ЗАПРОС ОТКЛОНЁН',
  server_error: 'СБОЙ СЕРВЕРА',
  authentication_failed: 'НЕТ АВТОРИЗАЦИИ',
});

/** @param code what a turn ended with (`error` of a sheet) @returns */
export const errorName = (code: string|null): string => (code && ERRORS[code]) || readable(code || '');

// ---------------------------------------------------------------------------------------------
// The limits of the account (the readings of sim/presence.ts limitAt and limitsAt)
// ---------------------------------------------------------------------------------------------

const LIMIT_NAMES = lookup({ hours: '5-ЧАСОВОЙ ЛИМИТ', week: 'НЕДЕЛЬНЫЙ ЛИМИТ', model: 'ЛИМИТ МОДЕЛИ', other: 'ЛИМИТ' });

/** What a limit is called: "5-ЧАСОВОЙ ЛИМИТ", "ЛИМИТ FABLE 5.2". */
export function limitName({ kind, model }: {kind: string, model: string|null}) {
  return kind === 'model' && model ? `ЛИМИТ ${modelName(model)}` : LIMIT_NAMES[kind] || LIMIT_NAMES.other;
}

/**
 * How long is left, to the minute: "2 ДН 5 Ч", "2 Ч 14 МИН", "14 МИН".
 * @param ms null when that is not known
 * @returns null when it is less than a minute, or not known
 */
export function timeLeft(ms: number|null): string|null {
  if (ms === null) return null;
  const minutes = Math.floor(Math.max(0, ms) / 60e3);
  if (minutes < 1) return null;
  if (minutes < 60) return `${minutes} МИН`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return minutes % 60 ? `${hours} Ч ${minutes % 60} МИН` : `${hours} Ч`;
  // (of days, the minutes say nothing)
  return hours % 24 ? `${Math.floor(hours / 24)} ДН ${hours % 24} Ч` : `${Math.floor(hours / 24)} ДН`;
}

/** What stands in the way of a session whose turn a limit broke off: "5-ЧАСОВОЙ ЛИМИТ: ЕЩЁ 2 Ч 14 МИН". */
export function limitLine(limit: {kind: string, model: string|null, leftMs: number|null, lifted: boolean}) {
  const name = limitName(limit);
  if (limit.lifted) return `${name} СНЯТ: МОЖНО ПРОДОЛЖАТЬ`;
  if (limit.leftMs === null) return `${name} ИСЧЕРПАН`;
  const left = timeLeft(limit.leftMs);
  return left ? `${name}: ЕЩЁ ${left}` : `${name}: ВОТ-ВОТ СНИМУТ`;
}

/**
 * The limit that holds the town up, and until when: "5-ЧАСОВОЙ ЛИМИТ ДО 21:00".
 * @param until the moment it is lifted at, as the town's clock will show it (see untilText);
 *        null when that moment is not known
 */
export function limitUntil(limit: {kind: string, model: string|null}, until: string|null) {
  return until === null ? `${limitName(limit)} ИСЧЕРПАН` : `${limitName(limit)} ДО ${until}`;
}

/**
 * The same with how long is left, worded from the fullest to the shortest, for whoever shows it to
 * take the first that fits: "5-ЧАСОВОЙ ЛИМИТ ДО 21:00 · ЕЩЁ 2 Ч 14 МИН" … "ЛИМИТ ДО 21:00".
 * @param until as for limitUntil
 */
export function limitNote(limit: {kind: string, model: string|null, leftMs: number|null}, until: string|null): string[] {
  const whole = limitUntil(limit, until);
  const left = timeLeft(limit.leftMs);
  return [...new Set([left ? `${whole} · ЕЩЁ ${left}` : whole, whole, limitUntil({ kind: 'other', model: null }, until)])];
}

/**
 * The same for the roof sign, which is narrow: two lines it shows one after the other,
 * "ЛИМИТ" and "ДО 21:00".
 * @param until as for limitNote
 */
export const limitSign = (until: string|null): string[] => ['ЛИМИТ', until === null ? 'ИСЧЕРПАН' : `ДО ${until}`];

/** What the roof sign says when a limit begins to hold the town up, and when its time is up. */
export const LIMIT_NEWS = { reached: 'ЛИМИТ ВЫШЕЛ', lifted: 'ЛИМИТ СНЯТ' };

/**
 * What the agent itself is doing, according to its transcript.
 * @param intent what its sheet comes to now (sim/presence.ts)
 */
export function statusLine(fact: Sheet, intent: Intent): string {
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
 * @param actor an actor
 *        of the town (sim/actor.ts), as far as this needs it: the spot it is on or goes to (world/map.ts),
 *        and the title of the picture it paints (sim/director.ts)
 */
export function placeLine(actor: {arrived: boolean, spot: {zone: string, act?: string}, easelTitle?: string|null}): string {
  const spot = actor.spot;
  if (!actor.arrived) return ON_THE_WAY[spot.zone] || 'В ПУТИ';
  if (spot.act === 'paint' && actor.easelTitle) return `ДОМА · РИСУЕТ «${actor.easelTitle}»`;
  return (spot.act && PASTIMES[spot.act]) || PLACES[spot.zone] || '';
}

/** "45 С", "12 МИН", "2 Ч 14 МИН" @param ms */
export function duration(ms: number) {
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
 * @param until up to when the turn has run, on the clock the sheet is stamped with: now
 *        while it runs, the time of its last entry once it is over
 */
export function turnScore(fact: Pick<Sheet, 'turn'|'turnStartedAt'>, until: number): string[] {
  const turn = fact.turn;
  if (!turn || !turn.calls) return [];
  /** when the turn began; nothing where its beginning was not read */
  const startedAt = fact.turnStartedAt;
  const from = startedAt ? '' : 'ОТ ';
  const time = startedAt ? duration(until - startedAt) : null;
  const calls = `ДЕЙСТВИЙ: ${from}${turn.calls}`;
  const files = `ФАЙЛОВ: ${from}${turn.files}`;
  const failed = turn.failed ? `ОШИБОК: ${from}${turn.failed}` : null;
  const worded = (parts: Array<string|null>) => parts.filter(Boolean).join(' · ');
  return [...new Set([worded([time && `ХОД: ${time}`, calls, files, failed]), worded([time, calls, files]), worded([calls, files]), calls])];
}

/** 'claude-fable-5-2' -> 'Fable 5.2': a model by its name, as running text has it @param model */
export function modelTitle(model: string|null) {
  if (!model) return '';
  const parts = model.replace(/^claude-/, '').split('-');
  const words = parts.filter(part => !/^\d+$/.test(part)).map(word => word.charAt(0).toUpperCase() + word.slice(1));
  const numbers = parts.filter(part => /^\d{1,2}$/.test(part));
  return [words.join(' '), numbers.join('.')].filter(Boolean).join(' ');
}

/** 'claude-fable-5-2' -> 'FABLE 5.2': the same as the town writes it @param model */
export const modelName = (model: string|null) => modelTitle(model).toUpperCase();

const ENTRYPOINTS = lookup({ 'claude-desktop': 'DESKTOP', 'claude-vscode': 'VS CODE', cli: 'CLI', 'sdk-cli': 'CLI' });
/** @param entrypoint what the session was started from (`entrypoint` of a sheet) @returns '' for one the town has no word for */
export const entrypointName = (entrypoint: string|null): string => (entrypoint && ENTRYPOINTS[entrypoint]) || '';

// ---------------------------------------------------------------------------------------------
// The weather (the air of sim/weather.ts)
// ---------------------------------------------------------------------------------------------

const SKY_NAMES = lookup({ clear: 'ЯСНО', cloudy: 'ОБЛАЧНО', overcast: 'ПАСМУРНО', fog: 'ТУМАН', rain: 'ДОЖДЬ', snow: 'СНЕГ', storm: 'ГРОЗА' });
/** What falls, by how hard it falls (1..3). */
const FALL_NAMES = lookup({ rain: ['ДОЖДИК', 'ДОЖДЬ', 'ЛИВЕНЬ'], snow: ['СНЕЖОК', 'СНЕГ', 'СНЕГОПАД'] });

/** A kind of sky by its name. @param sky @returns */
export const skyName = (sky: string): string => SKY_NAMES[sky] || '';

/** "+3°", "−12°", "0°" @param tempC */
export const degrees = (tempC: number) => `${tempC > 0 ? '+' : tempC < 0 ? '−' : ''}${Math.abs(tempC)}°`;

/** What the sky does, in a word: "ПАСМУРНО", "СНЕГОПАД", "ГРОЗА". */
export function skyWord(air: import('../sim/weather.ts').Air) {
  return air.thunder || !air.fall ? skyName(air.sky) : FALL_NAMES[air.fall][air.force - 1];
}

/** The weather in a few words: "−3° СНЕГОПАД", or the sky alone when the temperature is not known. */
export function weatherLine(air: import('../sim/weather.ts').Air) {
  return air.tempC === null ? skyWord(air) : `${degrees(air.tempC)} ${skyWord(air)}`;
}

/** What the roof sign says when the weather turns; null when the change is not worth a headline. */
export function weatherNews(before: import('../sim/weather.ts').Air, after: import('../sim/weather.ts').Air) {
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
 * @param clock what the town's clock shows (sim/weather.ts townClock)
 */
export function clockText(clock: {weekday: number, hour: number, minute: number}) {
  return `${WEEKDAYS[clock.weekday]} ${timeText(clock)}`;
}

/** "09:05" @param clock */
export function timeText({ hour, minute }: {hour: number, minute: number}) {
  const two = (n: number) => String(n).padStart(2, '0');
  return `${two(hour)}:${two(minute)}`;
}

const DAY_MS = 24 * 3600e3;

/**
 * A moment to come, or one that has been, as the town's clock shows it: "21:00" while that is today,
 * "ЧТ 09:00" when it is another day.
 * @param then what the clock shows at that moment
 * @param today what it shows now (both of sim/weather.ts townClock)
 * @param apartMs how far from now that moment is
 */
export function untilText(then: {weekday: number, hour: number, minute: number}, today: {weekday: number}, apartMs: number) {
  return then.weekday === today.weekday && apartMs < DAY_MS ? timeText(then) : clockText(then);
}
