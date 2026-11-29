/**
 * What the relay remembers between restarts: who registered, and its signing key.
 * Agent activity is never written to disk. (Beside this, the relay writes down which of the bot's
 * latest messages was about which session, by their names alone: relay/threads.ts.)
 *
 *   <dataDir>/users.json   { "<telegram user id>": { generation, notify, started, createdAt } }
 *   <dataDir>/secret.key   key that signs collector codes
 */

import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { isRecord, isNumber, isWhole } from '../server/record.ts';

/** What the relay keeps of a person. */
interface User {
  /** which of the codes they were given is the one that counts: a new one makes the earlier ones void */
  generation: number;
  /** whether they want the bot to tell them of their agents */
  notify: boolean;
  /** whether they have started the bot (it may write to nobody else) */
  started: boolean;
  createdAt: number;
}

class Store {
  declare dir: string;
  declare file: string;
  declare users: Map<string, User>;
  declare saveTimer: NodeJS.Timeout | null;

  constructor(dataDir: string) {
    this.dir = dataDir;
    this.file = path.join(dataDir, 'users.json');
    fs.mkdirSync(dataDir, { recursive: true });
    this.users = new Map();
    this.saveTimer = null;
    if (fs.existsSync(this.file)) this.load();
  }

  /**
   * A user list that cannot be read, or holds something else, is a reason to stop: starting
   * empty would lose everybody at the next save.
   */
  load() {
    // (what the file holds is whatever was written there: of no known type until it is looked at)
    const parsed: unknown = JSON.parse(fs.readFileSync(this.file, 'utf8'));
    if (!isRecord(parsed)) throw new Error(`${this.file}: ожидается список пользователей, а не ${JSON.stringify(parsed).slice(0, 40)}`);
    for (const [id, user] of Object.entries(parsed)) {
      if (!/^\d+$/.test(id) || !isRecord(user)
        || !isWhole(user.generation) || user.generation < 1
        || typeof user.notify !== 'boolean' || typeof user.started !== 'boolean' || !isNumber(user.createdAt)) {
        throw new Error(`${this.file}: запись "${id}" не похожа на пользователя`);
      }
      this.users.set(id, { generation: user.generation, notify: user.notify, started: user.started, createdAt: user.createdAt });
    }
  }

  /** The key that signs collector codes; created on first start. */
  secret() {
    const file = path.join(this.dir, 'secret.key');
    if (!fs.existsSync(file)) fs.writeFileSync(file, crypto.randomBytes(32).toString('hex'), { mode: 0o600 });
    const key = fs.readFileSync(file, 'utf8').trim();
    // an empty or cut-off key would sign codes that anybody could make up
    if (!/^[0-9a-f]{64}$/.test(key)) {
      throw new Error(`${file} не похож на ключ подписи (ожидаются 64 шестнадцатеричных знака). Удалите файл, и сервер создаст новый ключ; все выданные коды при этом перестанут действовать.`);
    }
    return Buffer.from(key, 'hex');
  }

  get(userId: string) {
    return this.users.get(userId) || null;
  }

  /** Registers a person on first contact. */
  ensure(userId: string, now: number) {
    let user = this.users.get(userId);
    if (!user) {
      user = { generation: 1, notify: true, started: false, createdAt: now };
      this.users.set(userId, user);
      this.scheduleSave();
    }
    return user;
  }

  update(userId: string, changes: Partial<User>) {
    const user = this.users.get(userId);
    if (!user) return null;
    Object.assign(user, changes);
    this.scheduleSave();
    return user;
  }

  remove(userId: string) {
    if (this.users.delete(userId)) this.scheduleSave();
  }

  scheduleSave() {
    if (this.saveTimer) return;
    this.saveTimer = setTimeout(() => this.flush(), 300);
  }

  /** Writes the user list at once (also called on shutdown). The file is replaced, never half-written. */
  flush() {
    if (this.saveTimer) clearTimeout(this.saveTimer);
    this.saveTimer = null;
    const temporary = `${this.file}.tmp`;
    fs.writeFileSync(temporary, JSON.stringify(Object.fromEntries(this.users), null, 2), { mode: 0o600 });
    fs.renameSync(temporary, this.file);
  }
}

export { Store };
