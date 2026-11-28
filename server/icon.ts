/**
 * The emblem of Агентоград, and the files it is handed out in: a PNG of the size asked for (the page's
 * icon, the icon of its window) and an ICO that holds several sizes (the shortcut on the desktop).
 *
 * It is drawn here, pixel by pixel, sixteen by sixteen: an agent of the town under its night sky.
 * Every size is that drawing with each pixel made a square, so only whole multiples of sixteen exist.
 * The files are written here as well, byte by byte: the project brings no library to do it.
 */

import zlib from 'zlib';

/** The side of the drawing, in its own pixels. */
const GRID = 16;

/** The sizes a shortcut of Windows is shown in. */
const ICO_SIZES = [16, 32, 48, 64, 128, 256];

/** The colours of the drawing: three steps of eight for red, green and blue, as on the town's first machine. */
const COLORS: Record<string, string|null> = {
  '.': null, // nothing: what is behind the emblem shows through
  K: '#000024', // the rim, and everything that is black at night
  a: '#002492', // the sky, from its top…
  b: '#00246d',
  c: '#002449', // …down to the roofs
  y: '#ffdb6d', // a star
  H: '#240000', // hair
  h: '#492400',
  s: '#ffb66d', // a face
  t: '#db9249', // in the shade
  g: '#000000', // dark glasses
  G: '#92b6db', // and the night sky in them
  m: '#6d2400', // a mouth that says nothing
  u: '#242424', // a jacket
  U: '#494949', // its lapels
  W: '#ffffff', // a shirt
  r: '#db0024', // a tie
};

const DRAWING = [
  '..KKKKKKKKKKKK..',
  '.KaaaaaaaaaaaaK.',
  'KayaaHHHHHHaaaaK',
  'KaaaHhhhhhhHayaK',
  'KbbHhhhhhhhhHbbK',
  'KbbHssssssssHbbK',
  'KbbgGggggGgggbbK',
  'KbbsgGgssgGgsbbK',
  'KbbssssssssssbyK',
  'KccstsmmmmstsccK',
  'KccctsssssstcccK',
  'KccuuttssttuuccK',
  'KcuuUUWrrWUUuucK',
  'KuuuuUWrrWUuuuuK',
  '.KuuuuUrrUuuuuK.',
  '..KKKKKKKKKKKK..',
];

/** The drawing as numbers: for every pixel its red, green, blue and how solid it is; row after row. */
const PIXELS = (() => {
  if (DRAWING.length !== GRID || DRAWING.some(row => row.length !== GRID)) throw new Error('the emblem is sixteen by sixteen');
  const pixels = Buffer.alloc(GRID * GRID * 4);
  DRAWING.forEach((row, y) => [...row].forEach((letter, x) => {
    if (!(letter in COLORS)) throw new Error(`the emblem has no colour "${letter}"`);
    const color = COLORS[letter];
    if (color) pixels.writeUInt32BE(((parseInt(color.slice(1), 16) << 8) | 0xff) >>> 0, (y * GRID + x) * 4);
  }));
  return pixels;
})();

/** A size the emblem can be drawn in: sixteen pixels, each a square of whole pixels. */
const drawable = (size: number) => Number.isInteger(size) && size >= GRID && size <= 1024 && size % GRID === 0;

/**
 * The emblem in a size.
 * @param size its side in pixels: a multiple of sixteen
 * @returns red, green, blue and alpha of every pixel, row after row from the top
 */
function rgba(size: number): Buffer {
  if (!drawable(size)) throw new RangeError(`the emblem is drawn in multiples of ${GRID} pixels, up to 1024: not in ${size}`);
  const times = size / GRID;
  const out = Buffer.alloc(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      PIXELS.copy(out, (y * size + x) * 4, (Math.floor(y / times) * GRID + Math.floor(x / times)) * 4, (Math.floor(y / times) * GRID + Math.floor(x / times)) * 4 + 4);
    }
  }
  return out;
}

// ---- PNG

/** The check sum a PNG file wants after every part of it (CRC-32). */
const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

function crc32(bytes: Buffer): number {
  let c = 0xffffffff;
  for (const byte of bytes) c = CRC_TABLE[(c ^ byte) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** One part of a PNG file: its length, its name, what it holds, and the check sum of the last two. */
function chunk(name: string, data: Buffer): Buffer {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(data.length, 0);
  head.write(name, 4, 'latin1');
  const sum = Buffer.alloc(4);
  sum.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), data])), 0);
  return Buffer.concat([head, data, sum]);
}

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/**
 * The emblem as a PNG file.
 * @param size its side in pixels: a multiple of sixteen
 */
