// The emblem of the town (server/icon.ts): the drawing, the PNG and ICO files made of it, and how the
// town's server hands them out. What a file is worth is asked of readers that are not this project's
// own: node's zlib for the packing and the check sums, and Windows for the pictures themselves.

import { describe, test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { spawnSync } from 'node:child_process';

import * as icon from '../server/icon.ts';
import { freePort, environment, start, removeFolder } from '../testkit/programs.ts';

const windows = process.platform === 'win32';
const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'agentograd-icon-'));
after(() => removeFolder(sandbox));

/** A pixel of the emblem drawn in `size`: "#rrggbb", or null where there is nothing. */
function pixel(size: number, x: number, y: number) {
  const [red, green, blue, alpha] = icon.rgba(size).subarray((y! * size + x!) * 4, (y! * size + x!) * 4 + 4);
  assert.ok(alpha === 0 || alpha === 255, 'a pixel of the emblem is there or is not');
  return alpha ? `#${[red, green, blue].map(value => value.toString(16).padStart(2, '0')).join('')}` : null;
}

/** Places of the sixteen-by-sixteen drawing that tell it apart from any other: [x, y, what is there]. */
const MARKS: Array<[number, number, string | null]> = [
  [0, 0, null], [15, 0, null], [0, 15, null], [15, 15, null], [1, 0, null], [0, 1, null],
  [2, 0, '#000024'], [0, 5, '#000024'], [15, 8, '#000024'],
  [2, 1, '#002492'], [2, 2, '#ffdb6d'], [7, 3, '#492400'], [5, 5, '#ffb66d'],
  [7, 6, '#000000'], [4, 6, '#92b6db'], [7, 9, '#6d2400'], [7, 13, '#db0024'], [6, 13, '#ffffff'], [2, 13, '#242424'],
];

