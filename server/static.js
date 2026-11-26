'use strict';

/** Static files for the local server and the relay: one folder, nothing outside it. */

const fs = require('fs');
const path = require('path');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
};

function send(res, status, body, type = 'text/plain; charset=utf-8', headers = {}) {
  res.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store', ...headers });
  res.end(body);
}

/**
 * @param {string} rootDir folder to serve
 * @param {{index?: string, headers?: Record<string, string>}} [options] page for "/", headers added to every file
 * @returns {(res: import('http').ServerResponse, pathname: string) => void}
 */
function createStaticHandler(rootDir, { index = 'index.html', headers = {} } = {}) {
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
      return send(res, 200, data, MIME[path.extname(file).toLowerCase()] || 'application/octet-stream', headers);
    });
  };
}

module.exports = { createStaticHandler, send, MIME };
