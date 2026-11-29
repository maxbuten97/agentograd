/**
 * What the page says in words besides what happens in town: the scene for whoever cannot look at a
 * canvas, the notice of an empty town, and how the help window explains the weather. Pure text.
 */

import { statusLine, placeLine, weatherLine, limitUntil } from './text.ts';
import type { Actor } from '../sim/actor.ts';
import type { TownLimit } from '../sim/director.ts';
import type { StreamState } from '../data/stream.ts';

/**
 * The scene in words, as a screen reader will read it out: the limit that holds the town up, if one
 * does; the weather, if it is known (a guess by the calendar is not told); then everybody in town.
 * @param scene.actors agents and helpers (`kind`, `name`, `fact`, `intent`)
 * @param scene.place the name of the town's city, where it is told
 * @param scene.limit Director.limit
 * @returns in lower case: these are read, not looked at
 */
export function sceneLines({ actors, air, place, limit }: {
  actors: Actor[];
  air: import('../sim/weather.ts').Air;
  place: string|null;
  limit: TownLimit|null;
}): string[] {
  const lines = [];
  if (limit) lines.push(limitUntil(limit, limit.until));
  if (air.from === 'report') lines.push(`погода${place ? ` (${place})` : ''}: ${weatherLine(air)}`);
  for (const actor of actors) {
    const who = actor.kind === 'agent' ? `${actor.name} (${actor.fact.project || 'без проекта'})` : `${actor.name}, помощник`;
    lines.push(`${who}: ${statusLine(actor.fact, actor.intent)} — ${placeLine(actor)}`);
  }
  return lines.map(line => line.toLowerCase());
}

const NOBODY = ['В ГОРОДЕ ПОКА НИКОГО', 'НЕДАВНИХ СЕССИЙ CLAUDE CODE НЕТ.', 'НАЧНИТЕ СЕССИЮ — ЖИТЕЛЬ ПОЯВИТСЯ САМ.'];

/**
 * What is said when the source of the town's facts does not answer. On this computer that means the
 * town's own program is not running: the shortcut starts it, and so does the keeper.
 */
const NO_ANSWER = {
  telegram: ['НЕТ СВЯЗИ С СЕРВЕРОМ', 'ПРОВЕРЬТЕ ИНТЕРНЕТ.'],
  here: ['ГОРОДОК НЕ ЗАПУЩЕН', 'ОТКРОЙТЕ ЯРЛЫК «АГЕНТОГРАД»', 'ИЛИ: NODE KEEPER.JS START'],
};

/**
 * What the window in the middle of the town says: that its facts have stopped coming, or why it is
 * empty and what to do about it.
 * @param town.inTelegram the page is the Mini App, behind a relay
 * @param town.residents how many agents the town has
 * @param town.source the
 *        data source (`denied`, `connected`, `lost`, `meta.collector`): data/stream.ts, or the demo, which is never lost
 * @returns the lines of the notice, the first one its heading; null when there is nothing to say
 */
export function townNotice({ demo, inTelegram, residents, source }: {
  demo: boolean;
  inTelegram: boolean;
  residents: number;
  source: {denied: boolean, connected: boolean|null, lost?: boolean, meta: Partial<StreamState>};
}): string[]|null {
  if (demo) return null;
  // An empty town says at once that nobody answers. One with residents waits a little (a server that
  // is being started again is back within a moment): after that, whoever is seen there is only who
  // was there when the facts last came, and that is said over them.
  if (!source.denied && (source.lost || (source.connected === false && !residents))) return inTelegram ? NO_ANSWER.telegram : NO_ANSWER.here;
  if (residents) return null;
  if (source.denied) {
    return ['ВХОД НЕ ПОДТВЕРЖДЁН', 'ОТКРОЙТЕ ГОРОДОК ИЗ TELEGRAM:', 'КНОПКА «ГОРОДОК» В ЧАТЕ С БОТОМ.', 'ИЛИ НАЖМИТЕ «ДЕМО».'];
  }
  if (source.connected === null) return null; // still asking
  // (on the computer itself: what else there is to do meanwhile, and where the town is set up)
  if (!inTelegram) return [...NOBODY, 'ИЛИ НАЖМИТЕ D: ДЕМО-РЕЖИМ', 'ГОРОД И TELEGRAM: КНОПКА ⚙ ВВЕРХУ'];
  // (what the relay says of the person's computer; of one it says nothing of, as of one it has never heard from)
  const computer = source.meta.collector;
  if (!computer || !computer.seenAt) return ['КОМПЬЮТЕР НЕ ПОДКЛЮЧЁН', 'НАЖМИТЕ «ПК» ВВЕРХУ:', 'ТАМ КОМАНДА ДЛЯ ЗАПУСКА.'];
  if (!computer.online) return ['КОМПЬЮТЕР НЕ НА СВЯЗИ', 'ЗАПУСТИТЕ НА НЁМ КОМАНДУ', 'ИЗ ОКНА «ПК».'];
  return NOBODY;
}

/**
 * The lines of the help window about the weather: where the town's weather comes from, and how to
 * say which city it is to be of.
 * @param town.known the weather of the town's city is known
 * @param town.place the name of that city, where it is told
 */
export function weatherHelp({ demo, inTelegram, known, place }: { demo: boolean; inTelegram: boolean; known: boolean; place: string|null }): string[] {
  if (demo) return ['В ДЕМО ПОГОДА ВЫДУМАНА, КАК И ЖИТЕЛИ.'];
  // where the city is said: on this computer, in its settings (the button with the cog-wheel); for a
  // town in Telegram, to the collector of the person's computer
  const where = inTelegram ? 'СБОРЩИК С --CITY ГОРОД' : 'КНОПКА ⚙ ВВЕРХУ';
  if (!known) return [`ПОГОДА НЕ ИЗВЕСТНА. ВАШ ГОРОД: ${where}`];
  return [
    place ? `ПОГОДА: ${place}, КАК ТАМ СЕЙЧАС (OPEN-METEO.COM).` : 'ПОГОДА — КАК СЕЙЧАС В ВАШЕМ ГОРОДЕ (OPEN-METEO.COM).',
    place || !inTelegram ? `НЕ ТОТ ГОРОД? ${where}` : 'ПОКАЗАТЬ ЕГО НАЗВАНИЕ: СБОРЩИК С --SHOW-CITY',
  ];
}