describe('server/icon.ts: the emblem of the town', () => {
  test('the drawing: sixteen by sixteen, rounded at the corners, an agent in dark glasses and a tie under the night sky', () => {
    assert.equal(icon.GRID, 16);
    assert.equal(icon.rgba(16).length, 16 * 16 * 4);
    for (const [x, y, color] of MARKS) assert.equal(pixel(16, x, y), color, `at ${x}, ${y}`);
    // the face is in the middle: the drawing is the same from the left and from the right, where it has no stars and no light in the glasses
    for (const y of [0, 1, 5, 9, 10, 11, 12, 13, 14, 15]) {
      for (let x = 0; x < 8; x++) assert.equal(pixel(16, x, y), pixel(16, 15 - x, y), `row ${y}, ${x} from either side`);
    }
  });

  test('every size is the drawing with each of its pixels a square', () => {
    for (const size of [32, 48, 256]) {
      const times = size / 16;
      assert.equal(icon.rgba(size).length, size * size * 4);
      for (const [x, y, color] of MARKS) {
        for (const [dx, dy] of [[0, 0], [times - 1, 0], [0, times - 1], [times - 1, times - 1]]) assert.equal(pixel(size, x! * times + dx, y! * times + dy), color, `${size}: the corner ${dx}, ${dy} of the square of ${x}, ${y}`);
      }
    }
  });

  test('only whole multiples of sixteen are drawn, up to 1024', () => {
    for (const size of [16, 32, 48, 192, 512, 1024]) assert.equal(icon.drawable(size), true, String(size));
    for (const size of [0, 8, 15, 17, 24, 100, 16.5, -16, 1040, 2048, Infinity, NaN, '32', null, undefined] as never[]) {
      assert.equal(icon.drawable(size), false, String(size));
      assert.throws(() => icon.rgba(size), RangeError, String(size));
      assert.throws(() => icon.png(size), RangeError, String(size));
    }
  });

  test('PNG: the parts every reader of PNG expects, each with its check sum, and the pixels packed as zlib unpacks them', () => {
    for (const size of [16, 48]) {
      const file = icon.png(size);
      assert.deepEqual([...file.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
      const parts: Array<[string, Buffer]> = [];
      for (let at = 8; at < file.length;) {
        const length = file.readUInt32BE(at);
        const name = file.toString('latin1', at + 4, at + 8);
        const data = file.subarray(at + 8, at + 8 + length);
        // (node's own CRC-32, where this node has one: it came with 20.15)
        if (typeof zlib.crc32 === 'function') assert.equal(file.readUInt32BE(at + 8 + length), zlib.crc32(file.subarray(at + 4, at + 8 + length)), `${name}: its check sum`);
        parts.push([name, data]);
        at += 12 + length;
      }
      assert.deepEqual(parts.map(([name]) => name), ['IHDR', 'IDAT', 'IEND']);
      const header = parts[0][1];
      assert.deepEqual([header.readUInt32BE(0), header.readUInt32BE(4), ...header.subarray(8)], [size, size, 8, 6, 0, 0, 0], 'its size; eight bits a channel, with alpha; nothing interlaced');
      const rows = zlib.inflateSync(parts[1][1]);
      assert.equal(rows.length, size * (size * 4 + 1));
      const pixels = icon.rgba(size);
      for (let y = 0; y < size; y++) {
        assert.equal(rows[y * (size * 4 + 1)], 0, `row ${y} is stored as it is`);
        assert.ok(rows.subarray(y * (size * 4 + 1) + 1, (y + 1) * (size * 4 + 1)).equals(pixels.subarray(y * size * 4, (y + 1) * size * 4)), `row ${y}`);
      }
      assert.equal(parts[2][1].length, 0);
    }
  });

  test('ICO: a directory of the sizes, and each picture as a bitmap from the bottom up with the map of what is not there', () => {
    const file = icon.ico();
    assert.deepEqual(icon.ICO_SIZES, [16, 32, 48, 64, 128, 256]);
    assert.deepEqual([file.readUInt16LE(0), file.readUInt16LE(2), file.readUInt16LE(4)], [0, 1, 6], 'icons, six of them');
    let expected = 6 + 16 * 6;
    icon.ICO_SIZES.forEach((size, i) => {
      const entry = 6 + 16 * i;
      const maskRow = Math.ceil(size / 32) * 4;
      const length = 40 + size * size * 4 + maskRow * size;
      assert.deepEqual([file[entry], file[entry + 1], file[entry + 2], file[entry + 3], file.readUInt16LE(entry + 4), file.readUInt16LE(entry + 6), file.readUInt32LE(entry + 8), file.readUInt32LE(entry + 12)],
        [size % 256, size % 256, 0, 0, 1, 32, length, expected], `the entry of ${size} (256 is written as 0)`);
      const at = file.readUInt32LE(entry + 12);
      assert.deepEqual([file.readUInt32LE(at), file.readInt32LE(at + 4), file.readInt32LE(at + 8), file.readUInt16LE(at + 12), file.readUInt16LE(at + 14), file.readUInt32LE(at + 16)], [40, size, size * 2, 1, 32, 0], `${size}: the head of its bitmap`);
      const times = size / 16;
      for (const [x, y, color] of MARKS) {
        const up = size - 1 - y! * times;
        const [blue, green, red, alpha] = file.subarray(at + 40 + (up * size + x! * times) * 4, at + 40 + (up * size + x! * times) * 4 + 4);
        assert.equal(alpha ? `#${[red, green, blue].map(value => value.toString(16).padStart(2, '0')).join('')}` : null, color, `${size}: at ${x}, ${y}`);
        const hidden = (file[at + 40 + size * size * 4 + up * maskRow + ((x! * times) >> 3)] >> (7 - ((x! * times) & 7))) & 1;
        assert.equal(hidden, color === null ? 1 : 0, `${size}: the map at ${x}, ${y}`);
      }
      expected += length;
    });
    assert.equal(file.length, expected, 'and nothing after the last picture');

    assert.equal(icon.ico([32]).readUInt16LE(4), 1);
    for (const sizes of [[], [512], [24], [16, 300], [0]]) assert.throws(() => icon.ico(sizes), RangeError, JSON.stringify(sizes));
  });

  test('what Windows makes of the files: the PNG and every size of the ICO are the drawing', { skip: !windows && 'asked of Windows' }, () => {
    const png = path.join(sandbox, 'emblem.png');
    const ico = path.join(sandbox, 'emblem.ico');
    fs.writeFileSync(png, icon.png(256));
    fs.writeFileSync(ico, icon.ico());
    // The imaging component of Windows (the one its own windows and folders show pictures with) reads
    // both files; of every picture it finds, it is asked for the pixel in the middle of the square of each mark.
    const script = [
      "$ErrorActionPreference = 'Stop'",
      'Add-Type -AssemblyName PresentationCore',
      "$marks = $env:EMBLEM_MARKS -split ';' | ForEach-Object { ,($_ -split ',') }",
      'function Read-Picture($file) {',
      "  $decoder = [System.Windows.Media.Imaging.BitmapDecoder]::Create([Uri]$file, 'PreservePixelFormat', 'OnLoad')",
      '  foreach ($frame in $decoder.Frames) {',
      '    $picture = New-Object System.Windows.Media.Imaging.FormatConvertedBitmap($frame, [System.Windows.Media.PixelFormats]::Bgra32, $null, 0)',
      '    $width = $picture.PixelWidth; $stride = $width * 4',
      '    $bytes = New-Object byte[] ($stride * $picture.PixelHeight)',
      '    $picture.CopyPixels($bytes, $stride, 0)',
      '    $seen = foreach ($mark in $marks) {',
      '      $at = [int][math]::Floor(([int]$mark[1] + 0.5) * $width / 16) * $stride + [int][math]::Floor(([int]$mark[0] + 0.5) * $width / 16) * 4',
      "      if ($bytes[$at + 3] -eq 0) { 'none' } else { '#{0:x2}{1:x2}{2:x2}' -f $bytes[$at + 2], $bytes[$at + 1], $bytes[$at] }",
      '    }',
      '    @{ size = @($width, $picture.PixelHeight); marks = @($seen) }',
      '  }',
      '}',
      '$out = @{ png = @(Read-Picture $env:EMBLEM_PNG); ico = @(Read-Picture $env:EMBLEM_ICO) }',
      '[Console]::Out.Write(($out | ConvertTo-Json -Depth 5 -Compress))',
    ].join('\n');
    const run = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')], {
      env: { ...process.env, EMBLEM_PNG: png, EMBLEM_ICO: ico, EMBLEM_MARKS: MARKS.map(([x, y]) => `${x},${y}`).join(';') }, encoding: 'utf8', windowsHide: true, timeout: 60000,
    });
    assert.equal(run.status, 0, run.stderr);
    const seen = JSON.parse(run.stdout);
    const drawn = MARKS.map(([, , color]) => color || 'none');
    assert.deepEqual(seen.png, [{ size: [256, 256], marks: drawn }]);
    // (whatever order Windows hands the pictures of the ICO out in)
    const bySize = [...seen.ico].sort((a, b) => a.size[0] - b.size[0]);
    assert.deepEqual(bySize, icon.ICO_SIZES.map(size => ({ size: [size, size], marks: drawn })));
  });

  test('as files of the server: /icon-<size>.png in the sizes a page asks for, /favicon.ico, and nothing else', () => {
    assert.deepEqual(icon.PNG_SIZES, [16, 32, 48, 64, 128, 192, 256, 512]);
    for (const size of icon.PNG_SIZES) {
      const file = icon.fileAt(`/icon-${size}.png`)!;
      assert.equal(file.type, 'image/png');
      assert.ok(file.body.equals(icon.png(size)), String(size));
      assert.equal(icon.fileAt(`/icon-${size}.png`), file, 'made once');
    }
    const favicon = icon.fileAt('/favicon.ico')!;
    assert.equal(favicon.type, 'image/x-icon');
    assert.ok(favicon.body.equals(icon.ico()));
    for (const other of ['/icon-24.png', '/icon-1024.png', '/icon-8.png', '/icon-032.png', '/icon-32.PNG', '/ICON-32.png', '/icon-32.png/', '/x/icon-32.png', '/icon-.png', '/favicon.png', '/favicon.ico/', '/', '']) {
      assert.equal(icon.fileAt(other), null, other);
    }
  });
});

