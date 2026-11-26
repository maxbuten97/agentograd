/**
 * The sound chips of the two machines, made with Web Audio. No recordings: every sound is
 * a few oscillators, the way the machines themselves made them.
 *
 *   pulse   an 8-bit console: two pulse waves (thin or square), a triangle for the bass, noise
 *   fm      a 16-bit console: frequency modulation — one sine wave shaking the pitch of another
 *
 * A browser lets a page make sound only after the person has pressed something, so the audio
 * context is created on demand (`wake`), from a click or a key.
 */

/** MIDI note number -> frequency in hertz (69 is the A of 440 Hz). @param {number} note */
const hertz = note => 440 * 2 ** ((note - 69) / 12);

/**
 * One sound of a chip: when it starts and how long it lasts (seconds, on the clock of the audio),
 * its note (a MIDI number), how loud it is at its loudest (0..1), and by how many semitones it glides.
 * @typedef {{at: number, dur: number, note: number, vol?: number, slide?: number}} Voice
 */

const QUIET = 0.0001;
/** The loudness of everything together. */
const VOLUME = 0.5;
/** The longest any cue sounds, with a margin: after this long in silence nothing is left to play out. */
const TAIL_MS = 2500;

export class Synth {
  constructor() {
    /** @type {AudioContext|null} */
    this.ctx = null;
    /** the one volume everything goes through @type {GainNode|null} */
    this.master = null;
    /** one second of noise @type {AudioBuffer|null} */
    this.noise = null;
    /** the timer that puts the audio to sleep once the last sounds have played out @type {ReturnType<typeof setTimeout>|null} */
    this.dozing = null;
    /** duty cycle -> the wave of a pulse with it @type {Map<number, PeriodicWave>} */
    this.pulses = new Map();
  }

  /** Creates the audio context if there is none and lets it run. Call from a click or a key press. */
  wake() {
    if (!this.ctx) {
      const Context = window.AudioContext || window.webkitAudioContext;
      if (!Context) return false; // a browser without Web Audio stays silent
      this.ctx = new Context();
      // everything goes through one volume and a compressor, so that many sounds at once do not crackle
      const squash = this.ctx.createDynamicsCompressor();
      squash.connect(this.ctx.destination);
      this.master = this.ctx.createGain();
      this.master.connect(squash);
      // one second of noise, replayed at different speeds for different colours of hiss
      this.noise = this.ctx.createBuffer(1, this.ctx.sampleRate, this.ctx.sampleRate);
      const samples = this.noise.getChannelData(0);
      for (let i = 0; i < samples.length; i++) samples[i] = Math.random() * 2 - 1;
    }
    clearTimeout(this.dozing);
    this.master.gain.value = VOLUME;
    // The browser lets the audio run a moment later, and only when asked from inside a press: so it
    // is asked on every one, and a refusal (asked too early) is nothing to report.
    if (this.ctx.state === 'suspended') this.ctx.resume().catch(() => {});
    return true;
  }

  /**
   * Calls `then` at once when the audio runs, otherwise when its state next changes (whether it runs then is for the caller to see).
   * @param {() => void} then
   */
  atNextState(then) {
    if (!this.ctx) return;
    if (this.awake) then();
    else this.ctx.addEventListener('statechange', () => then(), { once: true });
  }

  /**
   * Silence at once. What is already sounding is not frozen to go on whenever the sound is
   * switched on again: it plays out unheard, and only then the audio is put to sleep.
   */
  sleep() {
    if (!this.ctx) return;
    this.master.gain.value = 0;
    clearTimeout(this.dozing);
    this.dozing = setTimeout(() => {
      if (this.ctx.state === 'running') this.ctx.suspend();
    }, TAIL_MS);
  }

  get awake() {
    return this.ctx !== null && this.ctx.state === 'running';
  }

  get now() {
    return this.ctx.currentTime;
  }

  /**
   * Where one sound goes: its own loudness and place between the ears.
   * @param {number} level 0..1
   * @param {number} pan -1 (left) .. 1 (right)
   * @returns {AudioNode} the node to connect voices to
   */
  place(level, pan) {
    const gain = this.ctx.createGain();
    gain.gain.value = level;
    if (this.ctx.createStereoPanner) {
      const panner = this.ctx.createStereoPanner();
      panner.pan.value = pan;
      gain.connect(panner).connect(this.master);
    } else {
      gain.connect(this.master);
    }
    return gain;
  }

