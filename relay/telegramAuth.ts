/**
 * Who opened the Mini App. Telegram gives the page a signed query string (`initData`); the page
 * sends it with every request, and the signature proves which Telegram user it belongs to.
 *
 * https://core.telegram.org/bots/webapps#validating-data-received-via-the-mini-app
 *   secret key = HMAC-SHA-256 of the bot's token, with the constant string "WebAppData" as the key
 *   hash       = hex of HMAC-SHA-256 of the data-check-string, with the secret key as the key
 *   data-check-string = all received fields except `hash`, sorted by name, "key=value", joined by "\n"
 */

import crypto from 'crypto';

function signatureOf(fields: [string, string][], botToken: string) {
  const checkString = fields
    .filter(([key]) => key !== 'hash')
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([key, value]) => `${key}=${value}`)
    .join('\n');
  const secret = crypto.createHmac('sha256', 'WebAppData').update(botToken).digest();
  return crypto.createHmac('sha256', secret).update(checkString).digest();
}

/**
 * @param initData the query string from Telegram.WebApp.initData, as whoever asks sent it: of no known
 *        type until it is looked at here
 * @param options how old the sign-in may be
 * @returns the Telegram user, or null when the data is not genuine or too old
 */
function readSignIn(initData: unknown, botToken: string, { maxAgeSec, now = Date.now() }: {maxAgeSec: number, now?: number}): {id: string, firstName: string|null}|null {
  if (typeof initData !== 'string' || !initData || initData.length > 8192) return null;
  const fields = [...new URLSearchParams(initData)];
  const hash = new Map(fields).get('hash');
  if (!hash || !/^[0-9a-f]{64}$/.test(hash)) return null;
  if (!crypto.timingSafeEqual(signatureOf(fields, botToken), Buffer.from(hash, 'hex'))) return null;

  // From here on the fields are known to come from Telegram.
  const values = new Map(fields);
  const issuedAt = Number(values.get('auth_date'));
  if (!Number.isFinite(issuedAt) || now / 1000 - issuedAt > maxAgeSec) return null;
  let user;
  try {
    user = JSON.parse(values.get('user') || 'null');
  } catch (err) {
    return null; // signed, but it does not name a user: nobody to sign in
  }
  if (!user || !Number.isSafeInteger(user.id) || user.id <= 0) return null;
  return { id: String(user.id), firstName: typeof user.first_name === 'string' ? user.first_name : null };
}

/**
 * Builds sign-in data exactly as Telegram does. Used by the tests and by --dev mode, where the
 * token is a public test value; with a real token only its owner can do this.
 */
function writeSignIn(user: {id: number, first_name?: string}, botToken: string, issuedAtSec: number) {
  const fields: [string, string][] = [['auth_date', String(issuedAtSec)], ['query_id', 'AAF-agentograd'], ['user', JSON.stringify(user)]];
  const params = new URLSearchParams(fields);
  params.set('hash', signatureOf(fields, botToken).toString('hex'));
  return params.toString();
}

export { readSignIn, writeSignIn };
