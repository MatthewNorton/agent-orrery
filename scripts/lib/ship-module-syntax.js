'use strict';

// What scripts/import-ship.mjs reads of a ship module's imports and exports, and the check that
// it reads all of them. The statements it rewrites are found by pattern, since each stands alone
// on its lines. Whether anything else in the module is an import or export is not a question a
// pattern can answer (a comment, a string or a key may read as one), so it is asked of the
// engine, which parses the text as it will stand in the converted script.
const vm = require('node:vm');

const IMPORT = /^import\s*(?:\{([^}]*)\}\s*from\s*)?(['"])((?:(?!\2)[^\n])+)\2[ \t]*;?[ \t]*$/gm;
const EXPORT = /^export\s+(?=(?:async\s+)?function\b|class\b|const\b|let\b)/gm;
// A list of the module's own names, alone on its lines: the factory returns every export by its
// name already.
const EXPORT_LIST = /^export\s*\{\s*[\w$]+(?:\s*,\s*[\w$]+)*\s*,?\s*\}[ \t]*;?[ \t]*$\n?/gm;

// The word import as a whole word. In text that parses as a script it is an import made at run
// time, a name (a key, a member, a method), or not code at all.
const WORD = /(?<![\w$#])import(?![\w$])/g;
const SCRIPT = 'ship-module';

/**
 * Where `body` stops being a converted module's body (a strict function's): the engine's message
 * and the index of the line it is on (-1 when the engine names none), or null when it is one.
 */
function syntaxError(body) {
  try {
    new vm.Script("'use strict'; (function (use) {\n" + body + '\n})', { filename: SCRIPT });
    return null;
  } catch (error) {
    if (error.name !== 'SyntaxError') throw error;
    const at = new RegExp('^' + SCRIPT + ':(\\d+)\\n').exec(String(error.stack));
    return { message: error.message, row: at ? at[1] - 2 : -1 };
  }
}

/**
 * Why the module `text` cannot be converted, as { why, line }, or null when it can: every import
 * and export in it is one the patterns above read, and nothing they read is a comment or a string.
 * @param {string} text the module, with \n line ends
 */
function unconvertible(text) {
  // Lines as the engine counts them: a line ends wherever ^ begins one.
  const lines = text.split(/^/m);
  const refused = (why, row) => ({ why, line: (lines[row] || '').trim() });
  const read = [IMPORT, EXPORT, EXPORT_LIST].flatMap((pattern) => [...text.matchAll(pattern)]);
  // What the patterns read, as blanks: what is left keeps its place and its line.
  const rest = read.reduce((left, { index, 0: statement }) => left.slice(0, index) + statement.replace(/[^\n]/g, ' ') + left.slice(index + statement.length), text);

  // An import or export the patterns did not read is still there, where a script takes none.
  const unread = syntaxError(rest);
  if (unread) return refused('cannot be converted to a classic script (' + unread.message + ')', unread.row);
  // No statement begins with the word enum: with that word where a statement that was read
  // stood, the text still parses only when the place is not code.
  for (const { index } of read) {
    if (!syntaxError(rest.slice(0, index) + 'enum' + rest.slice(index + 4))) {
      return refused('holds a line that reads as an import or export in a comment or a string, where this script would rewrite it', text.slice(0, index + 1).split(/^/m).length - 1);
    }
  }
  // A script takes an import made at run time, and would keep it and run it. In strict code the
  // word public is a name wherever a name may stand, and nothing else: with it for every import,
  // the text still parses unless one of them was such an import.
  const called = syntaxError(rest.replace(WORD, 'public'));
  if (called) return refused('makes an import at run time, which this script cannot convert', called.row);
  return null;
}

module.exports = { IMPORT, EXPORT, EXPORT_LIST, unconvertible };
