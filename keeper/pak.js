'use strict';

/**
 * The program as it travels to another computer: which of the project's files it is made of, and
 * one file that holds them all (a "pak": a list of names and sizes, then the files end to end,
 * packed by zlib). Nothing is brought in to make or to open it.
 *
 * What goes into the program is listed here by name, part by part: its code, its page, and the
 * licence it is handed on under. So what does not belong in it — the secrets (.env), what the
 * programs have saved (data/), the tests — stays behind because it was never named, not because
 * somebody remembered to leave it out.
 */

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

/** The parts of the program: files and folders of the project, by name. */
const PARTS = ['keeper.js', 'server.js', 'relay.js', 'tunnel.js', 'collector.js', 'package.json', 'README.md', 'TELEGRAM.md', 'LICENSE.txt', 'keeper', 'server', 'relay', 'public'];

const MAGIC = Buffer.from('AGENTOGRAD-PAK-1\n', 'latin1');

/** A name a file of the program may have inside a pak: plain words between slashes, going nowhere but down. */
const plain = name => /^[A-Za-z0-9._-]+(\/[A-Za-z0-9._-]+)*$/.test(name) && !name.split('/').some(part => part === '.' || part === '..');

/**
 * The files of the program in a folder of the project.
 * @param {string} root
 * @returns {string[]} their names from that folder, with forward slashes, in order
 */
function filesOf(root) {
  const found = [];
  const walk = name => {
    const stat = fs.statSync(path.join(root, name));
    if (stat.isDirectory()) for (const inside of fs.readdirSync(path.join(root, name)).sort()) walk(`${name}/${inside}`);
    else found.push(name);
  };
  for (const part of PARTS) walk(part);
  const odd = found.filter(name => !plain(name));
  if (odd.length) throw new Error(`a file of the program has a name that cannot travel: ${odd.join(', ')}`);
  return found;
}

/**
 * @param {string} root the folder of the project
 * @param {string[]} [files] which of its files (see filesOf)
 * @returns {Buffer} a pak
 */
function pack(root, files = filesOf(root)) {
  const contents = files.map(name => fs.readFileSync(path.join(root, name)));
  const list = Buffer.from(JSON.stringify(files.map((name, i) => [name, contents[i].length])), 'utf8');
  const length = Buffer.alloc(4);
  length.writeUInt32BE(list.length, 0);
  return zlib.gzipSync(Buffer.concat([MAGIC, length, list, ...contents]), { level: 9 });
}

/** A file that is not a pak, or holds something no pak of ours would. */
class NotAPak extends Error {}

/**
 * What a pak holds.
 * @param {Buffer} pak
 * @returns {Array<{name: string, content: Buffer}>}
 * @throws {NotAPak}
 */
function open(pak) {
  let whole;
  try {
    whole = zlib.gunzipSync(pak);
  } catch (err) {
    throw new NotAPak('the file is not packed as a pak is');
  }
  if (whole.length < MAGIC.length + 4 || !whole.subarray(0, MAGIC.length).equals(MAGIC)) throw new NotAPak('the file does not begin as a pak does');
  const listEnd = MAGIC.length + 4 + whole.readUInt32BE(MAGIC.length);
  let list;
  try {
    list = JSON.parse(whole.toString('utf8', MAGIC.length + 4, listEnd));
  } catch (err) {
    throw new NotAPak('the list of a pak cannot be read');
  }
  if (!Array.isArray(list) || !list.every(entry => Array.isArray(entry) && typeof entry[0] === 'string' && plain(entry[0]) && Number.isInteger(entry[1]) && entry[1] >= 0)) {
    throw new NotAPak('the list of a pak names something that is not a file of the program');
  }
  let at = listEnd;
  const files = list.map(([name, size]) => {
    const content = whole.subarray(at, at + size);
    at += size;
    return { name, content };
  });
  if (at !== whole.length) throw new NotAPak('a pak holds as much as its list says, and this one does not');
  return files;
}

/**
 * Puts the files of a pak into a folder (made if it is not there); a file that is there already is written anew.
 * @param {Buffer} pak
 * @param {string} target
 * @returns {string[]} the names of the files, from that folder
 * @throws {NotAPak}
 */
function unpack(pak, target) {
  const files = open(pak);
  for (const { name, content } of files) {
    const file = path.join(target, ...name.split('/'));
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, content);
  }
  return files.map(file => file.name);
}

module.exports = { PARTS, filesOf, pack, open, unpack, NotAPak };
