/**
 * The Telegram bot of the relay: registers people, hands out the command that connects their
 * computer, answers a few commands and delivers notifications. It receives updates by long polling,
 * so the relay needs no address reachable from Telegram for the bot itself.
 *
 * It also takes letters: what a person writes to one of their agents. Which agent a letter is for
 * is never guessed (a letter handed to the wrong agent is an instruction to the wrong project):
 *   - an answer to a message of the bot goes to the agent that message was about (relay/threads.ts);
 *   - the button «Ответить» under such a message asks for the letter, as an answer to that question;
 *   - anything else written to the bot is kept for a moment while the person says whom it is for.
 * The letter goes to the computer the agent is on (relay/post.ts), and the person is told what
 * became of it there. The agent's answer comes as a piece of news of its own (relay/notifier.ts).
 *
 * And it puts to a person what an agent asks them with variants to choose from, where the agent's
 * computer holds such questions for Telegram: a message for each thing asked, a button for each
 * variant. What they choose goes to that computer the way a letter does, as the answer to that very
 * question (relay/asks.ts keeps what is open; the window of the session shows the same question, and
 * the first answer is the answer).
 *
 * Whatever the bot says to a person — news, or an answer to what they wrote or pressed — goes
 * through one queue for each chat (relay/outbox.ts): Telegram that cannot be reached for a while
 * delays a message, and does not lose it.
 *
 * A Telegram that cannot be reached for long does lose it: a message is tried for so long and no
 * longer, and a relay that is started anew meanwhile has forgotten what it had to say. So the bot
 * remembers, with each person, since when it has not been getting through to them (relay/store.ts
 * keeps that moment over a restart), and once it gets through again they are told what they missed
 * (`gapOf`, `catchUp`; what there is to tell, relay/notifier.ts reads from their town).
 */

import { failureReason } from '../server/fetchFailure.ts';
import { pairingCommands } from './pairing.ts';
import { createOutbox, unanswered } from './outbox.ts';
import { namesOf } from './names.ts';
import { createAsks, choose, toggle, settle, own, complete, OWN_MAX } from './asks.ts';
import { logTime, span } from './log.ts';
import type { Store } from './store.ts';
import type { Hub } from './hub.ts';
import type { Threads } from './threads.ts';
import type { createCodes } from './codes.ts';
import type { createLocal } from './local.ts';
import type { createPost, Letter } from './post.ts';
import type { createStatusLine, createDayLines } from './status.ts';
import type { Ask } from './asks.ts';
import type { Config } from './config.ts';
import type { News } from './notifier.ts';
import type { Fact } from '../types/facts.ts';
import type { LetterFate } from '../types/wire.ts';

const POLL_SECONDS = 30;
/** As much of a text as goes into one message: Telegram takes 4096 characters, counted after its own reading of them. */
const PART_MAX = 3800;
/** The longest letter a person may write to an agent. */
const LETTER_MAX = 3500;
/** What a button carries may be this many bytes long. */
const BUTTON_DATA_MAX = 64;
/** A letter that was written without saying whom it is for waits this long for the person to say. */
const DRAFT_MS = 10 * 60e3;
/** So many agents are offered to choose from at once. */
const CHOICE_MAX = 8;

/** How the bot paces its asking for new messages. */
const PACE = {
  /** the wait after a failed request for new messages; it doubles with every further failure, up to… */
  pollRetryMs: 1000,
  pollRetryMaxMs: 30000,
};

const escapeHtml = (text: string) => String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

/**
 * A text as the messages it takes to send it: cut between paragraphs where it can be, between lines
 * or words where it cannot, and in the middle of a word only when there is no other place.
 * @param max the longest a part may be
 * @returns at least one part
 */
function partsOf(text: string, max: number = PART_MAX): string[] {
  const parts = [];
  let rest = text;
  while (rest.length > max) {
    // The last gap of the best kind that leaves the part at least half full: a gap of a better kind
    // is worth a shorter part, but not that short a one. Failing that, the last gap of any kind:
    // a short part is better than a word cut in two.
    let cut = -1;
    for (const gap of ['\n\n', '\n', ' ']) {
      cut = rest.lastIndexOf(gap, max);
      if (cut >= max / 2) break;
      cut = -1;
    }
    if (cut < 0) cut = Math.max(rest.lastIndexOf('\n', max), rest.lastIndexOf(' ', max));
    if (cut <= 0) {
      // (a word longer than a message: cut where it must be, but never between the two halves of one character)
      cut = /[\uD800-\uDBFF]/.test(rest[max - 1]) ? max - 1 : max;
    }
    parts.push(rest.slice(0, cut).trimEnd());
    rest = rest.slice(cut).trimStart();
  }
  if (rest || !parts.length) parts.push(rest);
  return parts;
}

/** What the person is told of a letter, by what became of it (relay/post.ts). */
const OUTCOME: Record<LetterFate, (name: string) => string> = {
  taken: name => `✉️ ${name}: сообщение получено.`,
  waiting: name => `⏳ ${name} сейчас занят: получит сообщение, как только закончит ход.`,
  nobody: name => `⚠️ ${name}: сообщение не передано — его сессия закрыта. Откройте её на компьютере и напишите ещё раз.`,
  expired: name => `⚠️ ${name}: сообщение не передано — агент не освободился за час.`,
  lost: name => `⚠️ ${name}: сообщение не передано — компьютер перестал отвечать.`,
};

/** What the person is told of an answer to an agent's question, by what became of it on the agent's computer. */
const ANSWERED: {taken: (name: string, said: string) => string, nobody: (name: string) => string, lost: (name: string) => string, waiting?: undefined, expired?: undefined} = {
  taken: (name, said) => `✉️ ${name}: ответ передан — ${said}`,
  nobody: name => `⚠️ ${name}: ответ не понадобился — на этот вопрос уже ответили в окне сессии, или сессия закрыта.`,
  lost: name => `⚠️ ${name}: ответ не передан — компьютер перестал отвечать.`,
};
/** As much of a variant's name as a button says, and of its meaning as the message under which the buttons are. */
const BUTTON_TEXT_MAX = 60;
const MEANING_MAX = 240;

/** Where letters are turned on, in words for the person. */
const TURN_ON = 'Они включаются на компьютере, в настройках городка: шестерёнка → Telegram → «Сообщения агентам».';

