/**
 * Fact sheets pushed by a server as server-sent events:
 *   the local server   /api/events      (reads the Claude Code logs of this computer)
 *   the relay          /api/tg/events   (a person's own town; needs the Telegram sign-in)
 *
 * The stream is read with fetch rather than EventSource because the relay wants the sign-in
 * in a header, where it does not end up in addresses and logs.
 */

/**
 * What a server tells its page with every message of the stream. Said once, for the servers and the
 * page, in types/stream.d.ts.
 */
export type StreamState = import('../../../types/stream.ts').StreamState;

/** A server that has not answered for this long is not just being started again: it is gone. */
import type { Sheet } from '../../../types/facts.ts';

const LOST_AFTER_MS = 4000;

export class StreamSource {
  declare url: string;
  declare headers: Record<string, string>;
  declare facts: Sheet[]|null;
  declare meta: Partial<StreamState>;
  declare connected: boolean|null;
  declare downSince: number|null;
  declare denied: boolean;
  declare clockOffset: number;
  declare abort: AbortController;

  constructor(url: string, { authorization = null }: {authorization?: string|null} = {}) {
    this.url = url;
    this.headers = authorization ? { authorization } : {};
    /** null until the server has answered: "nothing known yet" is not "nobody is there" */
    this.facts = null;
    /** the whole last message: besides the agents, whatever else the server tells (collector state, settings) */
    this.meta = {};
    /** null until the first answer, then whether the stream is up */
    this.connected = null;
    /** since when the stream has been down, by this device's clock; null while it is up, or has never been tried */
    this.downSince = null;
    /** the server refused the sign-in: retrying cannot help */
    this.denied = false;
    this.clockOffset = 0;
    this.abort = new AbortController();
    this.listen();
  }

  async listen() {
    let pause = 1000;
    while (!this.abort.signal.aborted) {
      try {
        const response = await fetch(this.url, { headers: this.headers, cache: 'no-store', signal: this.abort.signal });
        if (response.status === 401 || response.status === 403) {
          this.denied = true;
          this.connected = false;
          return;
        }
        if (!response.ok) throw new Error(`the server answered ${response.status}`);
        if (!response.body) throw new Error('the server answered with no stream');
        pause = 1000;
        await this.consume(response.body);
      } catch (err) {
        if (this.abort.signal.aborted) return;
        // the connection dropped or was refused: shown as "no connection" and tried again
        console.warn('[agentograd] stream interrupted:', err instanceof Error ? err.message : err);
      }
      this.connected = false;
      if (this.downSince === null) this.downSince = Date.now();
      await new Promise(resolve => setTimeout(resolve, pause));
      pause = Math.min(pause * 2, 15000);
    }
  }

  /** @param body the body of the answer: the stream itself */
  async consume(body: ReadableStream<Uint8Array>) {
    const reader = body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    for (;;) {
      const { value, done } = await reader.read();
      if (done) return;
      buffer += decoder.decode(value, { stream: true });
      let end;
      while ((end = buffer.indexOf('\n\n')) !== -1) {
        this.receive(buffer.slice(0, end));
        buffer = buffer.slice(end + 2);
      }
    }
  }

  /** @param block one server-sent event: "event: …" and "data: …" lines */
  receive(block: string) {
    let event = 'message';
    let data = '';
    for (const line of block.split('\n')) {
      if (line.startsWith('event:')) event = line.slice(6).trim();
      else if (line.startsWith('data:')) data += line.slice(5).trim();
    }
    if (event !== 'state' || !data) return;
    /** (what a server of the town says with every message of its stream: types/stream.ts) */
    const message: StreamState = JSON.parse(data);
    this.facts = message.agents;
    this.meta = message;
    // the timestamps in the fact sheets are on the server's clock, which may differ from this device's
    this.clockOffset = message.serverTime - Date.now();
    this.connected = true;
    this.downSince = null;
  }

  /**
   * The server has been silent for longer than it takes to start it again: whoever is seen in the
   * town is who was there when it last answered.
   */
  get lost() {
    return this.downSince !== null && Date.now() - this.downSince >= LOST_AFTER_MS;
  }

  /** The current time on the clock the fact sheets are stamped with. */
  now() {
    return Date.now() + this.clockOffset;
  }

  /** @returns current fact sheets, or null while nothing has been received yet */
  read(): Sheet[]|null {
    return this.facts;
  }

  close() {
    this.abort.abort();
  }
}
