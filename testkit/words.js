'use strict';

/**
 * A notifier whose news is read as texts alone. What the notifier makes is pieces of news: a text,
 * and which agent it is about (relay/notifier.js). Most tests are about what is said and when, and
 * read the texts; those about whom a piece of news is of take the notifier as it is.
 */

/**
 * @param {ReturnType<import('../relay/notifier').createNotifier>} notifier
 * @returns {{review: (...args: any[]) => string[], due: (now: number) => Array<[string, string[]]>, forget: (userId: string) => void}}
 */
function inWords(notifier) {
  return {
    review: (...args) => notifier.review(...args).map(news => news.text),
    due: now => notifier.due(now).map(([userId, news]) => [userId, news.map(one => one.text)]),
    forget: userId => notifier.forget(userId),
  };
}

module.exports = { inWords };