/** What a call of the Bot API rejects with (see `telegramApi`): with `code` and `retryAfter` when Telegram says no, with neither when no answer came. */
export type ApiFailure = Error & {code?: number, retryAfter?: number};

/**
 * What the Bot API answers a request with (https://core.telegram.org/bots/api#making-requests), as far
 * as it is read here. `result` is what was asked for: of a shape of its method's own, and so of any
 * type to the compiler.
 */
interface ApiAnswer {
  ok: boolean;
  result?: any;
  description?: string;
  error_code?: number;
  parameters?: {retry_after?: number};
}

/**
 * Calls the Bot API.
 * @returns resolves with `result`.
 *          When Telegram says no, rejects with an Error carrying `code` (HTTP-like error code) and
 *          `retryAfter` (seconds). When no answer came at all (the network failed, the time ran out),
 *          rejects with an Error that has no `code`.
 */
function telegramApi(token: string): (method: string, params?: object, timeoutMs?: number) => Promise<any> {
  return async function call(method, params = {}, timeoutMs = 15000) {
    let response;
    let answer: ApiAnswer;
    try {
      response = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(params),
        signal: AbortSignal.timeout(timeoutMs),
      });
      answer = await response.json() as ApiAnswer;
    } catch (err) {
      // (fetch, and the reading of what it brought, reject with an Error)
      throw new Error(`${method}: ${failureReason(err)}`);
    }
    if (answer.ok) return answer.result;
    const error: ApiFailure = new Error(`${method}: ${answer.description || response.status}`);
    error.code = answer.error_code;
    error.retryAfter = answer.parameters ? answer.parameters.retry_after : undefined;
    throw error;
  };
}

// What Telegram brings the bot (https://core.telegram.org/bots/api#update), as far as the bot reads it.

/** Who wrote a message or pressed a button, as Telegram names them. */
interface TelegramUser {
  id: number;
  first_name?: string;
  username?: string;
}

/** A message of a chat. */
interface TelegramMessage {
  from?: TelegramUser;
  chat: {type: string};
  /** what it says, when it is words */
  text?: string;
  /** the message it answers */
  reply_to_message?: {message_id: number};
}

/** A press of a button under a message of the bot. */
interface TelegramQuery {
  id: string;
  from: TelegramUser;
  /** what the button carries */
  data?: string;
  /** the message the button is under */
  message?: TelegramMessage & {message_id: number};
}

/** One piece of news from Telegram: a message, or a press of a button. */
interface TelegramUpdate {
  update_id: number;
  message?: TelegramMessage;
  callback_query?: TelegramQuery;
}

/** What a bot that takes letters to agents takes them with: where they go, and which of its messages was about which agent. */
interface Mailing {
  post: ReturnType<typeof createPost>;
  threads: InstanceType<typeof Threads>;
}

/** What a command of the bot is given besides who sent it: the word after the command, and the sender as Telegram names them. */
type Command = (userId: string, said: {word: string, from: TelegramUser}) => void;

/** Whatever the bot says to a person, as it waits in the queue of their chat (relay/outbox.ts). */
interface Saying {
  html: string;
  /** what else the message carries: its buttons */
  extra?: object;
  /** the agent it is about */
  agent?: string|null;
  /** it answers what the person did themself */
  direct?: boolean;
  /** the part of a question it shows (relay/asks.ts) */
  ask?: {ask: Ask, item: number};
  /** it is a piece of news of the notifier (and not an answer of the bot's own to a command or a press) */
  news?: boolean;
  /** it is a part of what the person missed while Telegram could not be reached (see `catchUp`) */
  catchUp?: boolean;
}

/**
 * @param deps.config relay configuration
 * @param deps.admit whether this person may use the relay
 * @param deps.forget removes everything known about a person
 * @param deps.statusOf one line about an agent (relay/status.ts)
 * @param deps.dayLines the totals of a day in words (relay/status.ts)
 * @param deps.local the tie to the computer this relay runs
 *        on (relay/local.ts), where there is one: Start with its word makes the sender the person of that computer
 * @param deps.post where letters to agents go (relay/post.ts);
 *        without it the bot takes no letters
 * @param deps.threads which message of the bot was about which agent
 * @param deps.pace other waits than the usual ones: of the asking for messages (PACE), and of the
 *        sending of notifications (relay/outbox.ts)
 */
