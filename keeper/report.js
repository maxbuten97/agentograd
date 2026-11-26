'use strict';

/**
 * What the keeper says of itself and of the programs it keeps, in words: the answer to
 * "node keeper.js status". Pure text.
 */

const two = n => String(n).padStart(2, '0');

/** "15:08" when that was today, "24.11, 15:08" when it was another day */
function when(at, now) {
  const [then, today] = [new Date(at), new Date(now)];
  const time = `${two(then.getHours())}:${two(then.getMinutes())}`;
  return then.toDateString() === today.toDateString() ? time : `${two(then.getDate())}.${two(then.getMonth() + 1)}, ${time}`;
}

/**
 * An exit code the way people look such codes up: as it is — unless it is one of the large codes
 * Windows gives a program that crashed or was cut off, which are known by how Windows writes them
 * (0xC0000005, not 3221225477).
 */
const codeWords = code => (code > 0x7fffffff ? `0x${code.toString(16).toUpperCase()}` : String(code));

/** How one program stands, in a few words. */
function standing(program, now) {
  // (a program is started once to begin with: what it was started beyond that are its restarts)
  const again = program.starts > 1 ? `, перезапусков: ${program.starts - 1}` : '';
  switch (program.state) {
    case 'running':
      return `работает с ${when(program.since, now)} (процесс ${program.pid})${again}`;
    case 'waiting':
      // (why it does not run is in the journal of the keeper: it stopped, was ended from outside, or could not be started)
      return `не работает${program.exitCode === null ? '' : ` (код ${codeWords(program.exitCode)})`}, снова запущу в ${when(program.retryAt, now)}${again}`;
    case 'refused':
      return 'не настроена: программа не принимает свои настройки и не запускается';
    default:
      return 'остановлена';
  }
}

/**
 * How the programs stand, a line each, their names in a column.
 * @param {ReturnType<import('./supervisor').Supervisor['status']>} programs
 * @param {number} now
 * @returns {string[]} lines
 */
function programLines(programs, now) {
  const width = Math.max(...programs.map(program => program.title.length));
  return programs.map(program => `  ${program.title.padEnd(width)}  ${standing(program, now)}`);
}

/**
 * @param {object} status the keeper's answer to "status"
 * @param {number} status.pid
 * @param {number} status.since when the keeper was started
 * @param {string} status.logs the folder of its journals
 * @param {ReturnType<import('./supervisor').Supervisor['status']>} status.programs
 * @param {number} now
 * @returns {string[]} lines
 */
function statusLines(status, now) {
  return [
    `Агентоград работает в фоне с ${when(status.since, now)} (смотритель, процесс ${status.pid}).`,
    ...programLines(status.programs, now),
    `Журналы: ${status.logs}`,
  ];
}

module.exports = { statusLines, programLines, when, codeWords };
