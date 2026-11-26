/** Status icons and the little bubbles that carry them above the agents' heads. */

import { c3 } from './palette.js';
import { rect, blit } from './pixels.js';
import { drawText } from './font.js';
import { ICONS } from './props.js';

/**
 * Draws a 7x7 status icon on a light background.
 * Two icons are animated instead of drawn from art: 'think' (three dots) and 'zzz'.
 */
export function drawIcon(ctx, icon, x, y, t) {
  if (icon === 'think') {
    const lit = Math.floor(t * 3) % 3;
    for (let k = 0; k < 3; k++) rect(ctx, x + k * 3 - (k === 2 ? 1 : 0), y + 3, 2, 2, k === lit ? c3('223') : c3('556'));
  } else if (icon === 'zzz') {
    drawText(ctx, 'Z', x + 1, y, c3('247'));
  } else {
    blit(ctx, ICONS[icon], x, y);
  }
}

/**
 * A speech bubble whose tail points at (cx, bottom).
 * @param {object} skin how the machine draws an icon tile: see ui/skins.js
 * @param {boolean} urgent the agent needs the user: the bubble flashes
 */
export function drawBubble(ctx, skin, cx, bottom, icon, t, urgent) {
  if (icon === 'zzz') {
    // sleepers get drifting letters instead of a bubble
    for (let k = 0; k < 2; k++) {
      const rise = (t * 0.45 + k * 0.5) % 1;
      drawText(ctx, 'Z', cx + 1 + Math.round(rise * 6), bottom - 7 - Math.round(rise * 9), k ? c3('667') : c3('456'), { outline: c3('013') });
    }
    return;
  }
  const fill = urgent && Math.floor(t * 3) % 2 ? c3('774') : c3('777');
  const x = cx - 5;
  const y = bottom - 13;
  skin.tile(ctx, x, y, 11, 11, fill);
  rect(ctx, cx - 1, y + 10, 3, 1, fill);
  rect(ctx, cx - 1, y + 11, 3, 1, c3('001'));
  rect(ctx, cx, y + 11, 1, 1, fill);
  rect(ctx, cx, y + 12, 1, 1, c3('001'));
  drawIcon(ctx, icon, x + 2, y + 2, t);
}