function createBot({ api: telegram, config, store, codes, hub, admit, forget, statusOf, dayLines, local = null, post = null, threads = null, pace }: {
  api: ReturnType<typeof telegramApi>;
  config: Pick<Config, 'publicUrl'|'miniAppReady'>;
  store: InstanceType<typeof Store>;
  codes: ReturnType<typeof createCodes>;
  hub: InstanceType<typeof Hub>;
  admit: (userId: string) => 'ok'|'closed'|'full';
  forget: (userId: string) => void;
  statusOf: ReturnType<typeof createStatusLine>;
  dayLines: ReturnType<typeof createDayLines>;
  local?: ReturnType<typeof createLocal>|null;
  post?: ReturnType<typeof createPost>|null;
  threads?: InstanceType<typeof Threads>|null;
  pace?: object;
}) {
  const timing = { ...PACE, ...pace };
  let stopped = false;
  let state = 'starting';
  let username: string|null = null;
  /** userId -> { text, at }: a letter the person wrote without saying whom it is for */
  const drafts: Map<string, {text: string, at: number}> = new Map();
  /**
   * with what this bot takes letters to agents: a post to hand them to, and a memory of what its
   * messages were about; null where it takes none (whatever has to do with letters is given the two
   * by whoever saw that they are there)
   */
  const mailing: Mailing|null = post && threads ? { post, threads } : null;
  /** the questions of agents that are put to people and not answered yet */
  const asks = createAsks();

  // ---- whether the bot gets through ---------------------------------------------------------------

  /**
   * How the bot stands with Telegram, as its own calls tell: `lostAt` — since when Telegram has not
   * answered (null while it does); `backAt` — when it last answered again after it had not (null: it
   * has not been lost since this bot was started).
   */
  const link: {lostAt: number|null, backAt: number|null} = { lostAt: null, backAt: null };
  /**
   * The people something the bot said to was lost for. Either a message to them was given up, or it
   * waited to be sent when the bot before this one was stopped: the store names whoever that one
   * could not get through to (relay/store.ts `silentSince`), and what it had still to say went with
   * it, however short the break was. They are owed a word on what they missed (`gapOf`).
   */
  const lost = new Set([...store.users].filter(([, user]) => user.silentSince !== undefined).map(([userId]) => userId));

  /** The person's silence is over: they have been told what they missed, or missed nothing. */
  function heard(userId: string) {
    lost.delete(userId);
    store.heard(userId);
  }

  /**
   * Since when a person is owed a word on what they missed: something said to them was lost, in a
   * silence that is not over. Null for whoever is owed nothing. (One who has left since, and is back
   * as a new person, is among them.)
   */
  function owedSince(userId: string): number|null {
    const user = store.get(userId);
    if (user && user.silentSince !== undefined) return lost.has(userId) ? user.silentSince : null;
    lost.delete(userId);
    return null;
  }

  /** Telegram has answered (if only to refuse what was asked): the bot gets through. */
  function reached() {
    if (link.lostAt === null) return;
    link.lostAt = null;
    link.backAt = Date.now();
  }

  /** The Bot API, with every call telling how the bot stands with Telegram. */
  const api: typeof telegram = async (method, params, timeoutMs) => {
    try {
      const result = await telegram(method, params, timeoutMs);
      reached();
      return result;
    } catch (err) {
      // (what a call of the Bot API rejects with: see `telegramApi`)
      if (!unanswered(err as ApiFailure)) reached();
      else if (link.lostAt === null) link.lostAt = Date.now();
      throw err;
    }
  };

  /** A piece of news of the notifier about an agent, as it waits to be sent (see `tell`). */
  const ofAgent = (message: Saying) => message.news === true && typeof message.agent === 'string';
  /** A part of what a person missed, as it waits to be sent (see `catchUp`). */
  const late = (message: Saying) => message.catchUp === true;

  const openButton = config.miniAppReady
    ? { inline_keyboard: [[{ text: '🏙 Открыть городок', web_app: { url: config.publicUrl } }]] }
    : undefined;

  /**
   * The person the bot is doing something for. They are registered before anything is done for them
   * (`handle` sees to it; so does whoever asks for `sendPairing`): one who is not is a mistake of this
   * program, and is said as one.
   */
  function userOf(userId: string) {
    const user = store.get(userId);
    if (!user) throw new Error('the bot was asked to do something for a person who is not registered');
    return user;
  }

  const pairing = (userId: string) => pairingCommands(config.publicUrl, codes.issue(userId, userOf(userId).generation));

  function pairingText(userId: string) {
    const commands = pairing(userId);
    return [
      '<b>Как подключить компьютер</b>',
      '',
      '1. На компьютере, где работает Claude Code, нужен Node.js 22.18 или новее.',
      '2. Выполните там в терминале одну команду.',
      '',
      'Windows (PowerShell):',
      `<pre>${escapeHtml(commands.windows)}</pre>`,
      'macOS и Linux:',
      `<pre>${escapeHtml(commands.unix)}</pre>`,
      '3. Не закрывайте окно терминала: пока команда работает, городок видит ваших агентов.',
      '',
      '<b>Что уходит с компьютера:</b> чем занят агент и названия проектов, файлов и инструментов. Тексты команд и запросов не отправляются; заголовок сессии — только когда в одном проекте их открыто несколько: по нему я говорю, о какой из них речь.',
      'Ещё сборщик присылает сюда погоду вашего города, без самого города. Город он определяет сам: по интернет-адресу компьютера (спрашивает ipwho.is), а за VPN — по часовому поясу; погоду спрашивает у open-meteo.com. Свой город: <code>--city Город</code>, без погоды: <code>--no-city</code>. Показывать название города в городке: <code>--show-city</code> (тогда присылается и оно).',
      'Добавьте к команде <code>--detail none</code>, чтобы не отправлять никаких названий, или <code>--detail full</code>, чтобы видеть всё, как в локальном городке.',
      'Чтобы я присылал не только «ход закончен», но и выжимку отчёта агента — что сделано, — добавьте <code>--digest</code> (тогда сюда приходит и этот текст).',
      '',
      'Код в команде личный: по нему данные попадают именно в ваш городок. /newcode — заменить код, /stop — удалить всё.',
    ].join('\n');
  }

  /**
   * One attempt to send a message. It is what the queue sends through (see `say`), and what
   * `sendPairing` uses, which has to know at once whether Telegram took the message.
   */
  const send = (chatId: string, html: string, extra: object = {}) => api('sendMessage', {
    chat_id: chatId,
    text: html,
    parse_mode: 'HTML',
    link_preview_options: { is_disabled: true },
    ...extra,
  });

  /** Whether the bot may write to a person, and they want it to. */
  const wantsNews = (userId: string) => {
    const user = store.get(userId);
    return Boolean(user && user.notify && user.started);
  };

  const fits = (data: string) => Buffer.byteLength(data) <= BUTTON_DATA_MAX;

  /** The buttons under a piece of news: to answer the agent it is about, where it takes letters, and to open the town. */
  function buttonsOf(news: News) {
    const rows = [];
    if (mailing && news.reply && news.agent && fits(`re:${news.agent}`)) rows.push([{ text: '✍ Ответить', callback_data: `re:${news.agent}` }]);
    if (openButton) rows.push(...openButton.inline_keyboard);
    return rows.length ? { inline_keyboard: rows } : undefined;
  }

  /**
   * Everything the bot says to people is queued here (relay/outbox.ts). A message is
   * { html, extra, agent, direct }: `extra` is what else it carries (its buttons), `agent` the agent
   * it is about, and `direct` says that it answers what the person did themself.
   */
  const outbox = createOutbox({
    /** @param userId @param message */
    async deliver(userId: string, message: Saying) {
      // (a part of a question that was answered elsewhere while this waited to be sent is not shown any more)
      if (!message.ask || asks.isOpen(message.ask.ask)) {
        const sent = await send(userId, message.html, message.extra);
        // (whoever answers a message about an agent is answering that agent)
        if (threads && message.agent && sent) threads.note(userId, sent.message_id, message.agent);
        // (and whoever answers a message that shows a part of a question is answering that part —
        // unless the question was closed while the message was on its way: then its buttons go at once)
        if (message.ask && sent) {
          if (asks.isOpen(message.ask.ask)) asks.shown(message.ask.ask, sent.message_id, message.ask.item);
          else unbutton(userId, sent.message_id);
        }
      }
      // A message has reached the person, and with it whatever was said to them before it (the queue
      // goes in order). If nothing was lost on the way, their silence is over: should the next
      // message not get through, another begins with that one. And where something was lost, it is
      // over with the last of what they missed (which has reached them, or is not to be shown any more).
      if (!lost.has(userId) || (late(message) && !outbox.holds(userId, other => late(other) && other !== message))) heard(userId);
    },
    wanted: wantsNews,
    // the person blocked the bot or never started it: nothing is written until they send /start again
    blocked: userId => store.update(userId, { started: false }),
    // A message could not be sent. The person has not been hearing the bot since it was said — or
    // since the bot found that Telegram does not answer, where it found that before.
    unreached: (userId, since) => store.silent(userId, link.lostAt === null ? since : Math.min(since, link.lostAt)),
    // A message Telegram could not be reached for is given up: something the bot said is lost for
    // the person. From here on they are told of their agents in one piece, once the bot gets through
    // (`gapOf`): what still waits to be said of the agents is taken back, and so is what was being
    // told of the same already — it is told whole, or told again.
    gaveUp(userId, message, refused) {
      // A message Telegram refuses as wrong is a loss of another kind: sent again, it would be
      // refused again, so there is nothing to tell of it later. Where it was a part of what the
      // person missed, the rest of that is theirs all the same; with nothing more of it on its way,
      // their silence is over (and not begun anew for a word Telegram will never take).
      if (refused) {
        if (late(message) && !outbox.holds(userId, late)) heard(userId);
        return;
      }
      const user = store.get(userId);
      if (!user || user.silentSince === undefined) return;
      lost.add(userId);
      outbox.drop(userId, other => late(other) || ofAgent(other));
    },
    // Nothing waits for the person any more, and nothing was lost: what was said to them in the
    // silence has gone out late, or was not wanted any more. The silence is over without a word.
    drained(userId) {
      if (!lost.has(userId)) heard(userId);
    },
    pace,
  });

  /**
   * Queues a piece of news of the notifier for a person (see `notify`).
   * @param missed it is a part of what the person missed while Telegram could not be reached (see `catchUp`)
   */
  function tell(userId: string, news: News, missed: boolean) {
    // A question that was put to the person is held no more on its computer (it was answered in the
    // window of the session, or the turn was stopped): its buttons go, without a word.
    if (news.askOver !== undefined) {
      const ask = news.agent ? asks.held(userId, news.agent, news.askOver) : null;
      if (ask) closeAsk(userId, ask);
      return;
    }
    // What is said of an agent to a person who has lost something of what the bot said, and has not
    // been told yet what they missed, is said into the same silence. It is not queued: once the bot
    // gets through, it is told with the rest, read from their town as it stands then (`catchUp`) —
    // so that nothing of that time reaches them twice, once late and once among what they missed.
    // (With that word on its way already, what is said now follows it.)
    if (!missed && typeof news.agent === 'string' && owedSince(userId) !== null && !outbox.holds(userId, late)) return;
    const marks = { news: true, ...(missed ? { catchUp: true } : {}) };
    // An agent asks, and its computer holds the question for Telegram: put to the person with a
    // button for each variant, a message for each thing asked.
    if (mailing && news.ask && news.agent) {
      const ask = asks.put(userId, { agent: news.agent, key: news.ask.key, name: news.ask.name, items: news.ask.items });
      ask.items.forEach((part, item) => outbox.push(userId, {
        html: askHtml(ask, item), extra: { reply_markup: askButtons(ask, item) }, agent: news.agent, direct: news.direct === true, ask: { ask, item }, ...marks,
      }));
      return;
    }
    const parts = partsOf(news.text);
    parts.forEach((text, index) => outbox.push(userId, {
      html: escapeHtml(text),
      // (of a text that takes several messages, the buttons go under the last)
      extra: { reply_markup: index < parts.length - 1 ? undefined : buttonsOf(news) },
      agent: news.agent || null,
      direct: news.direct === true,
      ...marks,
    }));
  }

  /**
   * Says something to a person in answer to what they wrote or pressed. It is queued, not awaited:
   * a chat Telegram cannot be reached for must not hold up the messages of everybody else.
   * @param extra what else the message carries: its buttons
   * @param agent the agent the message is about
   */
  const say = (userId: string, html: string, extra: object = {}, agent: string|null = null) => outbox.push(userId, { html, extra, agent, direct: true });

  function statusText(userId: string, now: number) {
    const { agents, collector } = hub.view(userId, now);
    if (!collector.seenAt) return 'Компьютер ещё не подключён. Команда для подключения: /code';
    const mains = agents.filter(agent => agent.role === 'main');
    const lines = [collector.online ? 'Компьютер на связи.' : 'Компьютер сейчас не на связи: показываю последнее, что известно.'];
    if (!mains.length) lines.push('Недавних сессий Claude Code нет.');
    const names = namesOf(agents);
    for (const fact of mains) {
      const helpers = agents.filter(agent => agent.role === 'sub' && agent.parentId === fact.id);
      lines.push(`• <b>${escapeHtml(names.of(fact))}</b> — ${escapeHtml(statusOf(fact, helpers, now))}`);
    }
    return lines.join('\n');
  }

  function todayText(userId: string, now: number) {
    const { agents, day, collector } = hub.view(userId, now);
    if (!collector.seenAt) return 'Компьютер ещё не подключён. Команда для подключения: /code';
    const lines = dayLines(day, agents, now);
    if (!lines) return 'Сегодня агенты ещё не работали.';
    // (a session of the day that is in the town still is called as everywhere else; one that has left it, by its project)
    const names = namesOf(agents);
    return [
      `<b>Итоги дня, ${escapeHtml(lines.date)}</b>`,
      `Всего — ${escapeHtml(lines.total)}.`,
      '',
      ...lines.rows.map(row => `• <b>${escapeHtml(names.of(row))}</b>${row.running ? ' (ход идёт)' : ''} — ${escapeHtml(row.line)}`),
      ...(lines.unlisted ? [`…и ещё сессий: ${lines.unlisted} (они вошли в «всего»).`] : []),
    ].join('\n');
  }

  const HELP = [
    '/code — команда для подключения компьютера',
    '/status — чем сейчас заняты агенты',
    '/today — итоги дня: ходы, действия, файлы, ошибки',
    ...(mailing ? ['/agents — написать агенту'] : []),
    '/notify — включить или выключить уведомления',
    '/newcode — заменить личный код',
    '/stop — удалить мои данные и отключиться',
    ...(mailing ? ['', 'Агенту можно написать и проще: ответьте на моё сообщение о нём или нажмите под ним «Ответить».'] : []),
  ].join('\n');

  // ---- letters to agents ------------------------------------------------------------------------

  /** What an agent of a person is called now: by all of their agents, as in every message about it (relay/names.ts). */
  const nameOf = (userId: string, fact: Fact, now: number) => namesOf(hub.view(userId, now).agents).of(fact);

  /** The agents of a person that a letter would reach now. */
  function reachable(userId: string, now: number) {
    return hub.view(userId, now).agents.filter(fact => {
      if (fact.role !== 'main' || !fact.takesLetters || !fits(`re:${fact.id}`)) return false;
      const where = hub.computerOf(userId, fact.id, now);
      return Boolean(where && where.online && where.letters);
    }).slice(0, CHOICE_MAX);
  }

  /** Why there is nobody to write to, in words for the person. */
  function whyNobody(userId: string, now: number) {
    const { collector } = hub.view(userId, now);
    if (!collector.seenAt) return 'Компьютер ещё не подключён. Команда для подключения: /code';
    if (!collector.online) return 'Компьютер сейчас не на связи: написать агентам нельзя.';
    if (!hub.takesLetters(userId, now)) return `Сообщения агентам не включены. ${TURN_ON}`;
    return 'Сейчас написать некому: нет открытых сессий, которые принимают сообщения. Сессия, открытая до того, как сообщения были включены, начинает принимать их, когда закончит очередной ход.';
  }

  /**
   * The agents to choose from, a button each: `kind` says what choosing one means (see `pressed`).
   * A button says the name the messages about that agent say: sessions of one project are told apart there.
   */
  function choiceOf(userId: string, facts: Fact[], kind: 're'|'to', now: number) {
    const names = namesOf(hub.view(userId, now).agents);
    return { inline_keyboard: facts.map(fact => [{ text: names.of(fact), callback_data: `${kind}:${fact.id}` }]) };
  }

  // ---- questions of agents -----------------------------------------------------------------------

  const cut = (words: string, max: number) => (words.length > max ? `${words.slice(0, max - 1).trimEnd()}…` : words);

  /**
   * A part of a question as a message: who asks, what, and what each variant means. Where it would
   * not go into one message, the meanings are left out: the buttons name the variants all the same.
   * @param item which of the things asked
   */
  function askHtml(ask: Ask, item: number) {
    const part = ask.items[item];
    const which = ask.items.length > 1 ? ` (${item + 1} из ${ask.items.length})` : '';
    const lines = (meanings: boolean) => [
      `❓ <b>${escapeHtml(ask.name)}</b> спрашивает${which}${part.header ? `: <b>${escapeHtml(part.header)}</b>` : ''}`,
      escapeHtml(part.question),
      '',
      ...part.options.map(option => `• <b>${escapeHtml(option.label)}</b>${meanings && option.description ? ` — ${escapeHtml(cut(option.description, MEANING_MAX))}` : ''}`),
      ...(part.multiSelect ? ['', 'Можно выбрать несколько: отметьте нужные и нажмите «Готово».'] : []),
    ].join('\n');
    const whole = lines(true);
    return whole.length <= PART_MAX ? whole : lines(false);
  }

  /** The buttons under it: one for each variant, and one for an answer in the person's own words. */
  function askButtons(ask: Ask, item: number) {
    const part = ask.items[item];
    const rows = part.options.map((option, index) => [part.multiSelect
      ? { text: `${ask.picked[item].has(index) ? '☑' : '☐'} ${cut(option.label, BUTTON_TEXT_MAX)}`, callback_data: `qm:${ask.short}:${item}:${index}` }
      : { text: cut(option.label, BUTTON_TEXT_MAX), callback_data: `qa:${ask.short}:${item}:${index}` }]);
    if (part.multiSelect) rows.push([{ text: '✅ Готово', callback_data: `qd:${ask.short}:${item}` }]);
    rows.push([{ text: '✍ Свой ответ', callback_data: `qo:${ask.short}:${item}` }]);
    return { inline_keyboard: rows };
  }

  /** The buttons under a message are taken away. (One that never had any is refused by Telegram: no matter.) */
  const unbutton = (userId: string, messageId: number) => api('editMessageReplyMarkup', { chat_id: userId, message_id: messageId, reply_markup: { inline_keyboard: [] } }).catch(() => {});

  /** The buttons of a part that has its answer are taken away: it is not to be answered twice. */
  function withoutButtons(userId: string, ask: Ask, item: number) {
    for (const [messageId, shown] of ask.messages) if (shown === item) unbutton(userId, messageId);
  }

  /** A question is not to be answered here any more: nothing of it is open, and none of its buttons stays. */
  function closeAsk(userId: string, ask: Ask) {
    for (let part = 0; part < ask.items.length; part++) withoutButtons(userId, ask, part);
    asks.close(ask);
  }

  /**
   * A part of a question has got its answer. When all of them have, the answers go to the computer
   * the agent is on, the way a letter does; the person is told what became of them there (see `settled`).
   * @param item the part that has just got its answer
   */
  function answered({ post }: Mailing, userId: string, ask: Ask, item: number) {
    if (!complete(ask)) {
      withoutButtons(userId, ask, item);
      const left = ask.answers.filter(answer => answer === null).length;
      // (`!`: the answer of this very part is what brought us here)
      say(userId, `Принято: «${escapeHtml(cut(ask.answers[item]!, 200))}». Осталось ответить на ${left === 1 ? 'один вопрос' : `вопросов: ${left}`}.`, {}, ask.agent);
      return;
    }
    const now = Date.now();
    const where = hub.computerOf(userId, ask.agent, now);
    const held = where ? where.fact.question : null;
    let refusal = null;
    if (!where) refusal = 'Этой сессии уже нет в городке: ответ не передан.';
    else if (!where.online) refusal = `Компьютер, на котором работает ${ask.name}, не на связи: ответ не передан.`;
    else if (!held || held.key !== ask.key) refusal = ANSWERED.nobody(ask.name);
    else if (!post.send(userId, where.machine, { agent: ask.agent, name: ask.name, text: ask.answers.map(answer => `«${cut(answer, 300)}»`).join(', '), question: { key: ask.key, answers: ask.answers } })) {
      // (nothing is closed: the same button can be pressed again in a moment)
      say(userId, 'Подождите: предыдущие сообщения ещё не переданы. Нажмите ещё раз чуть позже.', {}, ask.agent);
      return;
    }
    closeAsk(userId, ask);
    if (refusal) say(userId, escapeHtml(refusal), {}, ask.agent);
  }

  /**
   * A button of a question was pressed: a variant is chosen, marked, the marking is done, or the person will answer in words.
   * @param query the press, as Telegram tells it
   * @param pressed what the button carries: which kind of press, of which question, of which part and variant
   */
  function pressedAsk(letters: Mailing, userId: string, query: TelegramQuery, [, what, short, itemText, optionText]: string[]) {
    const ask = asks.of(userId, short);
    if (!ask) {
      // (buttons of a question this bot does not remember: it was started anew since, or the question is long over)
      if (query.message) unbutton(userId, query.message.message_id);
      say(userId, 'Этот вопрос уже не ждёт ответа.');
      return;
    }
    const item = Number(itemText);
    const option = Number(optionText);
    const part = ask.items[item];
    if (!part) return;
    if (what === 'a') {
      if (choose(ask, item, option)) answered(letters, userId, ask, item);
    } else if (what === 'm') {
      // (the marks are shown on the buttons themselves: the message is given its buttons anew)
      if (toggle(ask, item, option) && query.message) api('editMessageReplyMarkup', { chat_id: userId, message_id: query.message.message_id, reply_markup: askButtons(ask, item) }).catch(() => {});
    } else if (what === 'd') {
      if (settle(ask, item)) answered(letters, userId, ask, item);
      else if (part.multiSelect) say(userId, 'Отметьте хотя бы один вариант или напишите свой ответ.', {}, ask.agent);
    } else {
      // the person will write the answer themself: what they answer to this message is it
      outbox.push(userId, {
        html: `Напишите свой ответ на вопрос «${escapeHtml(cut(part.question, 200))}» ответом на это сообщение.`,
        extra: { reply_markup: { force_reply: true, input_field_placeholder: 'Ваш ответ' } },
        agent: ask.agent, direct: true, ask: { ask, item },
      });
    }
  }

  // ---- letters to agents (what a person writes) --------------------------------------------------

  /**
   * Hands a letter of a person to the post, for an agent. When it cannot be handed over, the person
   * is told why, at once; when it can, they are told what became of it (see `settled`).
   */
  function mail({ post }: Mailing, userId: string, agentId: string, text: string) {
    const now = Date.now();
    const where = hub.computerOf(userId, agentId, now);
    if (!where) {
      say(userId, escapeHtml('Этой сессии уже нет в городке: сообщение не передано.'));
      return;
    }
    const name = nameOf(userId, where.fact, now);
    let refusal = null;
    if (!where.online) refusal = `Компьютер, на котором работает ${name}, не на связи: сообщение не передано.`;
    else if (!where.letters) refusal = `На том компьютере сообщения агентам не включены. ${TURN_ON}`;
    else if (!where.fact.takesLetters) refusal = `${name} сейчас не принимает сообщения: его сессия закрыта или ещё не закончила ни одного хода с тех пор, как сообщения включили. Напишите ей на компьютере или откройте её заново.`;
    else if (text.length > LETTER_MAX) refusal = `Слишком длинно: агенту можно передать до ${LETTER_MAX} знаков за раз.`;
    else if (!post.send(userId, where.machine, { agent: agentId, name, text })) refusal = 'Подождите: предыдущие сообщения ещё не переданы.';
    if (refusal) say(userId, escapeHtml(refusal), {}, agentId);
  }

  /**
   * The person wrote something that is no command: a letter to one of their agents.
   * @param said what they wrote
   * @param replied the message they wrote it in answer to, when it answers one
   */
  function written(letters: Mailing, userId: string, said: string, replied: TelegramMessage['reply_to_message']) {
    const text = said.trim();
    // An answer to a message that shows a part of an open question is the answer to that part, in
    // the person's own words: the agent that asks is in the middle of its turn, and takes no letter.
    const part = replied ? asks.byMessage(userId, replied.message_id) : null;
    if (part) {
      if (own(part.ask, part.item, text)) answered(letters, userId, part.ask, part.item);
      else say(userId, `Слишком длинно: ответ на вопрос может быть до ${OWN_MAX} знаков.`, {}, part.ask.agent);
      return;
    }
    const agent = replied ? letters.threads.agentOf(userId, replied.message_id) : null;
    if (agent) return mail(letters, userId, agent, text);
    const now = Date.now();
    const agents = reachable(userId, now);
    if (!agents.length) return say(userId, escapeHtml(whyNobody(userId, now)));
    drafts.set(userId, { text, at: now });
    return say(userId, replied ? 'Не помню, о каком агенте было то сообщение. Кому передать ваше?' : 'Кому передать это сообщение?', { reply_markup: choiceOf(userId, agents, 'to', now) });
  }

  /**
   * A button was pressed. `re:<agent>`: the person wants to write to that agent — they are asked for
   * the letter, and their answer to the question is it. `to:<agent>`: the letter they have just
   * written is for that agent.
   */
  function pressed(query: TelegramQuery) {
    const userId = String(query.from.id);
    const data = typeof query.data === 'string' ? query.data : '';
    const [, kind, agentId] = /^(re|to):(.+)$/s.exec(data) || [];
    // (a button of a question: `qa` a variant, `qm` a variant marked, `qd` the marking done, `qo` an answer in words)
    const ofAsk = /^q([amdo]):([A-Za-z0-9_-]{4,16}):(\d)(?::(\d))?$/.exec(data);
    if (mailing && ofAsk) {
      pressedAsk(mailing, userId, query, ofAsk);
    } else if (mailing && kind === 'to') {
      const draft = drafts.get(userId);
      drafts.delete(userId);
      if (draft && Date.now() - draft.at <= DRAFT_MS) mail(mailing, userId, agentId, draft.text);
      else say(userId, 'Этого сообщения я уже не помню: напишите его ещё раз.');
    } else if (mailing && kind === 're') {
      const now = Date.now();
      const where = hub.computerOf(userId, agentId, now);
      if (!where) say(userId, 'Этой сессии уже нет в городке.');
      else {
        say(userId, `Напишите сообщение для <b>${escapeHtml(nameOf(userId, where.fact, now))}</b> ответом на это.`, {
          reply_markup: { force_reply: true, input_field_placeholder: 'Сообщение агенту' },
        }, agentId);
      }
    }
    // The button stops showing that it waits. Nothing is said through it: what Telegram shows in
    // answer to a press cannot be said later, so a press made while Telegram cannot be reached
    // would get no answer at all. What there is to say goes as a message, like everything else.
    api('answerCallbackQuery', { callback_query_id: query.id }).catch(() => {});
  }

  const ABOUT = '<b>Агентоград</b> — пиксельный городок, в котором видно, чем заняты ваши агенты Claude Code: кто пишет код, кто ждёт ответа, а кто уже ушёл домой спать.';
  const HOW_TO_OPEN = config.miniAppReady ? 'Городок открывается кнопкой под этим сообщением.' : 'Сейчас сервер запущен без публичного адреса: работают команды и уведомления, а кнопки городка пока нет.';

  /**
   * @param userId in a private chat the chat id is the user id
   * @param said what else the message held: the word after the command, and who sent it
   */
  const commands: Record<string, Command> = {
    '/start'(userId, { word, from }) {
      store.update(userId, { started: true });
      // Start by the link the settings of the local town offer: the sender is the person of the computer this
      // relay runs on. Its collector is given their code by the program that set the computer up.
      if (local && word && local.claim(word, from)) {
        say(userId, [
          ABOUT,
          '',
          '<b>Этот компьютер теперь ваш:</b> его сборщик подключается сам, через несколько секунд это будет видно в настройках городка.',
          HOW_TO_OPEN,
          '',
          '/help — что я умею. Другой компьютер подключается командой из /code.',
        ].join('\n'), { reply_markup: openButton });
        return;
      }
      say(userId, [ABOUT, HOW_TO_OPEN, '', pairingText(userId)].join('\n'), { reply_markup: openButton });
    },
    '/code'(userId) {
      say(userId, pairingText(userId), { reply_markup: openButton });
    },
    '/newcode'(userId) {
      store.nextGeneration(userId);
      say(userId, `Код заменён: запущенные со старым кодом сборщики остановятся.\n\n${pairingText(userId)}`);
    },
    '/status'(userId) {
      say(userId, statusText(userId, Date.now()), { reply_markup: openButton });
    },
    '/today'(userId) {
      say(userId, todayText(userId, Date.now()), { reply_markup: openButton });
    },
    '/agents'(userId) {
      const now = Date.now();
      const agents = mailing ? reachable(userId, now) : [];
      if (!mailing) say(userId, HELP);
      else if (!agents.length) say(userId, escapeHtml(whyNobody(userId, now)));
      else say(userId, 'Кому написать?', { reply_markup: choiceOf(userId, agents, 're', now) });
    },
    '/notify'(userId) {
      const notify = !userOf(userId).notify;
      store.update(userId, { notify });
      hub.publish(userId, Date.now());
      say(userId, notify
        ? 'Уведомления включены: напишу, когда агент ждёт вашего ответа, закончил ход или упёрся в лимит Claude.'
        : 'Уведомления выключены.');
    },
    '/stop'(userId) {
      forget(userId);
      say(userId, 'Готово: ваши данные и код удалены, сборщики отключены. Чтобы вернуться, отправьте /start.');
    },
    '/help'(userId) {
      say(userId, HELP);
    },
  };

  /**
   * Handles one update from Telegram: a message or a pressed button, in a private chat. What begins
   * with a slash is a command; anything else is a letter to an agent, where the bot takes letters.
   * @returns resolves when the update is dealt with; what the bot has to say in
   *          answer is queued by then, and goes out in its own time (see `idle`)
   */
  async function handle(update: TelegramUpdate): Promise<void> {
    const query = update.callback_query;
    const message = query ? query.message : update.message;
    const from = query ? query.from : message && message.from;
    if (!message || !from || !message.chat || message.chat.type !== 'private') return;
    const userId = String(from.id);

    const admission = admit(userId);
    if (admission !== 'ok') {
      say(userId, admission === 'closed'
        ? 'Этот бот закрытый: его владелец пускает только своих.'
        : 'Свободных мест пока нет: в городке слишком много жителей. Попробуйте позже.');
      return;
    }
    store.ensure(userId, Date.now());
    if (query) {
      pressed(query);
      return;
    }
    const said = message.text;
    if (typeof said !== 'string') {
      // (a picture or a voice in answer to a message about an agent: said, so that it is not thought delivered)
      const meant = mailing && message.reply_to_message && mailing.threads.agentOf(userId, message.reply_to_message.message_id);
      if (meant) say(userId, 'Агентам можно писать только текстом.');
      return;
    }
    // ("/start word": what a link to the bot carries comes as the word after the command)
    const [first, word = ''] = said.trim().split(/\s+/);
    const command = first.replace(/@\w+$/, '').toLowerCase();
    if (mailing && !command.startsWith('/')) {
      written(mailing, userId, said, message.reply_to_message);
      return;
    }
    const action = Object.prototype.hasOwnProperty.call(commands, command) ? commands[command] : commands['/help'];
    // (no button was pressed: who sent the message is who the command is of)
    action(userId, { word, from });
  }

  async function poll() {
    let offset = 0;
    let pause = timing.pollRetryMs;
    /** since when Telegram has not answered, or null while it does: the log tells when a break began and ended, not every retry */
    let lostAt = null;
    while (!stopped) {
      try {
        const updates = await api('getUpdates', { offset, timeout: POLL_SECONDS, allowed_updates: ['message', 'callback_query'] }, (POLL_SECONDS + 10) * 1000);
        if (lostAt !== null) {
          console.log(`[бот] ${logTime()} снова получаю сообщения из Telegram, перерыв ${span(Date.now() - lostAt)}.`);
          lostAt = null;
        }
        state = 'polling';
        pause = timing.pollRetryMs;
        for (const update of updates) {
          offset = update.update_id + 1;
          // one message that cannot be answered must not stop the bot for everybody else
          await handle(update).catch(err => console.error('[бот] не удалось обработать сообщение:', err.message));
        }
      } catch (err) {
        if (stopped) return;
        // (what a call of the Bot API rejects with: see `telegramApi`)
        const failure = err as ApiFailure;
        if (failure.code === 401) {
          state = 'bad-token';
          console.error('[бот] Telegram не принял токен: проверьте TELEGRAM_BOT_TOKEN. Бот остановлен, остальное работает.');
          return;
        }
        state = 'retrying';
        if (lostAt === null) {
          lostAt = Date.now();
          console.error(failure.code === 409
            ? `[бот] ${logTime()} сообщения из Telegram уже забирает кто-то ещё: второй экземпляр сервера или вебхук у этого бота. Повторяю.`
            : `[бот] ${logTime()} нет связи с Telegram (${failure.message}). Повторяю, пока не вернётся.`);
        }
        await sleep(failure.retryAfter ? failure.retryAfter * 1000 : pause);
        pause = Math.min(pause * 2, timing.pollRetryMaxMs);
      }
    }
  }

  /** Introduces the bot to Telegram: learns its name, and sets its commands and its menu button. */
  async function introduce() {
    const me = await api('getMe');
    username = me.username;
    await api('setMyCommands', {
      commands: [
        { command: 'start', description: 'Начать и подключить компьютер' },
        { command: 'status', description: 'Чем сейчас заняты агенты' },
        { command: 'today', description: 'Итоги дня' },
        ...(mailing ? [{ command: 'agents', description: 'Написать агенту' }] : []),
        { command: 'code', description: 'Команда для подключения компьютера' },
        { command: 'notify', description: 'Включить или выключить уведомления' },
        { command: 'newcode', description: 'Заменить личный код' },
        { command: 'stop', description: 'Удалить мои данные' },
      ],
    });
    // The button beside the message field: the town when it has a public address, the command list otherwise.
    await api('setChatMenuButton', {
      menu_button: config.miniAppReady ? { type: 'web_app', text: 'Городок', web_app: { url: config.publicUrl } } : { type: 'commands' },
    });
    return me;
  }

  return {
    /**
     * Introduces the bot to Telegram and starts receiving messages. A Telegram that cannot be reached
     * (the network is not up yet, the service is slow) is tried again until it can: said once. A token
     * Telegram does not know is not tried again.
     * @returns the bot as Telegram names it; rejects when Telegram refuses the token
     */
    async start(): Promise<{username: string}> {
      let pause = timing.pollRetryMs;
      for (;;) {
        try {
          const me = await introduce();
          if (state === 'retrying') console.log(`[бот] ${logTime()} Telegram ответил.`);
          state = 'polling'; // Telegram has just accepted the token three times
          poll();
          return me;
        } catch (err) {
          // (what a call of the Bot API rejects with: see `telegramApi`)
          const failure = err as ApiFailure;
          // (401: a token Telegram does not know; 404: one that is no token at all)
          if (failure.code === 401 || failure.code === 404) {
            state = 'bad-token';
            throw err;
          }
          if (stopped) throw err;
          if (state !== 'retrying') console.error(`[бот] ${logTime()} не удалось начать работу с Telegram (${failure.message}). Повторяю, пока не получится.`);
          state = 'retrying';
          await sleep(failure.retryAfter ? failure.retryAfter * 1000 : pause);
          pause = Math.min(pause * 2, timing.pollRetryMaxMs);
        }
      }
    },

    stop() {
      stopped = true;
      outbox.stop();
    },

    /**
     * Queues a piece of news (relay/notifier.ts) for a person: a notification for one who has
     * notifications on and has started the bot, an answer to their own letter for whoever wrote it.
     * A text too long for one message goes as several.
     */
    notify(userId: string, news: News) {
      tell(userId, news, false);
    },

    /**
     * Whether a person is owed a word on what they missed, and can be given it now: `since` — when
     * the bot stopped getting through to them, `until` — when it got through to Telegram again.
     * Null when nothing is owed, when Telegram still does not answer, and while that word is on its
     * way to them already.
     *
     * Nothing is owed for a silence in which nothing was lost: what was said in it waits in the queue
     * (a message is kept there for so long), goes out late, and the silence ends without a word.
     * @param now relay clock, ms
     */
    gapOf(userId: string, now: number): {since: number, until: number}|null {
      const since = owedSince(userId);
      if (since === null) return null;
      // (whoever the bot may not write to is told nothing: not now, and not of this when they are back)
      const user = store.get(userId);
      if (!user || !user.started) {
        heard(userId);
        return null;
      }
      if (link.lostAt !== null || outbox.holds(userId, late)) return null;
      return { since, until: link.backAt === null ? now : Math.min(link.backAt, now) };
    },

    /**
     * What a person missed while Telegram could not be reached (relay/notifier.ts `catchUp`, asked for
     * the silence `gapOf` names) is said to them. With nothing to say, their silence is simply over;
     * otherwise it is over when the last of it has reached them.
     */
    catchUp(userId: string, news: News[]) {
      for (const piece of news) tell(userId, piece, true);
      // (nothing of it waits to be sent: there was nothing to say, or the person wants no news)
      if (!outbox.holds(userId, late)) heard(userId);
    },

    /** A letter has come to its outcome on the computer it was for (relay/post.ts): its writer is told. */
    settled(userId: string, letter: Letter, outcome: LetterFate) {
      // (an answer to a question is taken by the agent's asker, or not needed any more; anything else is that it was lost on the way)
      const words = letter.question ? (ANSWERED[outcome] || ANSWERED.lost)(letter.name, letter.text) : OUTCOME[outcome](letter.name);
      say(userId, escapeHtml(words), { reply_markup: openButton }, letter.agent);
    },

    /** @returns resolves when nothing the bot has said waits to be sent */
    idle: (): Promise<void> => outbox.idle(),

    /** Sends the connection command to the person's chat. @returns whether Telegram accepted it */
    async sendPairing(userId: string): Promise<boolean> {
      try {
        await send(userId, pairingText(userId), { reply_markup: openButton });
        store.update(userId, { started: true });
        return true;
      } catch (err) {
        if ((err as ApiFailure).code === 403) return false; // the bot may not write first: the person has to open the chat and press Start
        throw err;
      }
    },

    pairing,
    handle,
    get state() { return state; },
    get username() { return username; },
  };
}

export { createBot, telegramApi, partsOf };
