/**
 * What the «Настройки» window says of how this computer is set up, and which of its parts it
 * shows: worked out of what the town tells its page (server/setup.ts). Pure text.
 */

/**
 * What the town tells its page of how this computer is set up (server/setup.ts `state`): the answer
 * to GET /api/setup, and to every change. Said once, for the town and its page, in types/setup.d.ts.
 */
export type SetupState = import('../../../types/setup.ts').SetupState;

/** the Telegram side of the town */
type SetupTelegram = import('../../../types/setup.ts').SetupTelegram;

/** what the collector of this computer sends, and takes */
type SetupSending = import('../../../types/setup.ts').SetupSending;

/** whom the collector of this computer reports to */
type SetupComputer = import('../../../types/setup.ts').SetupComputer;

/** How a place the program found by itself was found (asked by whatever the town says of it: what this table does not know is told as found by the zone). */
const FOUND_BY: Record<string, string|undefined> & {zone: string} = { address: 'по интернет-адресу компьютера', zone: 'по часовому поясу' };

/** A line of the window that says how something stands. */
export interface Line {
  text: string;
  /**
   * good: it works; bad: it does not, and the person can do something about it;
   * plain: it is not set up, or is on its way
   */
  tone: 'good'|'bad'|'plain';
}

/** @param weather @returns whose weather the town has */
export function weatherLine(weather: SetupState['weather']): Line {
  if (weather.mode === 'off') return { text: 'Погода выключена: ничего и ни у кого не запрашивается.', tone: 'plain' };
  if (weather.mode === 'none') return { text: 'По часовому поясу этого компьютера город не определить: назовите его.', tone: 'bad' };
  if (!weather.place) return { text: weather.mode === 'named' ? `Ищу город «${weather.city}»…` : 'Определяю город…', tone: 'plain' };
  const whose = weather.mode === 'named' ? 'город назван вами' : `город определён сам, ${(weather.by && FOUND_BY[weather.by]) || FOUND_BY.zone}`;
  return weather.known
    ? { text: `${weather.place} — ${whose}.`, tone: 'good' }
    : { text: `${weather.place} — ${whose}. Погода пока не получена: open-meteo.com не отвечает.`, tone: 'plain' };
}

/** A person as the window names them: "Анна (@anna_k)", "@anna_k", "Анна"; nothing when neither is known. */
function personName(person: {name: string|null, username: string|null}|null) {
  if (!person) return '';
  const nick = person.username ? `@${person.username}` : '';
  return person.name ? `${person.name}${nick ? ` (${nick})` : ''}` : nick;
}

/** What is said of the computer's tie, after what is said of the bot. @param computer */
function computerWords(computer: SetupComputer|null) {
  if (!computer) return 'Компьютер пока не привязан.';
  if (computer.where === 'elsewhere') return `Сборщик этого компьютера отчитывается другому серверу${computer.server ? `: ${computer.server}` : ''}.`;
  const whose = personName(computer.person);
  const tied = whose ? `Компьютер привязан: ${whose}.` : 'Компьютер привязан.';
  return computer.online === null ? tied : `${tied} ${computer.online ? 'Сборщик на связи.' : 'Сборщик пока не на связи.'}`;
}

/** Where the Telegram side writes what is the matter with it: its journal, from the folder of the program. */
const JOURNAL = 'в папке программы, data\\keeper\\logs\\tunnel.log';

/** Why the Telegram side does not answer, as far as the keeper tells. */
function silentSide(programs: Record<string, string>|null): Line {
  if (!programs) return { text: 'Токен сохранён, но Telegram-часть не запущена: откройте Агентоград ярлыком или запустите node keeper.ts start.', tone: 'bad' };
  switch (programs.tunnel) {
    case 'running':
      return { text: 'Открываю адрес для Telegram и запускаю бота: это занимает до минуты…', tone: 'plain' };
    case 'waiting':
      return { text: `Telegram-часть не запускается, смотритель пробует снова. Причина записана в её журнале: ${JOURNAL}.`, tone: 'bad' };
    case 'refused':
      return { text: `Telegram-часть не принимает свои настройки. Что не так, записано в её журнале: ${JOURNAL}.`, tone: 'bad' };
    case undefined:
      return { text: 'Смотритель запущен без Telegram-части: остановите его и запустите заново (node keeper.ts stop, затем start).', tone: 'bad' };
    default:
      return { text: 'Telegram-часть остановлена.', tone: 'bad' };
  }
}

