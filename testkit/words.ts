/**
 * A notifier whose news is read as texts alone. What the notifier makes is pieces of news: a text,
 * and which agent it is about (relay/notifier.ts). Most tests are about what is said and when, and
 * read the texts; those about whom a piece of news is of take the notifier as it is.
 */

import type { createNotifier } from '../relay/notifier.ts';

type Notifier = ReturnType<typeof createNotifier>;
/** the texts of pieces of news (one that only says a question is over has none) */
type Texts = Array<string|undefined>;

function inWords(notifier: Notifier) {
  return {
    review: (...args: Parameters<Notifier['review']>): Texts => notifier.review(...args).map(news => news.text),
    due: (now: number): Array<[string, Texts]> => notifier.due(now).map(([userId, news]) => [userId, news.map(one => one.text)]),
    forget: (userId: string) => notifier.forget(userId),
  };
}

export { inWords };
