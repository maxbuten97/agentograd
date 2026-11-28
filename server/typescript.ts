/**
 * The sources of the project are TypeScript, and Node runs them as they are. Two things that take
 * them from the project run JavaScript only: a browser (the modules of the page: server/static.ts)
 * and whoever is handed the collector as one file (relay/bundle.ts). For them the types are taken
 * off here, by Node's own stripper — the one it loads these very files with. Where a type stood
 * there is whitespace afterwards: every line and column of the code stays where it was, so what a
 * browser says of a line is true of the file in the project.
 */

import { stripTypeScriptTypes } from 'node:module';

/** What Node says, once, on standard error, when its stripper is called by a program: known here, and no news for a journal. */
const NOTICE = /^stripTypeScriptTypes is an experimental feature/;

/**
 * @param source a module of the project, as it is written
 * @returns the same module as JavaScript
 * @throws when the source uses what cannot be taken off without rewriting the code (an enum, a namespace
 *         that runs): the project's own check refuses those beforehand (`erasableSyntaxOnly`)
 */
function withoutTypes(source: string): string {
  const emit = process.emitWarning;
  process.emitWarning = ((warning: string | Error, ...rest: unknown[]) => {
    if (NOTICE.test(typeof warning === 'string' ? warning : warning.message)) return;
    Reflect.apply(emit, process, [warning, ...rest]);
  }) as typeof process.emitWarning;
  try {
    return stripTypeScriptTypes(source);
  } finally {
    process.emitWarning = emit;
  }
}

export { withoutTypes };
