/**
 * Byte-level JSONL reading for transcripts that can be hundreds of megabytes:
 * read only the tail on first sight, then only what was appended.
 */

import fs from 'fs';

/**
 * An entry of a transcript: one line of it, parsed. Another program writes it (Claude Code), and what
 * is in it is whatever that program wrote: nobody vouches for the shape of a field, and whoever reads
 * an entry looks at each field before using it (server/sessionState.ts does, in ways of its own that
 * the compiler does not follow: so to the compiler a field is of any type).
 */
export type Entry = Record<string, any>;

/** What a stretch of a transcript was parsed into: the entries of its lines, and how many of its lines were no JSON. */
interface Parsed {
  entries: Entry[];
  badLines: number;
}

const NEWLINE = 0x0a;
const CARRIAGE_RETURN = 0x0d;

/**
 * Entry types that carry no session state and can be megabytes long (request bodies, file backups).
 * `type` is their first key, so they are recognisable without parsing.
 */
const SKIPPED_PREFIXES = [
  '{"type":"api-request-blob"',
  '{"type":"api-request-shape"',
  '{"type":"file-history-',
].map(text => Buffer.from(text));

function isSkipped(buf: Buffer, start: number, end: number): boolean {
  for (const prefix of SKIPPED_PREFIXES) {
    if (end - start >= prefix.length && buf.compare(prefix, 0, prefix.length, start, start + prefix.length) === 0) return true;
  }
  return false;
}

/**
 * Parses the line that occupies buf[start, newline).
 * @param out lines that are not JSON are counted there
 * @returns the entry; null for an empty line, a skipped type, or a line that is not an object
 */
function parseLine(buf: Buffer, start: number, newline: number, out: {badLines: number}): Entry|null {
  let end = newline;
  if (end > start && buf[end - 1] === CARRIAGE_RETURN) end--;
  if (end <= start || isSkipped(buf, start, end)) return null;
  try {
    const entry = JSON.parse(buf.toString('utf8', start, end));
    return entry && typeof entry === 'object' ? entry : null;
  } catch (err) {
    out.badLines++; // a line that is not JSON says nothing about the session; counted for /api/health
    return null;
  }
}

/**
 * Parses every complete line of `buf` into `out.entries`.
 * @returns how many bytes were consumed (index just past the last newline)
 */
function parseLines(buf: Buffer, out: Parsed): number {
  let pos = 0;
  for (;;) {
    const nl = buf.indexOf(NEWLINE, pos);
    if (nl === -1) return pos;
    const entry = parseLine(buf, pos, nl, out);
    if (entry) out.entries.push(entry);
    pos = nl + 1;
  }
}

function readRange(fd: number, start: number, length: number): Buffer {
  const buf = Buffer.allocUnsafe(length);
  let got = 0;
  while (got < length) {
    const n = fs.readSync(fd, buf, got, length - got, start + got);
    if (n === 0) break;
    got += n;
  }
  return got === length ? buf : buf.subarray(0, got);
}

/**
 * Reads the end of a transcript, widening the window until it holds enough state-bearing entries.
 * @returns
 *          start = where the first parsed line begins, offset = end of the last complete line
 */
function readTail(file: string, size: number, { initialBytes, maxBytes, wantEntries }: {initialBytes: number, maxBytes: number, wantEntries: number}, isStateBearing: (entry: Entry) => boolean): {entries: Entry[], badLines: number, start: number, offset: number} {
  const fd = fs.openSync(file, 'r');
  try {
    let window = Math.min(size, initialBytes);
    for (;;) {
      const start = size - window;
      const buf = readRange(fd, start, window);
      let from = 0;
      if (start > 0) {
        // the window starts mid-line: drop that partial first line
        const nl = buf.indexOf(NEWLINE);
        from = nl === -1 ? buf.length : nl + 1;
      }
      const out: Parsed = { entries: [], badLines: 0 };
      const consumed = parseLines(buf.subarray(from), out);
      const enough = out.entries.filter(isStateBearing).length >= wantEntries;
      if (enough || start === 0 || window >= maxBytes) {
        return { entries: out.entries, badLines: out.badLines, start: start + from, offset: start + from + consumed };
      }
      window = Math.min(size, maxBytes, window * 4);
    }
  } finally {
    fs.closeSync(fd);
  }
}

