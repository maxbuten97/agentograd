/**
 * Files that several programs read and replace at the same time (the settings of this computer, the
 * letterbox, the settings of Claude Code): how they are replaced whole, and what is done while
 * Windows keeps one of them busy.
 */

import fs from 'fs';

/**
 * Windows refuses a file for a moment while another program has it open or is replacing it.
 * (Asked with the code of whatever failure there was: one that has no code is not among them.)
 */
const BUSY: Set<string|undefined> = new Set(['EPERM', 'EBUSY', 'EACCES']);

/** Waits without giving the program back: what is waited for here is short. */
const pause = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/** Does `work` again, a few times, while the file system says the file is busy. */
function whileBusy<Done>(work: () => Done): Done {
  for (let attempt = 1; ; attempt++) {
    try {
      return work();
    } catch (err) {
      if (!BUSY.has((err as NodeJS.ErrnoException).code) || attempt >= 20) throw err;
      pause(25);
    }
  }
}

/**
 * Replaces a file whole: the text is written beside it first and then put in its place, so that
 * nobody ever reads half of it.
 */
function replaceFile(file: string, text: string, { mode = 0o600 }: {mode?: number} = {}) {
  const draft = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(draft, text, { mode });
  try {
    whileBusy(() => fs.renameSync(draft, file));
  } catch (err) {
    fs.rmSync(draft, { force: true });
    throw err;
  }
}

export { BUSY, pause, whileBusy, replaceFile };