  /** The wave of a pulse that is high for `duty` of its period (0.5 is a square). @param {number} duty */
  pulseWave(duty) {
    if (!this.pulses.has(duty)) {
      const size = 32;
      const real = new Float32Array(size);
      const imag = new Float32Array(size);
      for (let n = 1; n < size; n++) real[n] = (2 / (n * Math.PI)) * Math.sin(n * Math.PI * duty);
      this.pulses.set(duty, this.ctx.createPeriodicWave(real, imag));
    }
    return this.pulses.get(duty);
  }

  /**
   * An oscillator that plays `note` from `at` for `dur` seconds, gliding by `slide` semitones.
   * @param {number} at
   * @param {number} dur
   * @param {number} note
   * @param {number} [slide]
   */
  oscillator(at, dur, note, slide = 0) {
    const osc = this.ctx.createOscillator();
    osc.frequency.setValueAtTime(hertz(note), at);
    if (slide) osc.frequency.exponentialRampToValueAtTime(hertz(note + slide), at + dur);
    osc.start(at);
    osc.stop(at + dur + 0.02);
    return osc;
  }

  /**
   * A loudness that starts at `vol` and falls away to nothing by the end.
   * @param {number} at
   * @param {number} dur
   * @param {number} vol
   * @param {AudioNode} out the node it goes to
   */
  fading(at, dur, vol, out) {
    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(vol, at);
    gain.gain.linearRampToValueAtTime(0, at + dur);
    gain.connect(out);
    return gain;
  }

  // ---- the 8-bit console ------------------------------------------------------------------------

  /**
   * @param {AudioNode} out the node the sound goes to (see `place`)
   * @param {Voice & {duty?: number}} voice `duty`: for how much of its period the pulse is high (0.5 is a square)
   */
  pulse(out, { at, dur, note, vol = 0.3, duty = 0.5, slide = 0 }) {
    const osc = this.oscillator(at, dur, note, slide);
    osc.setPeriodicWave(this.pulseWave(duty));
    osc.connect(this.fading(at, dur, vol, out));
  }

  /** @param {AudioNode} out @param {Voice} voice */
  triangle(out, { at, dur, note, vol = 0.4, slide = 0 }) {
    const osc = this.oscillator(at, dur, note, slide);
    osc.type = 'triangle';
    osc.connect(this.fading(at, dur, vol, out));
  }

  /**
   * @param {AudioNode} out
   * @param {Omit<Voice, 'note'|'slide'> & {speed?: number}} voice noise has no note; `speed`: how fast the noise
   *        is replayed: below 1 it rumbles, above it hisses
   */
  hiss(out, { at, dur, vol = 0.3, speed = 1 }) {
    const source = this.ctx.createBufferSource();
    source.buffer = this.noise;
    source.loop = true;
    source.playbackRate.value = speed;
    source.connect(this.fading(at, dur, vol, out));
    source.start(at, Math.random());
    source.stop(at + dur + 0.02);
  }

  // ---- the 16-bit console ------------------------------------------------------------------------

  /**
   * One FM voice: a sine carrier whose pitch is shaken by a modulator.
   * @param {AudioNode} out
   * @param {Voice & {ratio?: number, index?: number}} voice
   *        `ratio`: modulator frequency / carrier frequency: whole numbers ring, others clang;
   *        `index`: how hard the modulator shakes: more is brighter and harsher
   */
  fm(out, { at, dur, note, vol = 0.3, ratio = 1, index = 2, slide = 0 }) {
    const carrier = this.oscillator(at, dur, note, slide);
    const modulator = this.oscillator(at, dur, note + 12 * Math.log2(ratio), slide);
    const depth = this.ctx.createGain();
    // the shaking dies away faster than the note: a bright strike, a mellow tail
    depth.gain.setValueAtTime(index * hertz(note), at);
    depth.gain.exponentialRampToValueAtTime(Math.max(1, index * hertz(note) * 0.1), at + dur);
    modulator.connect(depth).connect(carrier.frequency);
    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(QUIET, at);
    gain.gain.exponentialRampToValueAtTime(vol, at + 0.006);
    gain.gain.exponentialRampToValueAtTime(QUIET, at + dur);
    carrier.connect(gain).connect(out);
  }
}
