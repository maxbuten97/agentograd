/**
 * The modules of the page (ES modules in ./public/js), for tests that run them without a browser.
 *
 * (The kit is kept outside test/: the test runner takes every file of that folder for a test.)
 */

import path from 'node:path';
import { pathToFileURL } from 'node:url';

const ROOT = path.join(import.meta.dirname, '..');

/** The address of a module of the page: `pageUrl('sim', 'presence.ts')`. */
const pageUrl = (...parts) => pathToFileURL(path.join(ROOT, 'public', 'js', ...parts)).href;

/** Loads a module of the page: `await pageModule('sim', 'presence.ts')`. */
const pageModule = (...parts) => import(pageUrl(...parts));

export { ROOT, pageUrl, pageModule };
