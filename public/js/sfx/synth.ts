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

/** MIDI note number -> frequency in hertz (69 is the A of 440 Hz). @param note */
const hertz = (note: number) => 440 * 2 ** ((note - 69) / 12);

/**
 * One sound of a chip: when it starts and how long it lasts (seconds, on the clock of the audio),
 * its note (a MIDI number), how loud it is at its loudest (0..1), and by how many semitones it glides.
 */
type Voice = {at: number, dur: number, note: number, vol?: number, slide?: number};

const QUIET = 0.0001;
/** The loudness of everything together. */
const VOLUME = 0.5;
/** The longest any cue sounds, with a margin: after this long in silence nothing is left to play out. */
const TAIL_MS = 2500;

/**
 * The audio of the page, as it is made on demand (`wake`), all of it at once: the context, the one
 * volume everything goes through, and one second of noise.
 */
type Audio = {ctx: AudioContext, master: GainNode, noise: AudioBuffer};

export class Synth {
  declare made: Audio|null;
  declare dozing: ReturnType<typeof setTimeout>|null;
  declare pulses: Map<number, PeriodicWave>;

  constructor() {
    /** the audio, once the person has asked for sound: null until then */
    this.made = null;
    /** the timer that puts the audio to sleep once the last sounds have played out */
    this.dozing = null;
    /** duty cycle -> the wave of a pulse with it */
    this.pulses = new Map();
  }

  /** Creates the audio context if there is none and lets it run. Call from a click or a key press. */
  wake() {
    if (!this.made) {
      const Context = window.AudioContext || window.webkitAudioContext;
      if (!Context) return false; // a browser without Web Audio stays silent
      const ctx = new Context();
      // everything goes through one volume and a compressor, so that many sounds at once do not crackle
      const squash = ctx.createDynamicsCompressor();
      squash.connect(ctx.destination);
      const master = ctx.createGain();
      master.connect(squash);
      // one second of noise, replayed at different speeds for different colours of hiss
      const noise = ctx.createBuffer(1, ctx.sampleRate, ctx.sampleRate);
      const samples = noise.getChannelData(0);
      for (let i = 0; i < samples.length; i++) samples[i] = Math.random() * 2 - 1;
      this.made = { ctx, master, noise };
    }
    const { ctx, master } = this.made;
    if (this.dozing) clearTimeout(this.dozing);
    master.gain.value = VOLUME;
    // The browser lets the audio run a moment later, and only when asked from inside a press: so it
    // is asked on every one, and a refusal (asked too early) is nothing to report.
    if (ctx.state === 'suspended') ctx.resume().catch(() => {});
    return true;
  }

  /** Calls `then` at once when the audio runs, otherwise when its state next changes (whether it runs then is for the caller to see). */
  atNextState(then: () => void) {
    if (!this.made) return;
    if (this.awake) then();
    else this.made.ctx.addEventListener('statechange', () => then(), { once: true });
  }

  /**
   * Silence at once. What is already sounding is not frozen to go on whenever the sound is
   * switched on again: it plays out unheard, and only then the audio is put to sleep.
   */
  sleep() {
    if (!this.made) return;
    const { ctx, master } = this.made;
    master.gain.value = 0;
    if (this.dozing) clearTimeout(this.dozing);
    this.dozing = setTimeout(() => {
      if (ctx.state === 'running') ctx.suspend();
    }, TAIL_MS);
  }

  get awake() {
    return this.made !== null && this.made.ctx.state === 'running';
  }

  /**
   * The audio, for whoever makes a sound: they have seen that it runs (`awake`), so it was made.
   * Asked for before that, it is a mistake of whoever asks, and is said as one.
   */
  get audio(): Audio {
    if (!this.made) throw new Error('a sound was asked for before the audio was made (see `wake`)');
    return this.made;
  }

  get now() {
    return this.audio.ctx.currentTime;
  }

  /**
   * Where one sound goes: its own loudness and place between the ears.
   * @param level 0..1
   * @param pan -1 (left) .. 1 (right)
   * @returns the node to connect voices to
   */
  place(level: number, pan: number): AudioNode {
    const { ctx, master } = this.audio;
    const gain = ctx.createGain();
    gain.gain.value = level;
    if (ctx.createStereoPanner) {
      const panner = ctx.createStereoPanner();
      panner.pan.value = pan;
      gain.connect(panner).connect(master);
    } else {
      gain.connect(master);
    }
    return gain;
  }

