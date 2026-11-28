/**
 * Settings of the relay, from the command line and the environment.
 *
 *   TELEGRAM_BOT_TOKEN       token of the bot from @BotFather (required)
 *   PUBLIC_URL               https address under which Telegram opens the Mini App
 *   PORT, HOST               where the relay listens (default 127.0.0.1:4848, behind an HTTPS proxy)
 *   AGENTOGRAD_DATA_DIR      where the user list and the signing key are kept (default ./data/relay)
 *   AGENTOGRAD_ALLOW_USERS   comma-separated Telegram user ids; when set, only they may use the bot
 *   AGENTOGRAD_MAX_USERS     how many people may register (default 500)
 *
 *   --dev                    no Telegram at all: a fixed test token, no bot, loopback only
 */

import path from 'path';

/** The token used in --dev mode. Known to everybody: it must never guard real data. */
const DEV_TOKEN = '1:agentograd-development-token';

class ConfigError extends Error {}

/** What a token of a bot looks like, as @BotFather hands it out: the number of the bot, a colon, and its secret. */
const isBotToken = (text: unknown) => typeof text === 'string' && /^\d+:[\w-]{10,}$/.test(text);

const positive = (value: string|undefined, fallback: number) => {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : fallback;
};

function readConfig(argv: string[], env: Record<string, string|undefined>) {
  const dev = argv.includes('--dev');
  const port = positive(env.PORT, 4848);

  const botToken = dev ? DEV_TOKEN : env.TELEGRAM_BOT_TOKEN || '';
  if (!isBotToken(botToken)) {
    throw new ConfigError('Нужен токен бота: переменная окружения TELEGRAM_BOT_TOKEN (его выдаёт @BotFather). Для отладки без Telegram есть ключ --dev.');
  }

  const localUrl = `http://localhost:${port}`;
  const publicUrl = (dev ? localUrl : env.PUBLIC_URL || localUrl).replace(/\/+$/, '');
  if (!URL.canParse(publicUrl) || !/^https?:$/.test(new URL(publicUrl).protocol)) {
    throw new ConfigError(`PUBLIC_URL должен быть адресом вида https://example.com, получено: ${publicUrl}`);
  }

  const allow = String(env.AGENTOGRAD_ALLOW_USERS || '').split(',').map(id => id.trim()).filter(Boolean);
  if (allow.some(id => !/^\d+$/.test(id))) throw new ConfigError('AGENTOGRAD_ALLOW_USERS: ожидаются числовые id пользователей Telegram через запятую.');

  return {
    dev,
    port,
    // in --dev mode forged sign-ins are possible by design, so nothing but this computer may connect
    host: dev ? '127.0.0.1' : env.HOST || '127.0.0.1',
    botToken,
    publicUrl,
    /** Telegram opens Mini Apps only from https addresses */
    miniAppReady: publicUrl.startsWith('https://'),
    botEnabled: !dev,
    // test people of --dev mode never mix with real ones
    dataDir: path.resolve(env.AGENTOGRAD_DATA_DIR || path.join(import.meta.dirname, '..', 'data', dev ? 'dev' : 'relay')),
    allowUsers: allow.length ? new Set(allow) : null,
    maxUsers: positive(env.AGENTOGRAD_MAX_USERS, 500),

    /** sign-in data from Telegram is accepted for this long after it was issued */
    signInMaxAgeSec: 24 * 3600,
    /** a computer that has not reported for this long is shown as offline */
    offlineMs: 45e3,
    /** how long the last report of an offline computer is kept (its agents go home and to bed meanwhile) */
    keepMs: 12 * 3600e3,
    maxBodyBytes: 256 * 1024,
    /** reports from one person are accepted at most this often */
    minPushIntervalMs: 150,
    maxViewersPerUser: 4,
    maxMachinesPerUser: 4,
  };
}

/** The settings of the relay, as `readConfig` reads them. */
export type Config = ReturnType<typeof readConfig>;

export { readConfig, ConfigError, isBotToken };
