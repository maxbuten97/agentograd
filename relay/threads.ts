/**
 * Which of the bot's messages was about which agent: so that a person can answer a message in
 * Telegram and have the answer go to the agent that message was about. The newest messages of every
 * person are remembered, and kept over a restart of the relay (the relay under a temporary address
 * is started anew with every change of the address, and a message is answered long after it came):
 *
 *   <dataDir>/threads.json   { "<telegram user id>": [[message id, agent id], …] }   the newest last
 *
 * What is written down is names of messages and of sessions, nothing of what they said. A file that
 * cannot be read is no loss worth stopping for: the bot then asks whom a reply is for.
 */

import fs from 'fs';
import path from 'path';

/** So many messages of one person are remembered. */
const PER_PERSON = 80;
/** A name of a session longer than this is none (relay/sanitize.ts lets none longer through). */
const AGENT_MAX = 160;

class Threads {
  declare file: string;
  declare perPerson: number;
  declare people: Map<string, Map<number, string>>;
  declare saveTimer: NodeJS.Timeout | null;

  constructor(dataDir: string, { perPerson = PER_PERSON }: {perPerson?: number} = {}) {
    this.file = path.join(dataDir, 'threads.json');
    this.perPerson = perPerson;
    /** userId -> Map<message id, agent id>, in the order the messages were sent */
    this.people = new Map();
    this.saveTimer = null;
    fs.mkdirSync(dataDir, { recursive: true });
    this.load();
  }

  load() {
    let parsed;
    try {
      parsed = JSON.parse(fs.readFileSync(this.file, 'utf8'));
    } catch (err) {
      return; // no file yet, or one that cannot be read: nothing is remembered
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return;
    for (const [userId, pairs] of Object.entries(parsed)) {
      if (!/^\d+$/.test(userId) || !Array.isArray(pairs)) continue;
      const known = new Map<number, string>();
      for (const pair of pairs.slice(-this.perPerson)) {
        if (!Array.isArray(pair)) continue;
        const [messageId, agentId] = pair;
        if (Number.isSafeInteger(messageId) && typeof agentId === 'string' && agentId && agentId.length <= AGENT_MAX) known.set(messageId, agentId);
      }
      if (known.size) this.people.set(userId, known);
    }
  }

  /** The bot has sent a message about an agent. */
  note(userId: string, messageId: number, agentId: string) {
    if (!Number.isSafeInteger(messageId) || typeof agentId !== 'string' || !agentId) return;
    let known = this.people.get(userId);
    if (!known) {
      known = new Map();
      this.people.set(userId, known);
    }
    known.delete(messageId);
    known.set(messageId, agentId);
    // (more than there may be: so there is a first, the oldest)
    while (known.size > this.perPerson) known.delete(known.keys().next().value!);
    this.scheduleSave();
  }

  /** @returns the agent a message of the bot was about, as far as it is remembered */
  agentOf(userId: string, messageId: number): string|null {
    const known = this.people.get(userId);
    return (known && known.get(messageId)) || null;
  }

  forget(userId: string) {
    if (this.people.delete(userId)) this.scheduleSave();
  }

  scheduleSave() {
    if (this.saveTimer) return;
    this.saveTimer = setTimeout(() => this.flush(), 500);
    this.saveTimer.unref();
  }

  /** Writes the file at once (also called on shutdown). It is replaced, never half-written. */
  flush() {
    if (this.saveTimer) clearTimeout(this.saveTimer);
    this.saveTimer = null;
    const temporary = `${this.file}.tmp`;
    try {
      fs.writeFileSync(temporary, JSON.stringify(Object.fromEntries([...this.people].map(([userId, known]) => [userId, [...known]]))), { mode: 0o600 });
      fs.renameSync(temporary, this.file);
    } catch (err) {
      // (what could not be written down is still remembered while the relay runs)
      console.error(`[ретранслятор] не удалось записать ${this.file}: ${(err as Error).message}`);
    }
  }
}

export { Threads };