/**
 * @param telegram what the town tells of its Telegram side
 * @param programs how the keeper's programs stand; null: no keeper runs them
 * @returns how the bot of this computer stands, and whose agents it shows
 */
export function telegramLine(telegram: SetupTelegram, programs: Record<string, string>|null): Line {
  if (telegram.token === 'none') {
    return telegram.computer
      ? { text: `Своего бота нет. ${computerWords(telegram.computer)}`, tone: 'plain' }
      : { text: 'Свой бот не подключён: городок виден только на этом компьютере.', tone: 'plain' };
  }
  if (telegram.trouble) return { text: telegram.trouble, tone: 'bad' };
  if (!telegram.bot) return silentSide(programs);
  switch (telegram.bot.state) {
    case 'bad-token':
      return { text: 'Telegram не принял токен. Проверьте, что он скопирован целиком, и вставьте его ещё раз.', tone: 'bad' };
    case 'polling': {
      const bot = telegram.bot.username ? `Бот @${telegram.bot.username} работает.` : 'Бот работает.';
      const address = telegram.address ? '' : ' Адрес для Telegram ещё открывается: кнопка «Городок» появится у бота чуть позже.';
      const tied = telegram.computer && telegram.computer.where === 'here';
      return { text: `${bot} ${computerWords(telegram.computer)}${address}`, tone: tied && telegram.address ? 'good' : 'plain' };
    }
    case 'retrying': {
      // (Telegram does not answer: at the start of the bot, or in the middle of its work. It asks again by itself.)
      const bot = telegram.bot.username ? `бот @${telegram.bot.username}` : 'бот';
      return { text: `Нет связи с Telegram: ${bot} пробует снова…`, tone: 'plain' };
    }
    default:
      // ('starting': the bot is asking Telegram for the first time)
      return { text: 'Бот запускается…', tone: 'plain' };
  }
}

/**
 * What is the matter with the letters to the agents, when they are on and something is.
 * @param letters what the town tells of them
 * @returns null: nothing to say (they are off, or they work)
 */
export function lettersLine(letters: {wanted: boolean, on: boolean, trouble: string|null}): Line|null {
  if (!letters.wanted || letters.on) return null;
  if (letters.trouble) return { text: letters.trouble, tone: 'bad' };
  return { text: 'Хуков Агентограда сейчас нет в настройках Claude Code: выключите сообщения и включите снова.', tone: 'bad' };
}

/**
 * Which parts of the window are shown, and what its fields are called.
 * @param state what the town tells its page
 */
export function partsShown({ telegram }: Pick<SetupState, 'telegram'>): {botForm: boolean, botHow: boolean, tokenHint: string, tokenButton: string, link: string|null, sending: boolean, untie: boolean, telegramOff: boolean} {
  const own = telegram.token !== 'environment';
  const has = telegram.token !== 'none';
  return {
    /** a token that the environment names is not the window's to change: there is no field for it */
    botForm: own,
    /** how to get a bot is told to whoever has none yet */
    botHow: !has,
    /** what the empty field of the token says: what a token looks like, or that there is one and how to replace it */
    tokenHint: has ? 'сохранён; новый заменит его' : '123456789:AAE…',
    tokenButton: has ? 'Заменить токен' : 'Подключить бота',
    /** the link that ties the computer to its person: while the bot answers and the computer is tied to nobody */
    link: telegram.link || null,
    /** what the collector sends matters once it has somebody to send to */
    sending: Boolean(telegram.computer),
    untie: Boolean(telegram.computer && telegram.computer.where === 'here'),
    telegramOff: telegram.token === 'file',
  };
}
