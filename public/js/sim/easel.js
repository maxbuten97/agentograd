/**
 * The easel at home: the residents paint something new every day. Whoever stands at it works on the
 * picture; a finished one stands for a while, then a new one is begun.
 * Pure: gfx/paintings.js says what a picture is, world/liveprops.js draws it.
 */

import { hashString } from '../gfx/pixels.js';
import { composePainting } from '../gfx/paintings.js';

export class Easel {
  constructor() {
    /** the residents paint something new every day */
    this.day = Math.floor(Date.now() / 86400e3);
    this.canvases = 0;
    /**
     * What stands on the easel: which picture it is, whose, and how far it has got —
     * { seed, title, owner, progress (0..1), admiredMs }. A finished picture until somebody starts a new one.
     */
    this.canvas = this.newCanvas(null, 1);
  }

  newCanvas(painterId, progress) {
    const seed = hashString(`${painterId}:${this.day}:${this.canvases++}`);
    return { seed, title: composePainting(seed).title, owner: painterId, progress, admiredMs: 0 };
  }

  /**
   * The resident at the easel works on the picture for `dt` seconds.
   * @param {string} painterId
   * @param {{paintMs: number, admireMs: number}} tiers how long a picture takes, and how long it stands finished
   */
  paint(painterId, dt, { paintMs, admireMs }) {
    const canvas = this.canvas;
    const admired = canvas.progress >= 1 && canvas.admiredMs >= admireMs;
    if (canvas.owner !== painterId || admired) this.canvas = this.newCanvas(painterId, 0);
    else if (canvas.progress < 1) canvas.progress = Math.min(1, canvas.progress + (dt * 1000) / paintMs);
    else canvas.admiredMs += dt * 1000;
  }
}
