/**
 * What the town sounds like on each sound chip (see synth.js): one function per cue.
 *
 * Cues:  click   a button of the interface          keys    an agent starts typing
 *        save    a file has been written             ok      a command went through
 *        error   a call failed                       ask     an agent needs the person
 *        fanfare a turn is finished                  crash   a turn broke
 *        report  a helper hands in its work          boot    the machine is switched on
 *        thunder a stroke of lightning, heard a moment after it is seen
 *
 * A cue function gets the synth, the node its sound goes to, and the time it starts at.
 * Notes are MIDI numbers: 60 is the middle C.
 */

/** @import { Synth } from './synth.js' */

/**
 * A cue: makes its sound on a chip. It gets the synth, the node its sound goes to, and the time it starts at.
 * @typedef {(s: Synth, out: AudioNode, at: number) => void} Cue
 */

/**
 * Plays `notes` one after another, `step` seconds apart; `play(note, at, last)` makes each sound.
 * @param {number[]} notes
 * @param {number} at
 * @param {number} step
 * @param {(note: number, at: number, last: boolean) => void} play
 */
function run(notes, at, step, play) {
  notes.forEach((note, i) => play(note, at + i * step, i === notes.length - 1));
}

/**
 * 8-bit console: thin pulse melodies, a triangle underneath, noise for knocks.
 * @type {Record<string, Cue>}
 */
const pulse = {
  click: (s, out, at) => s.pulse(out, { at, dur: 0.03, note: 84, vol: 0.2 }),
  keys: (s, out, at) => run([0, 1, 2], at, 0.045, (_, t) => s.hiss(out, { at: t, dur: 0.02, vol: 0.2, speed: 2.2 })),
  save: (s, out, at) => run([76, 83], at, 0.07, (note, t, last) => s.pulse(out, { at: t, dur: last ? 0.12 : 0.07, note, duty: 0.25 })),
  ok: (s, out, at) => run([79, 84], at, 0.05, (note, t) => s.pulse(out, { at: t, dur: 0.07, note, vol: 0.25 })),
  error(s, out, at) {
    s.pulse(out, { at, dur: 0.3, note: 57, slide: -8, vol: 0.32 });
    s.hiss(out, { at, dur: 0.12, vol: 0.2, speed: 0.5 });
  },
  ask: (s, out, at) => run([88, 84, 88, 84], at, 0.14, (note, t, last) => s.pulse(out, { at: t, dur: last ? 0.2 : 0.12, note, duty: 0.125, vol: 0.28 })),
  fanfare(s, out, at) {
    run([72, 76, 79, 84, 79, 84, 88], at, 0.09, (note, t, last) => s.pulse(out, { at: t, dur: last ? 0.34 : 0.09, note, duty: 0.25 }));
    run([48, 55, 60], at, 0.3, (note, t) => s.triangle(out, { at: t, dur: 0.3, note }));
  },
  crash(s, out, at) {
    s.hiss(out, { at, dur: 0.5, vol: 0.4, speed: 0.35 });
    s.triangle(out, { at, dur: 0.4, note: 45, slide: -12 });
  },
  report: (s, out, at) => run([79, 83, 86], at, 0.06, (note, t) => s.pulse(out, { at: t, dur: 0.08, note, vol: 0.25 })),
  boot: (s, out, at) => run([60, 72, 84], at, 0.08, (note, t) => s.pulse(out, { at: t, dur: 0.1, note, duty: 0.25 })),
  // the noise channel alone: a crack, then a long low rumble
  thunder(s, out, at) {
    s.hiss(out, { at, dur: 0.12, vol: 0.45, speed: 0.6 });
    s.hiss(out, { at: at + 0.1, dur: 1.3, vol: 0.4, speed: 0.16 });
  },
};

/**
 * 16-bit console: FM bells, an electric piano, brass that growls.
 * @type {Record<string, Cue>}
 */
const fm = {
  click: (s, out, at) => s.fm(out, { at, dur: 0.04, note: 96, ratio: 2, index: 1, vol: 0.2 }),
  keys: (s, out, at) => run([96, 91, 96], at, 0.045, (note, t) => s.fm(out, { at: t, dur: 0.03, note, ratio: 3.01, index: 4, vol: 0.18 })),
  save: (s, out, at) => run([76, 83], at, 0.09, (note, t, last) => s.fm(out, { at: t, dur: last ? 0.4 : 0.15, note, ratio: 2, index: 2.5 })),
  ok: (s, out, at) => run([84, 91], at, 0.06, (note, t) => s.fm(out, { at: t, dur: 0.16, note, ratio: 1, index: 1.2, vol: 0.25 })),
  error(s, out, at) {
    s.fm(out, { at, dur: 0.34, note: 45, ratio: 1, index: 9, slide: -5, vol: 0.34 });
    s.fm(out, { at, dur: 0.34, note: 39, ratio: 1, index: 6, slide: -5, vol: 0.24 });
  },
  ask: (s, out, at) => run([88, 84, 88, 84], at, 0.15, (note, t) => s.fm(out, { at: t, dur: 0.3, note, ratio: 14, index: 0.6, vol: 0.28 })),
  fanfare(s, out, at) {
    run([60, 64, 67, 72], at, 0.09, (note, t) => s.fm(out, { at: t, dur: 0.2, note, ratio: 1, index: 5 }));
    for (const note of [72, 76, 79]) s.fm(out, { at: at + 0.36, dur: 0.7, note, ratio: 1, index: 4, vol: 0.22 });
    s.fm(out, { at, dur: 1.0, note: 36, ratio: 0.5, index: 3, vol: 0.34 });
  },
  crash(s, out, at) {
    s.hiss(out, { at, dur: 0.4, vol: 0.3, speed: 0.5 });
    s.fm(out, { at, dur: 0.5, note: 33, ratio: 1.41, index: 12, slide: -12, vol: 0.4 });
  },
  report: (s, out, at) => run([79, 83, 86, 91], at, 0.05, (note, t, last) => s.fm(out, { at: t, dur: last ? 0.4 : 0.15, note, ratio: 2, index: 2, vol: 0.24 })),
  boot(s, out, at) {
    s.fm(out, { at, dur: 0.9, note: 48, ratio: 1, index: 6, vol: 0.3 });
    run([72, 79, 84], at + 0.1, 0.1, (note, t) => s.fm(out, { at: t, dur: 0.5, note, ratio: 2, index: 2.5, vol: 0.24 }));
  },
  // a crack of noise over a deep FM growl that sinks away
  thunder(s, out, at) {
    s.hiss(out, { at, dur: 0.15, vol: 0.4, speed: 0.7 });
    s.hiss(out, { at: at + 0.1, dur: 1.6, vol: 0.3, speed: 0.14 });
    s.fm(out, { at: at + 0.05, dur: 1.5, note: 26, ratio: 0.5, index: 7, slide: -7, vol: 0.36 });
  },
};

export const CHIPS = { pulse, fm };
