'use strict';

/**
 * The town's own reading of fact sheets and its wording, for the relay: what an agent is doing, what
 * stands in its way, what to call it. These are the page's modules (ES modules in ./public), so the
 * bot and the town can never say different things about the same sheet. Loaded once, when the relay starts.
 */

const path = require('path');
const { pathToFileURL } = require('url');

const PAGE = path.join(__dirname, '..', 'public', 'js');
const load = (...parts) => import(pathToFileURL(path.join(PAGE, ...parts)).href);

/**
 * @returns {Promise<{presence: object, text: object, weather: object, daybook: object, tiers: object}>}
 *          the modules sim/presence.js, ui/text.js, sim/weather.js and sim/daybook.js of the page, and
 *          the timing of an agent's day as the page has it for real sessions (config.js TIERS.live)
 */
async function loadTown() {
  const [presence, text, weather, daybook, config] = await Promise.all([
    load('sim', 'presence.js'), load('ui', 'text.js'), load('sim', 'weather.js'), load('sim', 'daybook.js'), load('config.js'),
  ]);
  return { presence, text, weather, daybook, tiers: config.TIERS.live };
}

module.exports = { loadTown };
