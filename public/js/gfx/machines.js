/**
 * The two machines the town can be shown on. A machine is not a colour filter over one picture:
 * it says what the picture may be made of. Everything that differs between the styles is stated
 * here, and the modules that draw (sky, scenery, characters, renderer, interface) follow it.
 *
 *   sega   a 16-bit console: 512 colours and ordered dithering, so there is light — lamps, sunbeams,
 *          night glow, shadows under feet; outlines are dark shades instead of black, surfaces have
 *          volume; the sky is several planes that scroll at their own speeds, and so is the rain.
 *   dendy  an 8-bit console: 55 fixed colours and no patterns, so everything is flat — black
 *          outlines, one tone per material, a sky of plain bands on the same plane as the town,
 *          rain in plain dashes and lightning as a white screen.
 */

/**
 * A machine: what the picture may be made of on it. What each field says is told at `sega`, below.
 * @typedef {object} Machine
 * @property {'sega'|'dendy'} id its name in the preferences
 * @property {string} label
 * @property {'grid512'|'nes'} colors
 * @property {boolean} dithers
 * @property {{softLines: {outer: number, inner: number}|null, bevel: boolean, tones: number}} surfaces
 * @property {{rooms: boolean, shadows: boolean, sunbeams: boolean, halos: boolean, emptyRoomShade: number}} light
 * @property {'deep'|'flat'} sky
 * @property {boolean} frontPlane
 * @property {{planes: number, splashes: boolean, dims: boolean}} weather
 * @property {'sega'|'dendy'} skin
 * @property {'fm'|'pulse'} sound
 */

/** @type {{sega: Machine, dendy: Machine}} */
export const MACHINES = {
  sega: {
    id: 'sega',
    /** on the style button */
    label: 'СЕГА',
    /** colour system: see palette.js quantizerFor */
    colors: 'grid512',
    /** the machine shows in-between colours as patterns, so smooth light may be painted */
    dithers: true,
    surfaces: {
      /** how much of a surface's colour stays in the outline around it; null keeps outlines black */
      softLines: { outer: 0.3, inner: 0.52 },
      bevel: true,
      /** tones per material in the characters' art: base, shade and light, plus details made of them */
      tones: 3,
    },
    light: {
      /** rooms have painted light: shade under the ceiling, pools under the lamps */
      rooms: true,
      /** everybody casts a soft shadow on the floor */
      shadows: true,
      /** daylight falls in through the windows */
      sunbeams: true,
      /** lamps and signs have a halo at night */
      halos: true,
      /**
       * How much darker a room with nobody in it is by day (0..1). Here its lamps are simply off:
       * a veil over the whole room would turn every plain wall into a pattern.
       */
      emptyRoomShade: 0,
    },
    /** 'deep': a gradient and planes with parallax; 'flat': bands on the plane of the town */
    sky: 'deep',
    /** a plane in front of the street that passes faster than the town */
    frontPlane: true,
    weather: {
      /** rain and snow fall in this many planes: with two, the far one falls behind the town */
      planes: 2,
      /** rain drops splash on the street */
      splashes: true,
      /** under a heavy sky the town is darker by day */
      dims: true,
    },
    /** which interface skin goes with it: see ui/skins.js */
    skin: 'sega',
    /** its sound chip: see sfx/cues.js */
    sound: 'fm',
  },
  dendy: {
    id: 'dendy',
    label: 'ДЕНДИ',
    colors: 'nes',
    dithers: false,
    surfaces: { softLines: null, bevel: false, tones: 1 },
    // without painted light, an empty room can only be shown by making all of it darker
    light: { rooms: false, shadows: false, sunbeams: false, halos: false, emptyRoomShade: 0.16 },
    sky: 'flat',
    frontPlane: false,
    // (a little darker is another colour here: bad weather shows in the palette of the sky alone)
    weather: { planes: 1, splashes: false, dims: false },
    skin: 'dendy',
    sound: 'pulse',
  },
};

/** @param {string} id as stored in the preferences @returns {Machine} */
export const machineOf = id => (Object.prototype.hasOwnProperty.call(MACHINES, id) ? MACHINES[id] : MACHINES.sega);
