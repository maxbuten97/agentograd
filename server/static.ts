/** Static files for the local server and the relay: one folder, nothing outside it. */

import fs from 'fs';
import path from 'path';
import { withoutTypes } from './typescript.ts';

/** What kind of file a browser is told it is handed, by the ending of its name. */
const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  // (a module of the page: written as TypeScript, and handed to a browser as the JavaScript it is without its types)
  '.ts': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
};

/**
 * What is needed of a response to answer a request through it: its head is written, and it is ended
 * with what is said. (A response of Node's is one, and can do much more; a test hands one that can do this.)
 */
interface Reply {
  writeHead(status: number, headers: Record<string, string>): unknown;
  end(body: string|Buffer): unknown;
}

function send(res: Reply, status: number, body: string|Buffer, type = 'text/plain; charset=utf-8', headers: Record<string, string> = {}) {
  res.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store', ...headers });
  res.end(body);
}

/**
 * The modules of the page as browsers are handed them: file -> what it said when its types were
 * taken off, and what that made. (Kept by what the file says, not by when it was written: a file that
 * is changed is handed over as it is now, a file that is not is made into JavaScript once.)
 */
const handed = new Map<string, { source: string, script: string }>();

/** A module of the page as JavaScript. */
function scriptOf(file: string, source: string): string {
  const known = handed.get(file);
  if (known && known.source === source) return known.script;
  const script = withoutTypes(source);
  handed.set(file, { source, script });
  return script;
}

/**
 * @param rootDir folder to serve
 * @param options page for "/", headers added to every file
 */
function createStaticHandler(rootDir: string, { index = 'index.html', headers = {} }: {index?: string, headers?: Record<string, string>} = {}): (res: Reply, pathname: string) => void {
  const root = path.resolve(rootDir);
  return function serveStatic(res, pathname) {
    let relative;
    try {
      relative = decodeURIComponent(pathname === '/' ? `/${index}` : pathname).slice(1);
    } catch (err) {
      return send(res, 400, 'Bad request'); // not a valid percent-encoding
    }
    // no file has such a name, and the file system calls refuse it by throwing
    if (relative.includes('\0')) return send(res, 400, 'Bad request');
    const file = path.resolve(root, relative);
    if (!file.startsWith(root + path.sep)) return send(res, 403, 'Forbidden');
    return fs.readFile(file, (err, data) => {
      if (err) return send(res, err.code === 'ENOENT' || err.code === 'EISDIR' ? 404 : 500, 'Not found');
      const kind = path.extname(file).toLowerCase();
      if (kind !== '.ts') return send(res, 200, data, MIME[kind] || 'application/octet-stream', headers);
      let script;
      try {
        script = scriptOf(file, data.toString('utf8'));
      } catch (failure) {
        // (a module that cannot be handed over as JavaScript: said where a browser shows what it was answered)
        return send(res, 500, `${relative}: ${(failure as Error).message}`);
      }
      return send(res, 200, script, MIME[kind], headers);
    });
  };
}

export { createStaticHandler, send, MIME };
export type { Reply };
