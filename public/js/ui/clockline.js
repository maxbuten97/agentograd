/**
 * The line at the top of the screen that says where and when the town is: its clock, the city the
 * clock and the weather are of, and how warm it is outdoors there — "ПН 21:22 (ТОМСК) +3°".
 * Where it stands and what of it fits is worked out here; hud.js draws it.
 */

import { textWidth, fitText } from '../gfx/font.js';
import { clockText, degrees } from './text.js';

/** Pixels between the parts of the line, and between the line and what stands beside it. */
export const PART_GAP = 5;
const TITLE = 'АГЕНТОГРАД';
/** A name of a city cut shorter than this says nothing: it is left out instead. */
const SHORTEST_PLACE = textWidth('(АБВ…)');

/**
 * A part of the line: the clock, the name of the city (in brackets), or the degrees.
 * @typedef {{kind: 'clock'|'place'|'temp', text: string}} LinePart
 */

/** @param {Array<{text: string}>} parts @returns {number} how wide the parts are together, with the gaps between them */
export const lineWidth = parts => parts.reduce((sum, part) => sum + textWidth(part.text), 0) + PART_GAP * Math.max(0, parts.length - 1);

/**
 * @param {object} town
 * @param {{weekday: number, hour: number, minute: number}} town.clock sim/weather.js townClock
 * @param {string|null} town.place the name of the town's city, when it is known
 * @param {number|null} town.tempC degrees outdoors, when the weather is known
 * @param {string} [town.note] what is said after the line of how the town is shown ("НЕТ СВЯЗИ", "ДЕМО"), when
 *        there is something to say: it comes before the name of the town, which is only an ornament
 * @param {number} beside how many pixels are free beside the buttons, in their row
 * @param {number} whole how many pixels a row of its own has
 * @returns {{own: boolean, title: string|null, parts: LinePart[]}}
 *          `own`: the line stands in a row of its own under the buttons (there was no room beside them);
 *          `title`: the name of the town to put before the line, where there is room for that too
 */
export function clockLine({ clock, place, tempC, note = '' }, beside, whole) {
  /** @type {LinePart[]} */
  const parts = [{ kind: 'clock', text: clockText(clock) }];
  if (place) parts.push({ kind: 'place', text: `(${place})` });
  if (tempC !== null) parts.push({ kind: 'temp', text: degrees(tempC) });
  if (lineWidth(parts) <= beside) {
    const said = lineWidth(parts) + (note ? PART_GAP + textWidth(note) : 0);
    const title = textWidth(TITLE) + PART_GAP + 2 + said <= beside ? TITLE : null;
    return { own: false, title, parts };
  }
  // A row of its own. Where even that is too narrow, the name of the city gives way: it is cut, then left out.
  if (lineWidth(parts) > whole && place) {
    const others = parts.filter(part => part.kind !== 'place');
    const left = whole - lineWidth(others) - PART_GAP;
    const index = parts.findIndex(part => part.kind === 'place');
    if (left >= SHORTEST_PLACE) parts[index] = { kind: 'place', text: `(${fitText(place, left - textWidth('()') - 1)})` };
    else parts.splice(index, 1);
  }
  return { own: true, title: null, parts };
}