/** Reads the complete lines appended in [offset, size). */
function readAppended(file: string, offset: number, size: number) {
  const fd = fs.openSync(file, 'r');
  try {
    const buf = readRange(fd, offset, size - offset);
    const out: Parsed = { entries: [], badLines: 0 };
    const consumed = parseLines(buf, out);
    return { entries: out.entries, badLines: out.badLines, offset: offset + consumed };
  } finally {
    fs.closeSync(fd);
  }
}

/** How much is read at a time when a transcript is gone through from some point on. */
const CHUNK_BYTES = 1024 * 1024;

/**
 * Goes through the complete lines of [offset, size), reading the file piece by piece.
 * Yields `{ at, next, buf, start, newline }`: the line begins at file offset `at`, the one after
 * it at `next`, and its bytes are buf[start, newline).
 */
function* linesIn(fd: number, offset: number, size: number) {
  let base = offset; // file offset of the first byte that is not yet given out as a line
  let carry: Buffer|null = null; // the beginning of a line whose end has not been read yet
  while (base + (carry ? carry.length : 0) < size) {
    const from = base + (carry ? carry.length : 0);
    const fresh = readRange(fd, from, Math.min(CHUNK_BYTES, size - from));
    if (!fresh.length) return; // the file got shorter while it was read
    const buf: Buffer = carry ? Buffer.concat([carry, fresh]) : fresh;
    let start = 0;
    for (let newline = buf.indexOf(NEWLINE, start); newline !== -1; newline = buf.indexOf(NEWLINE, start)) {
      yield { at: base + start, next: base + newline + 1, buf, start, newline };
      start = newline + 1;
    }
    carry = start < buf.length ? buf.subarray(start) : null;
    base += start;
  }
}

/**
 * The first line that begins at or after `pos`: where it begins, and the time of the first entry
 * from there on that has one (null when none has).
 */
function probe(fd: number, pos: number, size: number): {begins: number, time: number|null} {
  const out = { badLines: 0 };
  // a line can only be known to begin where the one before it ends, so reading starts a byte early
  let begins = pos > 0 ? null : 0;
  for (const line of linesIn(fd, pos > 0 ? pos - 1 : 0, size)) {
    if (begins === null) {
      begins = line.next; // what came first was the rest of the line `pos` falls into
      continue;
    }
    const entry = parseLine(line.buf, line.start, line.newline, out);
    const time = entry && typeof entry.timestamp === 'string' ? Date.parse(entry.timestamp) : NaN;
    if (Number.isFinite(time)) return { begins, time };
  }
  return { begins: begins === null ? size : begins, time: null };
}

/**
 * Where the entries of a moment begin. Transcripts are written in order of time, so the place is
 * found by halving, with a few dozen short reads however long the file is.
 * @param time epoch milliseconds
 * @returns offset of the first line from which every dated entry is at `time` or later
 *          (`size` when there is none)
 */
function offsetAtTime(file: string, size: number, time: number): number {
  const fd = fs.openSync(file, 'r');
  try {
    // smallest position from which the first dated entry is not earlier than `time`
    let lo = 0;
    let hi = size;
    while (lo < hi) {
      const mid = lo + Math.floor((hi - lo) / 2);
      const found = probe(fd, mid, size);
      if (found.time === null || found.time >= time) hi = mid;
      else lo = found.begins + 1;
    }
    return lo >= size ? size : probe(fd, lo, size).begins;
  } finally {
    fs.closeSync(fd);
  }
}

/**
 * Reads the complete lines of [offset, size) piece by piece, handing every entry to `each`:
 * for the part of a transcript that is too long to hold in memory at once.
 * @returns offset = end of the last complete line
 */
function readForward(file: string, offset: number, size: number, each: (entry: Entry) => void): {badLines: number, offset: number} {
  const fd = fs.openSync(file, 'r');
  try {
    const out = { badLines: 0 };
    let end = offset;
    for (const line of linesIn(fd, offset, size)) {
      const entry = parseLine(line.buf, line.start, line.newline, out);
      if (entry) each(entry);
      end = line.next;
    }
    return { badLines: out.badLines, offset: end };
  } finally {
    fs.closeSync(fd);
  }
}

export { readTail, readAppended, readForward, offsetAtTime };
