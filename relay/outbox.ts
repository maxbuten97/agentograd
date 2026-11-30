/**
 * What the bot says to people, on its way to their chats: queued for each chat and sent one by one,
 * in the order it was said, no faster than Telegram allows; tried again while Telegram cannot be
 * reached, and dropped once it is too old to be worth sending. Who it sends through, the bot says
 * (relay/bot.ts).
 *
 * What is queued is a message as the bot makes it. One that is `direct` answers what the person
 * wrote or pressed themself: it is no notification, so it is sent whether or not they want
 * notifications, and is not counted as one. No more than so many notifications an hour go to one
 * person (one that was given up has not gone to them, and is not counted).
 *
 * A message Telegram could not be reached for is said to whoever made the outbox (`unreached`), so
 * is one that is given up (`gaveUp`), and so is a queue that has gone out to its last message
 * (`drained`): the bot knows from them since when a person has not been hearing it, whether anything
 * was lost on the way, and tells them what they missed once it gets through again.
 */

import { logTime } from './log.ts';
import type { ApiFailure } from './bot.ts';

const MAX_NOTIFICATIONS_PER_HOUR = 30;
/**
 * So many messages may wait for one chat. More than that wait only when Telegram cannot be reached
 * for long, or when somebody writes to the bot faster than it may answer: what is said to that chat
 * meanwhile is dropped, so that the queue of one chat cannot grow without end.
 */
const QUEUE_MAX = 50;

/** How the messages are paced. */
const PACE = {
  /** between two messages to one chat: Telegram allows about one a second */
  gapMs: 1200,
  /** waits before the same message is tried again while Telegram cannot be reached */
  retryMs: [2000, 5000, 15000, 30000],
  /** a message that could not be delivered for this long is dropped: a notification is no longer news, and an answer comes too late to be one */
  keepMs: 10 * 60e3,
};

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

/** Telegram answered, and with a refusal that asking again does not change (the request itself is wrong). */
const refusedForGood = (err: ApiFailure) => err.code !== undefined && err.code !== 429 && err.code < 500;

/** No answer came from Telegram at all (the network failed, the time ran out), or its servers said they are down. */
const unanswered = (err: ApiFailure) => err.code === undefined || err.code >= 500;

/** A message as it waits: `queuedAt` is when it was said. */
type Waiting<Message> = {message: Message, queuedAt: number};

/** The queue of one chat. */
interface Box<Message> {
  queue: Array<Waiting<Message>>;
  sending: boolean;
  /** the message that is being sent this very moment: it cannot be taken back */
  current: Waiting<Message>|null;
  /** when each of the notifications of the last hour was said */
  sentAt: number[];
  full: boolean;
}

/**
 * @template Message what is queued: whatever its sender makes of a message (`direct`:
 *           it answers what the person did themself, and is sent whether or not they want notifications)
 * @param deps.deliver sends one message; rejects the way
 *        relay/bot.ts telegramApi does (an Error with `code` and `retryAfter` when Telegram says no)
 * @param deps.wanted whether the person wants notifications now: they may have
 *        left, or switched them off, while one was waiting
 * @param deps.blocked the person does not let the bot write to them
 * @param deps.unreached Telegram could not be reached for a message to this person: `since` is when
 *        that message was said. Told at every such attempt
 * @param deps.gaveUp a message is given up, undelivered: Telegram could not be reached for it for
 *        too long, or refused it for good (`refused`: sent again, it would be refused again)
 * @param deps.drained nothing waits for this person any more: whatever was queued for them has
 *        been sent, given up, or taken back
 * @param deps.pace other waits than the usual ones
 */
