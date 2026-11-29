/** What the servers of the project (the local town, the relay) share in answering requests that carry JSON. */

import { send, MIME } from './static.ts';
import type { IncomingMessage, ServerResponse } from 'http';

/** An answer other than success, with the status the client should get. */
class HttpError extends Error {
  declare status: number;

  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

const sendJson = (res: ServerResponse, status: number, value: unknown) => send(res, status, JSON.stringify(value), MIME['.json']);

/**
 * Reads a JSON object from a request body of at most `limit` bytes.
 * @returns the object; an empty one for an empty body, or for JSON that is no
 *          object. What is in it is whatever was sent: a request body is a boundary of the program, and
 *          nobody vouches for the shape of a field of it. Whoever reads one looks at it before using it.
 * @throws {HttpError} 413 for a body that is too large, 400 for one that is no JSON
 */
function readJson(req: IncomingMessage, limit: number): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > limit) {
        req.removeAllListeners('data');
        req.resume();
        reject(new HttpError(413, 'too large'));
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (!size) return resolve({});
      let value;
      try {
        value = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      } catch (err) {
        return reject(new HttpError(400, 'not JSON'));
      }
      return resolve(value && typeof value === 'object' && !Array.isArray(value) ? value : {});
    });
    req.on('error', reject);
  });
}

export { HttpError, sendJson, readJson };
