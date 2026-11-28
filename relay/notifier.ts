/**
 * Decides which changes in a person's town deserve a Telegram message:
 *   - an agent needs the person (asked a question, waits for approval),
 *   - a turn that the relay saw running has ended (finished, or broken by an API error). A turn
 *     that finished is told with the gist of the agent's report, where the collector sends it;
 *   - a limit of the Claude account holds the town up: told once when a turn runs into it, and once
 *     when its time is up — whether or not the person's computer is still reporting by then;
 *   - an agent has answered a letter the person wrote to it from Telegram: its answer, whole.
 * It remembers what it has already reported, so every event is announced once.
 *
 * A piece of news is { text, agent, reply, direct, ask }:
 *   `agent`   the agent it is about (the id of its sheet), null for news of the whole town: whoever
 *             answers the message it becomes is answering that agent;
 *   `reply`   that agent takes letters now;
 *   `direct`  it is an answer to what the person wrote, and not a notification: it is for them
 *             whether or not they want notifications;
 *   `ask`     (where the agent asks its person a question that its computer holds for Telegram too)
 *             what is asked, with the variants to choose from, and what the agent is called:
 *             { key, items, name }. The bot puts it to the person with a button for each variant.
 * Or it is { agent, askOver }, and nothing to say: the question of that agent known by the key
 * `askOver`, which was put to the person, is held no more on its computer (it was answered, there or
 * from Telegram, or the turn was stopped). The bot takes its buttons away.
 *
 * The reading of the facts is not done here: it is the same `derivePresence` and `limitAt` the town uses.
 * Neither is the naming of the agents: relay/names.ts.
 */

import { namesOf } from './names.ts';
import type { Fact, Weather } from '../types/facts.ts';
import type { Town, Presence, LimitNow } from '../types/town.ts';

/**
 * The relay moves the moments of every report onto its own clock, each time by the delay that report
 * had on the way: one moment of a sheet can differ by that much from one report to the next.
 */
const SAME_MOMENT_MS = 10e3;

/** A person's town is remembered to be held up by this many limits at most, */
const LIMITS_MAX = 8;
/** and by none that is to be lifted later than this: no allowance of the account runs for longer. */
const LIMIT_AHEAD_MAX_MS = 32 * 24 * 3600e3;

/**
 * A computer that holds its agents' questions for Telegram tells the question itself a moment after
 * its sheet shows that the agent asks (the asker is started when the window is about to show the
 * question). So an agent that asks is announced with its question when that comes, and without it
 * only when it has not come for this long: then the question is in the window alone. (Looked at
 * with every report of the computer, and every few seconds between them — relay.ts reviews the towns
 * by the clock too: where the question never comes, the plain announcement is that much later.)
 */
const ASK_GRACE_MS = 4000;

/** What a limit of the whole account is called in a message. */
const LIMIT_WORDS = { hours: 'пятичасовой лимит', week: 'недельный лимит', other: 'лимит' };

/**
 * A piece of news (see the top of the file): something to say about an agent or of the whole town,
 * or the word that a question put to the person is over. (What the one has, the other is said not
 * to have: so a piece of news can be asked for any of it, and told by the answer.)
 */
export type Said = {text: string, agent: string|null, reply: boolean, direct: boolean, ask?: import('../types/facts.ts').Question & {name: string}, askOver?: undefined};

export type AskOver = {agent: string, askOver: string, text?: undefined, reply?: undefined, direct?: undefined, ask?: undefined};

export type News = Said | AskOver;

/** What is remembered of an agent between the reviews of its person's town. */
interface Memo {
  /** the call already announced as waiting for the person */
  attention: string|null;
  /** the question whose variants are waited for, and since when */
  asking: {key: string, since: number}|null;
  /** the question that was put to the person with its variants, by its key */
  asked: string|null;
  /** whether a turn was running at the last review */
  running: boolean;
  /** when that turn began; null when the part the collector read does not say */
  startedAt: number|null;
  /** since when it has been seen running here */
  seenAt: number;
  /** the end of a turn (the sheet's `endId`) that is already known */
  ended: string|null;
}

/** A limit that holds a person's town up, as it is remembered. */
type HeldLimit = {kind: LimitNow['kind'], model: string|null, resetsAt: number|null, told: boolean};

/** what is remembered of a person's town */
type Known = {agents: Map<string, Memo>, limits: Map<string, HeldLimit>, shown: Map<string, string>};

/**
 * @param town the town's reading and
 *        wording (relay/town.ts loadTown): sim/presence.ts, ui/text.ts, sim/weather.ts of the page, the timing
 *        of an agent's day (live); `minTurnMs`: shorter turns end without a message
 */
