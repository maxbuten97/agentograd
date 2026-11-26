/**
 * What the page of the town (public/js) finds in its browser besides what every browser has. These
 * are things of the window and of the document themselves, which a comment in a script of the page
 * cannot describe: so they are said here, once.
 *
 * Only the page has a browser to find them in: this folder is read by the page's check alone
 * (tsconfig.page.json). The programs (server, relay, keeper) are checked without a browser, and
 * take the shapes they share with the page from the folder above (tsconfig.json).
 */

/** The Mini App of Telegram, as far as the page uses it (tg/miniapp.js; https://core.telegram.org/bots/webapps). */
interface TelegramWebApp {
  /** the signed launch data; '' when the page was opened outside Telegram */
  initData: string;
  /** (clients older than 6.0 do not have it: the page asks for it before it asks it) */
  isVersionAtLeast(version: string): boolean;
  ready(): void;
  expand(): void;
  /** since 7.7 */
  disableVerticalSwipes(): void;
  /** since 6.1; a colour as '#rrggbb' since 6.9 */
  setHeaderColor(color: string): void;
  setBackgroundColor(color: string): void;
  /** since 6.1 */
  HapticFeedback: { notificationOccurred(type: 'error' | 'success' | 'warning'): void };
}

interface Window {
  /** put there by telegram-web-app.js (tg.html), where that script could be loaded */
  Telegram?: { WebApp?: TelegramWebApp };
  /** Web Audio under the name the browsers that had it first gave it */
  webkitAudioContext?: typeof AudioContext;
}

interface Document {
  /** the screen of the town: the one canvas of index.html and of tg.html */
  getElementById(elementId: 'screen'): HTMLCanvasElement | null;
}