function createOutbox<Message extends {direct?: boolean}>({ deliver, wanted, blocked, unreached = () => {}, gaveUp = () => {}, drained = () => {}, pace }: {
  deliver: (userId: string, message: Message) => Promise<unknown>;
  wanted: (userId: string) => boolean;
  blocked: (userId: string) => void;
  unreached?: (userId: string, since: number) => void;
  gaveUp?: (userId: string, message: Message, refused: boolean) => void;
  drained?: (userId: string) => void;
  pace?: Partial<typeof PACE>;
}) {
  const timing = { ...PACE, ...pace };
  let stopped = false;
  const boxes: Map<string, Box<Message>> = new Map();
  /** whoever waits for everything to be sent (see `idle`) */
  const waiting: Array<() => void> = [];

  const busy = () => [...boxes.values()].some(box => box.sending);

  /**
   * A message leaves the queue it waits in. One that leaves undelivered has not gone to the person:
   * a notification among them is not counted as one of their hour.
   */
  function leave(box: Box<Message>, item: Waiting<Message>, delivered: boolean) {
    const index = box.queue.indexOf(item);
    if (index !== -1) box.queue.splice(index, 1);
    if (delivered || item.message.direct) return;
    const counted = box.sentAt.indexOf(item.queuedAt);
    if (counted !== -1) box.sentAt.splice(counted, 1);
  }

  /** Sends what is queued for a person, one by one. */
  async function drain(userId: string) {
    // (asked for by `push` alone, which has made sure of the box)
    const box = boxes.get(userId)!;
    if (box.sending) return;
    box.sending = true;
    let attempt = 0;
    while (box.queue.length && !stopped) {
      const next = box.queue[0];
      // a notification that waits in the queue is still subject to the person's wishes
      if (!next.message.direct && !wanted(userId)) {
        leave(box, next, false);
        continue;
      }
      let wait = timing.gapMs;
      box.current = next;
      try {
        await deliver(userId, next.message);
        leave(box, next, true);
        attempt = 0;
      } catch (err) {
        // (`deliver` rejects the way a call of the Bot API does: relay/bot.ts `ApiFailure`)
        const failure = err as ApiFailure;
        if (unanswered(failure)) unreached(userId, next.queuedAt);
        if (failure.code === 403) {
          // the person blocked the bot or never started it: nothing is written until they start it again
          blocked(userId);
          for (const item of [...box.queue]) leave(box, item, false);
        } else if (refusedForGood(failure) || Date.now() - next.queuedAt >= timing.keepMs) {
          console.error(`[бот] ${logTime()} сообщение не отправлено: ${failure.message}`);
          leave(box, next, false);
          attempt = 0;
          gaveUp(userId, next.message, refusedForGood(failure));
        } else {
          // no answer, or "later": it stays first in the queue and is tried again
          wait = failure.retryAfter ? failure.retryAfter * 1000 : timing.retryMs[Math.min(attempt, timing.retryMs.length - 1)];
          attempt++;
        }
      }
      box.current = null;
      await sleep(wait);
    }
    box.sending = false;
    if (!box.queue.length) {
      box.full = false;
      // (a chat with nothing on its way, and no notifications to count, is not kept in mind)
      if (!box.sentAt.length) boxes.delete(userId);
      drained(userId);
    }
    if (!busy()) for (const resolve of waiting.splice(0)) resolve();
  }

  return {
    /** Queues a message: a notification for a person who wants them, an answer for whoever it answers. */
    push(userId: string, message: Message) {
      if (!message.direct && !wanted(userId)) return;
      let box = boxes.get(userId);
      if (!box) {
        box = { queue: [], sending: false, current: null, sentAt: [], full: false };
        boxes.set(userId, box);
      }
      if (box.queue.length >= QUEUE_MAX) {
        // (said once for a queue that is full, not for every message that does not fit)
        if (!box.full) console.error(`[бот] ${logTime()} одному чату ждёт отправки уже ${QUEUE_MAX} сообщений: новые не ставятся в очередь, пока она не разойдётся.`);
        box.full = true;
        return;
      }
      const now = Date.now();
      if (!message.direct) {
        box.sentAt = box.sentAt.filter(at => now - at < 3600e3);
        if (box.sentAt.length >= MAX_NOTIFICATIONS_PER_HOUR) return;
        box.sentAt.push(now);
      }
      box.queue.push({ message, queuedAt: now });
      drain(userId);
    },

    /** Whether something that waits for a person is `which`. (What is being sent this very moment waits still.) */
    holds(userId: string, which: (message: Message) => boolean): boolean {
      const box = boxes.get(userId);
      return box !== undefined && box.queue.some(item => which(item.message));
    },

    /**
     * Takes out of a person's queue what waits there and is `which`: it is not to be said any more.
     * The message that is being sent this very moment stays: it cannot be taken back.
     */
    drop(userId: string, which: (message: Message) => boolean) {
      const box = boxes.get(userId);
      if (!box) return;
      for (const item of [...box.queue]) if (item !== box.current && which(item.message)) leave(box, item, false);
    },

    /** @returns resolves when nothing is on its way to anybody: at once, when that is so already */
    idle(): Promise<void> {
      return busy() ? new Promise(resolve => waiting.push(resolve)) : Promise.resolve();
    },

    stop() {
      stopped = true;
    },
  };
}

export { createOutbox, unanswered };
