'use strict';

/** What the servers of the project (the local town, the relay) share in answering requests that carry JSON. */

const { send, MIME } = require('./static');

/** An answer other than success, with the status the client should get. */
class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

const sendJson = (res, status, value) => send(res, status, JSON.stringify(value), MIME['.json']);

/**
 * Reads a JSON object from a request body of at most `limit` bytes.
 * @returns {Promise<object>} the object; an empty one for an empty body, or for JSON that is no object
 * @throws {HttpError} 413 for a body that is too large, 400 for one that is no JSON
 */
function readJson(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', chunk => {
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

module.exports = { HttpError, sendJson, readJson };