  /** The wave of a pulse that is high for `duty` of its period (0.5 is a square). @param duty */
  pulseWave(duty: number): PeriodicWave {
    let wave = this.pulses.get(duty);
    if (!wave) {
      const size = 32;
      const real = new Float32Array(size);
      const imag = new Float32Array(size);
      for (let n = 1; n < size; n++) real[n] = (2 / (n * Math.PI)) * Math.sin(n * Math.PI * duty);
      wave = this.audio.ctx.createPeriodicWave(real, imag);
      this.pulses.set(duty, wave);
    }
    return wave;
  }

  /** An oscillator that plays `note` from `at` for `dur` seconds, gliding by `slide` semitones. */
  oscillator(at: number, dur: number, note: number, slide: number = 0) {
    const osc = this.audio.ctx.createOscillator();
    osc.frequency.setValueAtTime(hertz(note), at);
    if (slide) osc.frequency.exponentialRampToValueAtTime(hertz(note + slide), at + dur);
    osc.start(at);
    osc.stop(at + dur + 0.02);
    return osc;
  }

  /**
   * A loudness that starts at `vol` and falls away to nothing by the end.
   * @param out the node it goes to
   */
  fading(at: number, dur: number, vol: number, out: AudioNode) {
    const gain = this.audio.ctx.createGain();
    gain.gain.setValueAtTime(vol, at);
    gain.gain.linearRampToValueAtTime(0, at + dur);
    gain.connect(out);
    return gain;
  }

  // ---- the 8-bit console ------------------------------------------------------------------------

  /**
   * @param out the node the sound goes to (see `place`)
   * @param voice `duty`: for how much of its period the pulse is high (0.5 is a square)
   */
  pulse(out: AudioNode, { at, dur, note, vol = 0.3, duty = 0.5, slide = 0 }: Voice & {duty?: number}) {
    const osc = this.oscillator(at, dur, note, slide);
    osc.setPeriodicWave(this.pulseWave(duty));
    osc.connect(this.fading(at, dur, vol, out));
  }

  /** @param out @param voice */
  triangle(out: AudioNode, { at, dur, note, vol = 0.4, slide = 0 }: Voice) {
    const osc = this.oscillator(at, dur, note, slide);
    osc.type = 'triangle';
    osc.connect(this.fading(at, dur, vol, out));
  }

  /**
   * @param voice noise has no note; `speed`: how fast the noise
   *        is replayed: below 1 it rumbles, above it hisses
   */
  hiss(out: AudioNode, { at, dur, vol = 0.3, speed = 1 }: Omit<Voice, 'note'|'slide'> & {speed?: number}) {
    const { ctx, noise } = this.audio;
    const source = ctx.createBufferSource();
    source.buffer = noise;
    source.loop = true;
    source.playbackRate.value = speed;
    source.connect(this.fading(at, dur, vol, out));
    source.start(at, Math.random());
    source.stop(at + dur + 0.02);
  }

  // ---- the 16-bit console ------------------------------------------------------------------------

  /**
   * One FM voice: a sine carrier whose pitch is shaken by a modulator.
   * @param voice
   *        `ratio`: modulator frequency / carrier frequency: whole numbers ring, others clang;
   *        `index`: how hard the modulator shakes: more is brighter and harsher
   */
  fm(out: AudioNode, { at, dur, note, vol = 0.3, ratio = 1, index = 2, slide = 0 }: Voice & {ratio?: number, index?: number}) {
    const carrier = this.oscillator(at, dur, note, slide);
    const modulator = this.oscillator(at, dur, note + 12 * Math.log2(ratio), slide);
    const { ctx } = this.audio;
    const depth = ctx.createGain();
    // the shaking dies away faster than the note: a bright strike, a mellow tail
    depth.gain.setValueAtTime(index * hertz(note), at);
    depth.gain.exponentialRampToValueAtTime(Math.max(1, index * hertz(note) * 0.1), at + dur);
    modulator.connect(depth).connect(carrier.frequency);
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(QUIET, at);
    gain.gain.exponentialRampToValueAtTime(vol, at + 0.006);
    gain.gain.exponentialRampToValueAtTime(QUIET, at + dur);
    carrier.connect(gain).connect(out);
  }
}
