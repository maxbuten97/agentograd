/**
 * The modules of the page (ES modules in ./public/js), for tests that run them without a browser.
 *
 * (The kit is kept outside test/: the test runner takes every file of that folder for a test.)
 */

import path from 'node:path';
import { pathToFileURL } from 'node:url';

const ROOT = path.join(import.meta.dirname, '..');

/**
 * The address of a module of the page: `pageUrl('sim', 'presence.ts')` — for loading it by an address
 * that is made on the spot (the page opened anew). A test that only needs a module's contents says
 * `import('../public/js/sim/presence.ts')`: then the compiler knows what is in it.
 */
const pageUrl = (...parts: string[]) => pathToFileURL(path.join(ROOT, 'public', 'js', ...parts)).href;

export { ROOT, pageUrl };
