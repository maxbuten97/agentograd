'use strict';

/**
 * The modules of the page (ES modules in ./public/js), for tests that run them without a browser.
 *
 * (The kit is kept outside test/: the test runner takes every file of that folder for a test.)
 */

const path = require('node:path');
const { pathToFileURL } = require('node:url');

const ROOT = path.join(__dirname, '..');

/** The address of a module of the page: `pageUrl('sim', 'presence.js')`. */
const pageUrl = (...parts) => pathToFileURL(path.join(ROOT, 'public', 'js', ...parts)).href;

/** Loads a module of the page: `await pageModule('sim', 'presence.js')`. */
const pageModule = (...parts) => import(pageUrl(...parts));

module.exports = { ROOT, pageUrl, pageModule };