function createNotifier({ presence: reading, text: wording, weather: { townClock }, tiers, minTurnMs = 30e3 }: Pick<Town, 'presence'|'text'|'weather'|'tiers'> & {minTurnMs?: number}) {
  const { derivePresence, limitAt, limitKey } = reading;
  const { activityPhrase, duration, errorName, modelTitle, timeLeft, untilText } = wording;
  /**
   * userId -> what is remembered of that person's town:
   *   agents   Map<agentId, memo>. A memo: `attention` — the call already announced as waiting for the person;
   *            `running` — whether a turn was running at the last review; `startedAt` — when that turn began, null
   *            when the transcript part the collector read does not say; `seenAt` — since when it has been seen
   *            running here; `ended` — the end of a turn (the sheet's `endId`) that is already known.
   *   limits   Map<limitKey, {kind, model, resetsAt, told}>: the limits that hold the town up. One with a moment
   *            it is lifted at is kept until that moment (its sheets may be gone by then), or until a session it
   *            held is answered again on the same allowance; one without a moment, for as long as a session is
   *            held by it. `told` — the person has had a message about it.
   *   shown    Map<sheet id, limitKey>: the limit each session (or helper) is held by: the one its turn was last
   *            seen to have run into, until the model answers it again (see noteLimits).
   */
  const memory: Map<string, Known> = new Map();

  function memoryOf(userId: string) {
    let known = memory.get(userId);
    if (!known) {
      known = { agents: new Map(), limits: new Map(), shown: new Map() };
      memory.set(userId, known);
    }
    return known;
  }

  /** The town's wording as the first words of a line. */
  const capital = (words: string) => words.charAt(0).toUpperCase() + words.slice(1);

  /** A piece of news about an agent. */
  const about = (fact: Fact, text: string, direct = false): Said => ({ text, agent: fact.id, reply: fact.takesLetters === true, direct });
  /** A piece of news of the whole town. */
  const ofTown = (text: string): Said => ({ text, agent: null, reply: false, direct: false });

  /** What the turn did, as a line of its own; nothing when the sheet has no count of it. */
  function workOf(fact: Fact) {
    const turn = fact.turn;
    if (!turn || !turn.calls) return '';
    return `\nДействий: ${turn.calls} · файлов: ${turn.files}${turn.failed ? ` · ошибок: ${turn.failed}` : ''}`;
  }

  /**
   * The gist of what the agent wrote at the end of the turn, under an empty line; nothing when the
   * sheet has none (a collector sends it only when the person asked it to).
   */
  const gistOf = (fact: Fact) => (fact.report ? `\n\n${fact.report}` : '');

  /** @param name what the agent is called (relay/names.ts) */
  function attentionText(name: string, presence: Extract<Presence, {mode: 'attention'}>) {
    if (presence.reason === 'approval') {
      return `🔐 ${name}: похоже, ждёт вашего разрешения\n${capital(activityPhrase(presence.waitingFor))}`;
    }
    const question = presence.waitingFor.detail;
    return `❓ ${name}: ждёт вашего ответа${question ? `\n${question}` : ''}`;
  }

  /** "лимит модели Fable 5.2", "пятичасовой лимит" */
  function limitWords(limit: Pick<LimitNow, 'kind'|'model'>) {
    if (limit.kind !== 'model') return LIMIT_WORDS[limit.kind] || LIMIT_WORDS.other;
    return limit.model ? `лимит модели ${modelTitle(limit.model)}` : 'лимит модели';
  }

  /**
   * When a limit will be lifted, as a line of a message; nothing when its sheet does not say.
   * The time of day is told where the clock of the person's city is known (their collector reports
   * its weather): this server's own clock is of another place.
   * @param limit a reading of limitAt
   * @param now relay clock, ms
   * @param weather the weather report of the person's town
   */
  function resetLine(limit: LimitNow, now: number, weather: Weather|null) {
    if (limit.resetsAt === null) return '';
    const left = timeLeft(limit.leftMs);
    if (!left) return '\nСброс с минуты на минуту.';
    const then = townClock(weather, limit.resetsAt, new Date(limit.resetsAt));
    if (!then.ofCity) return `\nСброс через ${left.toLowerCase()}.`;
    // (there is time left to tell of: so it is known how much)
    const at = untilText(then, townClock(weather, now, new Date(now)), limit.leftMs!).toLowerCase();
    return `\nСброс в ${at} (через ${left.toLowerCase()}).`;
  }

  function reachedText(name: string, limit: LimitNow, now: number, weather: Weather|null) {
    const another = limit.kind === 'model' ? '\nНа другой модели работать можно.' : '';
    return `⏳ ${name}: ход остановлен — исчерпан ${limitWords(limit)}${another}${resetLine(limit, now, weather)}`;
  }

  const liftedText = (limit: Pick<LimitNow, 'kind'|'model'>) =>`🟢 ${capital(limitWords(limit))} сброшен: ${limit.kind === 'model' ? 'модель снова доступна' : 'можно продолжать'}`;

  /**
   * @param agents the person's current fact sheets
   * @param now relay clock, ms
   * @param context.watched whether the person has the town open right now
   * @param context.weather the weather report of their town, when there is one
   * @returns the news, oldest first
   */
  function review(userId: string, agents: Fact[], now: number, { watched, weather = null }: { watched: boolean; weather?: Weather|null }): News[] {
    const known = memoryOf(userId);
    const memos = known.agents;
    const messages: News[] = [];
    const present = new Set<string>();
    const names = namesOf(agents);

    for (const fact of agents) {
      if (fact.role !== 'main') continue;
      present.add(fact.id);
      const name = names.of(fact);
      const helpers = agents.filter(other => other.role === 'sub' && other.parentId === fact.id);
      const presence = derivePresence(fact, helpers, now, tiers);
      let memo = memos.get(fact.id);
      if (!memo) {
        memo = { attention: null, asking: null, asked: null, running: false, startedAt: null, seenAt: 0, ended: null };
        memos.set(fact.id, memo);
      }

      // The question that was put to the person with its variants is held no more on its computer: it
      // was answered (in the window of the session, or from Telegram), or the turn was stopped.
      if (memo.asked !== null && !(fact.question && fact.question.key === memo.asked)) {
        messages.push({ agent: fact.id, askOver: memo.asked });
        memo.asked = null;
      }

      if (presence.mode === 'attention') {
        // the call's id, not its time: the same call arrives with slightly different times in every report
        const key = `${presence.reason}:${presence.waitingFor.id}`;
        if (memo.attention !== key) {
          // What is asked, with its variants, where the agent's computer holds it for Telegram. Where it
          // holds such questions and this one has not come yet, it is waited for a moment (ASK_GRACE_MS):
          // `asking` remembers since when.
          const ask = presence.reason === 'question' && fact.question ? { ...fact.question, name } : null;
          const onItsWay = presence.reason === 'question' && !ask && fact.asksHere === true;
          if (onItsWay && !(memo.asking && memo.asking.key === key)) memo.asking = { key, since: now };
          // (of a question on its way it is remembered since when: by the line above, if not before)
          if (!onItsWay || now - memo.asking!.since >= ASK_GRACE_MS) {
            memo.attention = key;
            memo.asking = null;
            if (ask) memo.asked = ask.key;
            messages.push({ ...about(fact, attentionText(name, presence)), ...(ask ? { ask } : {}) });
          }
        }
      }

      // a turn whose helpers are still at work is not over yet
      const running = presence.mode === 'work' || presence.mode === 'attention' || presence.mode === 'supervise';
      if (running && !memo.running) {
        memo.running = true;
        // a collector that met the turn midway has not read where it began
        memo.startedAt = fact.turnStartedAt || null;
        memo.seenAt = now;
      } else if (!running && memo.running) {
        memo.running = false;
        // A turn has ended when the sheet says so and names another end than the one known before.
        // Going quiet without an end is no news; neither is naming the same end again: what ran in
        // between was no turn (an idle session compacting its context).
        const turnEnded = fact.phase === 'done' && !(Boolean(fact.endId) && fact.endId === memo.ended);
        // a turn of unknown beginning lasted at least as long as it was seen running
        const lasted = fact.lastEventAt - (memo.startedAt === null ? memo.seenAt : memo.startedAt);
        const limit = turnEnded && fact.ended === 'error' ? limitAt(fact, now) : null;
        if (limit && !limit.lifted) {
          // A limit is one piece of news, whoever runs into it and however many times: the person
          // is told with the first turn it breaks off.
          const held = known.limits.get(limitKey(limit));
          if (!(held && held.told)) messages.push(about(fact, reachedText(name, limit, now, weather)));
          keep(known.limits, limit, true);
        } else if (turnEnded && fact.ended === 'error') {
          messages.push(about(fact, `⚠️ ${name}: ход прерван ошибкой API${fact.error ? `\n${capital(errorName(fact.error).toLowerCase())}` : ''}`));
        } else if (turnEnded && fact.ended === 'completed' && fact.letter) {
          // The turn began with a letter of the person: what the agent wrote at its end is the answer
          // to it. However short the turn was, and whether or not the town is being watched: it was asked for.
          messages.push(about(fact, `💬 ${name}:\n${fact.answer || 'Ход закончен, текста в ответе нет.'}`, true));
        } else if (turnEnded && fact.ended === 'completed' && lasted >= minTurnMs && !watched) {
          // How long it took is said when the relay saw the turn begin. What was done is said only when,
          // besides, the sheet's counts are of that turn from its beginning: a collector that started
          // again in the middle of a turn counts the part it read, and its sheet knows no beginning.
          const begun = memo.startedAt !== null;
          // (`begun`: it is known when)
          const counted = begun && fact.turnStartedAt !== null && Math.abs(fact.turnStartedAt - memo.startedAt!) <= SAME_MOMENT_MS;
          const took = begun && lasted >= 60e3 ? ` за ${duration(lasted).toLowerCase()}` : '';
          // (the title of the session has a line of its own, unless the name has said it already)
          const title = fact.title && !names.saysTitle(fact) ? `\n${fact.title}` : '';
          // (the gist is of this very end of the turn: a sheet has one only while that turn is over)
          messages.push(about(fact, `✅ ${name}: ход закончен${took}${counted ? workOf(fact) : ''}${title}${gistOf(fact)}`));
        }
      }
      if (!running && fact.phase === 'done') memo.ended = fact.endId;
    }

    for (const [id, memo] of memos) {
      if (present.has(id)) continue;
      // (a session that is gone holds no question either)
      if (memo.asked !== null) messages.push({ agent: id, askOver: memo.asked });
      memos.delete(id);
    }
    noteLimits(known, agents, now);
    return messages;
  }

  /**
   * Remembers a limit that holds a person's town up.
   * @param limits the limits remembered for that person
   * @param limit a reading of limitAt or limitsAt
   * @param told the person has had a message about it
   */
  function keep(limits: Known['limits'], limit: LimitNow, told: boolean) {
    const key = limitKey(limit);
    const held = limits.get(key);
    if (held) {
      held.told = held.told || told;
      return;
    }
    if (limits.size >= LIMITS_MAX) return;
    if (limit.leftMs !== null && limit.leftMs > LIMIT_AHEAD_MAX_MS) return;
    limits.set(key, { kind: limit.kind, model: limit.model, resetsAt: limit.resetsAt, told });
  }

  /**
   * Keeps the limits that hold a person's town up: every one its sheets show (those of helpers
   * too: it is one account), so that the person can be told when its time is up.
   * @param known what is remembered of that person's town
   */
  function noteLimits(known: Known, agents: Fact[], now: number) {
    const present = new Set<string>();
    for (const fact of agents) {
      present.add(fact.id);
      const limit = fact.phase === 'done' ? limitAt(fact, now) : null;
      if (limit && !limit.lifted) {
        known.shown.set(fact.id, limitKey(limit));
        keep(known.limits, limit, false);
        continue;
      }
      const key = known.shown.get(fact.id);
      if (key === undefined) continue;
      // What frees a session a limit held: the model answering it again (it has called a tool since,
      // or its turn ran to its end), or the time of the limit being up. A turn that only runs, or
      // was stopped, or broke off on something else, says nothing of the limit either way.
      const answered = fact.phase === 'done' ? fact.ended === 'completed' : fact.turn.calls > 0;
      if (!answered && !(limit && limit.lifted)) continue;
      known.shown.delete(fact.id);
      // An answer is also the end of the limit before its time (it was lifted, or paid for) — if it
      // is an answer of the same allowance: a session that went on with another model says nothing
      // of the limit of the first.
      const held = known.limits.get(key);
      if (answered && held && (held.kind !== 'model' || held.model === fact.model)) known.limits.delete(key);
    }
    for (const id of known.shown.keys()) if (!present.has(id)) known.shown.delete(id);
    // A limit that says no moment holds for as long as a session is held by it: with the last of
    // them freed, or gone, it is over.
    const holding = new Set(known.shown.values());
    for (const [key, limit] of known.limits) if (limit.resetsAt === null && !holding.has(key)) known.limits.delete(key);
  }

  /**
   * The limits whose time is up, for whoever they held up: one message for each. Asked between
   * reports and without them: a limit is lifted by the clock, whatever the person's computer does.
   * @param now relay clock, ms
   * @returns [userId, news] (see the top of the file)
   */
  function due(now: number): Array<[string, News[]]> {
    const out: Array<[string, News[]]> = [];
    for (const [userId, known] of memory) {
      const messages: News[] = [];
      for (const [key, limit] of known.limits) {
        if (limit.resetsAt === null || limit.resetsAt > now) continue;
        known.limits.delete(key);
        messages.push(ofTown(liftedText(limit)));
      }
      if (messages.length) out.push([userId, messages]);
    }
    return out;
  }

  return { review, due, forget: (userId: string) => memory.delete(userId) };
}

export { createNotifier };
