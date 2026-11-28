/**
 * The town's own reading of fact sheets and its wording, for the relay: what an agent is doing, what
 * stands in its way, what to call it. These are the page's modules (ES modules in ./public), so the
 * bot and the town can never say different things about the same sheet. Loaded once, when the relay starts.
 */

import path from 'path';
import { pathToFileURL } from 'url';
import type { Town } from '../types/town.ts';

const PAGE = path.join(import.meta.dirname, '..', 'public', 'js');
const load = (...parts: string[]) => import(pathToFileURL(path.join(PAGE, ...parts)).href);

/**
 * @returns
 *          the modules sim/presence.ts, ui/text.ts, sim/weather.ts and sim/daybook.ts of the page, and
 *          the timing of an agent's day as the page has it for real sessions (config.ts TIERS.live)
 */
async function loadTown(): Promise<Town> {
  const [presence, text, weather, daybook, config] = await Promise.all([
    load('sim', 'presence.ts'), load('ui', 'text.ts'), load('sim', 'weather.ts'), load('sim', 'daybook.ts'), load('config.ts'),
  ]);
  return { presence, text, weather, daybook, tiers: config.TIERS.live };
}

export { loadTown };