function png(size: number): Buffer {
  const pixels = rgba(size);
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size, 0);
  header.writeUInt32BE(size, 4);
  header.set([8, 6, 0, 0, 0], 8); // eight bits a channel; red, green, blue and alpha; nothing else special
  // every row begins with the way it was prepared for packing: here, not at all (0)
  const rows = Buffer.alloc(size * (size * 4 + 1));
  for (let y = 0; y < size; y++) pixels.copy(rows, y * (size * 4 + 1) + 1, y * size * 4, (y + 1) * size * 4);
  return Buffer.concat([PNG_SIGNATURE, chunk('IHDR', header), chunk('IDAT', zlib.deflateSync(rows, { level: 9 })), chunk('IEND', Buffer.alloc(0))]);
}

// ---- ICO

/**
 * The emblem as a picture inside an ICO file, the old way: a bitmap from the bottom row up, blue
 * first, followed by a map of the pixels that are not there (one bit each, rows padded to 32 bits).
 */
function bitmap(size: number): Buffer {
  const pixels = rgba(size);
  const header = Buffer.alloc(40);
  header.writeUInt32LE(40, 0);
  header.writeInt32LE(size, 4);
  header.writeInt32LE(size * 2, 8); // (the picture and its map, one above the other)
  header.writeUInt16LE(1, 12);
  header.writeUInt16LE(32, 14);
  const colors = Buffer.alloc(size * size * 4);
  const maskRow = Math.ceil(size / 32) * 4;
  const mask = Buffer.alloc(maskRow * size);
  for (let y = 0; y < size; y++) {
    const up = size - 1 - y;
    for (let x = 0; x < size; x++) {
      const [red, green, blue, alpha] = pixels.subarray((y * size + x) * 4, (y * size + x) * 4 + 4);
      colors.set([blue, green, red, alpha], (up * size + x) * 4);
      if (alpha === 0) mask[up * maskRow + (x >> 3)] |= 0x80 >> (x & 7);
    }
  }
  return Buffer.concat([header, colors, mask]);
}

/**
 * The emblem as an ICO file: the picture in every size a shortcut may be shown in.
 * @param sizes sides in pixels, each a multiple of sixteen and no more than 256
 */
function ico(sizes: number[] = ICO_SIZES): Buffer {
  if (!sizes.length || sizes.some(size => !drawable(size) || size > 256)) throw new RangeError(`an ICO file holds the emblem in multiples of ${GRID} pixels, up to 256`);
  // (bitmaps, all of them: every program that reads an ICO file reads those, which is not so for a PNG inside one)
  const pictures = sizes.map(bitmap);
  const directory = Buffer.alloc(6 + 16 * sizes.length);
  directory.writeUInt16LE(1, 2); // icons (not cursors)
  directory.writeUInt16LE(sizes.length, 4);
  let offset = directory.length;
  sizes.forEach((size, i) => {
    const entry = 6 + 16 * i;
    directory[entry] = size % 256; // (256 is written as 0)
    directory[entry + 1] = size % 256;
    directory.writeUInt16LE(1, entry + 4);
    directory.writeUInt16LE(32, entry + 6);
    directory.writeUInt32LE(pictures[i].length, entry + 8);
    directory.writeUInt32LE(offset, entry + 12);
    offset += pictures[i].length;
  });
  return Buffer.concat([directory, ...pictures]);
}

// ---- as files of the town's server

/** The sizes the page asks for: the icon of its tab, and of its window when it has one of its own. */
const PNG_SIZES = [16, 32, 48, 64, 128, 192, 256, 512];

/** (the emblem is the same every time: each file is made once) */
const made = new Map<string, {body: Buffer, type: string}>();

/**
 * The file of the emblem that stands at a path of the server: /icon-<size>.png, /favicon.ico.
 * @returns null: no file of the emblem has that name
 */
function fileAt(pathname: string): {body: Buffer, type: string}|null {
  if (made.has(pathname)) return made.get(pathname)!;
  const size = /^\/icon-([1-9]\d{1,2})\.png$/.exec(pathname);
  let file = null;
  if (size && PNG_SIZES.includes(Number(size[1]))) file = { body: png(Number(size[1])), type: 'image/png' };
  else if (pathname === '/favicon.ico') file = { body: ico(), type: 'image/x-icon' };
  if (file) made.set(pathname, file);
  return file;
}

export { GRID, ICO_SIZES, PNG_SIZES, drawable, rgba, png, ico, fileAt };
