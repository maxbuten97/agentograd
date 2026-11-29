/**
 * The journals of the keeper: what every program it runs has printed, a file to a program, each
 * line with the moment it was written. A file that has reached its measure is put aside as
 * "<name>.log.1" (the one put aside before it is dropped) and begun anew: a journal never takes more
 * than twice its measure.
 */

import fs from 'fs';
import path from 'path';

/** The measure of one journal file. */
const MAX_BYTES = 1024 * 1024;

const two = (n: number) => String(n).padStart(2, '0');
/** "2026-11-24 15:08:01", on this computer's clock */
const stamp = (date: Date) =>`${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())} ${two(date.getHours())}:${two(date.getMinutes())}:${two(date.getSeconds())}`;

class Journal {
  declare dir: string;
  declare maxBytes: number;
  declare now: () => Date;

  /** @param dir the folder of the journals (made if it is not there) */
  constructor(dir: string, { maxBytes = MAX_BYTES, now = () => new Date() }: {maxBytes?: number, now?: () => Date} = {}) {
    this.dir = dir;
    this.maxBytes = maxBytes;
    this.now = now;
    fs.mkdirSync(dir, { recursive: true });
  }

  /** The file of a journal. */
  fileOf(name: string) {
    return path.join(this.dir, `${name}.log`);
  }

  /** Writes a line into the journal `name`. */
  write(name: string, line: string) {
    const file = this.fileOf(name);
    const text = `${stamp(this.now())} ${line}\n`;
    // How much the file holds is asked of the file, every time: it is the person's to remove or to
    // empty while the keeper runs, and a size remembered here would then be the size of another file.
    const stat = fs.statSync(file, { throwIfNoEntry: false });
    const size = stat ? stat.size : 0;
    if (size > 0 && size + Buffer.byteLength(text) > this.maxBytes) fs.renameSync(file, `${file}.1`);
    fs.appendFileSync(file, text);
  }
}

export { Journal, MAX_BYTES };
