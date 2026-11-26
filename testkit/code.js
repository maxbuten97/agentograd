'use strict';

/**
 * A rough reading of JavaScript sources, for tests that check the sources themselves: the code of a
 * file with everything that is not code left out, and the names a file requires or imports at its
 * top without using them.
 *
 * (The kit is kept outside test/: the test runner takes every file of that folder for a test.)
 */

/** After these a slash begins a regular expression, not a division. */
const BEFORE_REGEX = '(,=:[!&|?{};\n';
const WORD_BEFORE_REGEX = /\b(?:return|typeof|of|in|case)$/;

/**
 * The code of a source: strings, templates, comments and regular expressions are blanked out (the
 * `${…}` parts of a template are code, and stay). Line breaks stay where they were.
 * @param {string} source
 * @returns {string}
 */
function codeOf(source) {
  let out = '';
  /** what is being read: 'code' | 'single' | 'double' | 'template' | 'line' | 'block' | 'regex' */
  const stack = ['code'];
  /** for every open `${` of a template: how many braces are open inside it */
  const braces = [];
  /** the last character of code that is no space: what a slash after it means depends on it */
  let last = '\n';
  for (let i = 0; i < source.length; i++) {
    const c = source[i];
    const next = source[i + 1];
    const reading = stack[stack.length - 1];
    if (reading === 'code') {
      if (c === '/' && next === '/') {
        stack.push('line');
        i++;
      } else if (c === '/' && next === '*') {
        stack.push('block');
        i++;
      } else if (c === "'" || c === '"' || c === '`') {
        stack.push(c === "'" ? 'single' : c === '"' ? 'double' : 'template');
        out += ' ';
      } else if (c === '/' && (BEFORE_REGEX.includes(last) || WORD_BEFORE_REGEX.test(out.trimEnd()))) {
        stack.push('regex');
        out += ' ';
      } else if (c === '}' && braces.length && braces[braces.length - 1] === 0) {
        // the end of a `${…}`: back in the text of its template
        braces.pop();
        stack.pop();
        out += ' ';
      } else {
        if (c === '{' && braces.length) braces[braces.length - 1]++;
        if (c === '}' && braces.length) braces[braces.length - 1]--;
        out += c;
        if (!/\s/.test(c)) last = c;
      }
    } else if (reading === 'line') {
      if (c === '\n') {
        stack.pop();
        out += '\n';
      }
    } else if (reading === 'block') {
      if (c === '*' && next === '/') {
        stack.pop();
        i++;
      } else if (c === '\n') {
        out += '\n';
      }
    } else if (reading === 'template') {
      if (c === '\\') {
        i++;
      } else if (c === '`') {
        stack.pop();
        last = 'x';
      } else if (c === '$' && next === '{') {
        stack.push('code');
        braces.push(0);
        i++;
        out += ' ';
      } else if (c === '\n') {
        out += '\n';
      }
    } else if (reading === 'regex') {
      if (c === '\\') {
        i++;
      } else if (c === '[') {
        // (a slash inside a class of characters does not end the expression)
        while (i < source.length && source[i] !== ']') i += source[i] === '\\' ? 2 : 1;
      } else if (c === '/' || c === '\n') {
        stack.pop();
        last = 'x';
        if (c === '\n') out += '\n';
      }
    } else if (c === '\\') {
      i++; // (in a string)
    } else if ((reading === 'single' && c === "'") || (reading === 'double' && c === '"') || c === '\n') {
      stack.pop();
      last = 'x';
      if (c === '\n') out += '\n';
    }
  }
  return out;
}

/** The name a part of `{ a, b: c, d as e }` gives the thing in this file. */
function localName(part) {
  const name = part.trim();
  if (name.includes(':')) return name.split(':')[1].trim();
  if (name.includes(' as ')) return name.split(' as ')[1].trim();
  return name;
}

/**
 * @param {string} source a module: CommonJS or ES
 * @returns {string[]} the names it requires or imports at its top and uses nowhere
 */
function unusedNames(source) {
  const code = codeOf(source);
  const names = [];
  for (const [, list] of code.matchAll(/^(?:import|const) \{([^}]+)\} (?:= require\(|from\b)/gm)) names.push(...list.split(',').map(localName).filter(Boolean));
  for (const [, required, imported, whole] of code.matchAll(/^(?:const ([\w$]+) = require\(|import ([\w$]+) from\b|import \* as ([\w$]+) from\b)/gm)) names.push(required || imported || whole);
  // (a name is used where it stands by itself: not as a part of a longer one, and not as a member of something)
  const uses = name => (code.match(new RegExp(`(?<![\\w$])(?<!(?<!\\.\\.)\\.)${name.replace(/\$/g, '\\$')}(?![\\w$])`, 'g')) || []).length;
  return names.filter(name => uses(name) <= 1);
}

module.exports = { codeOf, unusedNames };
