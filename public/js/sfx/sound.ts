/**
 * The sound of the town: plays cues (see cues.ts) on the chip of the machine in use, each from
 * where it happens — what is off to the side is heard from that side, what is far away is quieter.
 */

import { Synth } from './synth.ts';
import { CHIPS } from './cues.ts';
import type { Cue } from './cues.ts';

/** At most this many cues may start within WINDOW seconds: a town of busy agents must not become a wall of noise. */
const BURST = 6;
const WINDOW = 0.25;
/** How far beyond the edge of the view (in view widths) a sound is still heard, and how quiet the farthest one is. */
const EARSHOT = 1.5;
const FAINTEST = 0.15;
/** A cue asked for while the audio was still starting is played once it runs, unless it is older than this (ms). */
const LATE_MS = 1500;

export class Sound {
  declare synth: Synth;
  declare on: boolean;
  declare chip: Record<string, Cue>;
  declare view: { left: number; width: number; };
  declare started: number[];
  declare waiting: {name: string, worldX: number|null, askedAt: number}|null;

  constructor() {
    this.synth = new Synth();
    this.on = false;
    this.chip = CHIPS.fm;
    /** the part of the world on the screen: sounds are placed against it */
    this.view = { left: 0, width: 1 };
    /** start times of the latest cues, for the burst limit */
    this.started = [];
    /** the latest cue asked for while the audio was starting: { name, worldX, askedAt } */
    this.waiting = null;
  }

  /** @param chip the sound chip of the machine (machines.ts `sound`) */
  setChip(chip: keyof typeof CHIPS) {
    this.chip = CHIPS[chip];
  }

  /**
   * Switches the sound on or off. Switching on works only from a click or a key press.
   * @returns whether the sound is on now
   */
  turn(on: boolean): boolean {
    this.on = on && this.synth.wake();
    if (!this.on) {
      this.waiting = null;
      this.synth.sleep();
    }
    return this.on;
  }

  /** Called on every click and key press: a context the browser has put to sleep is woken up again. */
  nudge() {
    if (this.on) this.synth.wake();
  }

  /** @param left world x of the left edge of the view @param width of the view */
  listenFrom(left: number, width: number) {
    this.view = { left, width };
  }

  /**
   * @param name a cue of cues.ts
   * @param worldX where it happens; null for sounds of the interface itself and for
   *        what is heard all over the town
   */
  play(name: string, worldX: number|null = null) {
    const cue = this.chip[name];
    if (!this.on || !cue) return;
    if (!this.synth.awake) {
      // The audio starts a moment after it is asked to (and only once the browser lets it): the
      // latest cue waits for that moment, so that the first sound after a click is not lost.
      const first = this.waiting === null;
      this.waiting = { name, worldX, askedAt: performance.now() };
      if (first) this.synth.atNextState(() => this.playWaiting());
      return;
    }
    const now = this.synth.now;
    this.started = this.started.filter(at => now - at < WINDOW);
    if (this.started.length >= BURST) return;

    let level = 1;
    let pan = 0;
    if (worldX !== null) {
      // -1 at the left edge of the view, 1 at the right one, beyond that off the screen
      const side = ((worldX - this.view.left) / this.view.width) * 2 - 1;
      const away = Math.max(0, Math.abs(side) - 1) / (EARSHOT * 2);
      if (away >= 1) return;
      level = 1 - (1 - FAINTEST) * away;
      pan = Math.max(-1, Math.min(1, side)) * 0.8;
    }
    this.started.push(now);
    cue(this.synth, this.synth.place(level, pan), now + 0.01);
  }

  playWaiting() {
    const waiting = this.waiting;
    this.waiting = null;
    if (waiting && this.synth.awake && performance.now() - waiting.askedAt <= LATE_MS) this.play(waiting.name, waiting.worldX);
  }
}