describe('the town\'s server hands the emblem out, and its page names it', () => {
  let server: ReturnType<typeof start>;
  let origin: string;

  after(async () => {
    if (server) await server.end();
  });

  test('the icons the page names are there, as pictures; what it does not name is not', async () => {
    const home = path.join(sandbox, 'home');
    fs.mkdirSync(home);
    const port = await freePort();
    // (a clock in no place: the town asks no weather service anything)
    server = start(['server.ts'], environment(home, { TZ: 'UTC', PORT: String(port), AGENTOGRAD_PROJECTS_DIR: path.join(sandbox, 'projects') }));
    assert.ok(await server.saw(/Агентоград: http/), server.printed());
    origin = `http://127.0.0.1:${port}`;

    const page = await (await fetch(`${origin}/`)).text();
    const named = [...page.matchAll(/<link rel="icon" type="image\/png" sizes="(\d+)x\1" href="([^"]+)">/g)].map(([, size, href]): [number, string] => [Number(size), href]);
    assert.deepEqual(named, [[32, 'icon-32.png'], [256, 'icon-256.png']], 'a small one for the tab, a large one for a window of its own');
    for (const [size, href] of named) {
      const response = await fetch(new URL(href, `${origin}/`));
      assert.deepEqual([response.status, response.headers.get('content-type')], [200, 'image/png'], href);
      assert.ok(Buffer.from(await response.arrayBuffer()).equals(icon.png(size)), href);
    }
    const favicon = await fetch(`${origin}/favicon.ico`);
    assert.deepEqual([favicon.status, favicon.headers.get('content-type')], [200, 'image/x-icon']);
    assert.ok(Buffer.from(await favicon.arrayBuffer()).equals(icon.ico()));
    assert.equal((await fetch(`${origin}/icon-24.png`)).status, 404);
    assert.equal((await fetch(`${origin}/icon-32.png`, { method: 'HEAD' })).status, 200);
  });
});
