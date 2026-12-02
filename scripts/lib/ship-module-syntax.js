'use strict';

// What scripts/import-ship.mjs reads of a ship module's imports and exports, and the check that
// it reads all of them. The statements it rewrites are found by pattern, since each stands alone
// on its lines. Whether anything else in the module is an import or export is not a question a
// pattern can answer (a comment, a string or a key may read as one), so it is asked of the
// engine, which parses the module with a stand-in for each statement the script rewrites.
const vm = require('node:vm');

// A list is names in ASCII letters and nothing else: one that holds a comment, a string or
// another letter is not read.
const IMPORT = /^import\s*(?:\{\s*((?:[\w$]+(?:\s+as\s+[\w$]+)?\s*(?:,\s*[\w$]+(?:\s+as\s+[\w$]+)?\s*)*(?:,\s*)?)?)\}\s*from\s*)?(['"])((?:(?!\2)[^\n])+)\2[ \t]*;?[ \t]*$/gm;
const EXPORT = /^export\s+(?=(?:async\s+)?function\b|class\b|const\b|let\b)/gm;
// A list of the module's own names, alone on its lines: the factory returns every export by its
// name already.
const EXPORT_LIST = /^export\s*\{\s*[\w$]+\s*(?:,\s*[\w$]+\s*)*(?:,\s*)?\}[ \t]*;?[ \t]*$/gm;

/** An import's list, `a, b as c`, as [['a', 'a'], ['b', 'c']]. */
function namesOf(list) {
  return list.split(',').map((part) => part.trim()).filter(Boolean).map((part) => {
    const [name, alias] = part.split(/\s+as\s+/);
    return [name, alias || name];
  });
}

// The word import as a whole word. In text that parses as a script it is an import made at run
// time, a name (a key, a member, a method), or not code at all.
const WORD = /(?<![\w$#])import(?![\w$])/g;
const LINE_END = new RegExp('\\r\\n|[\\n\\r' + String.fromCharCode(0x2028, 0x2029) + ']');
const SCRIPT = 'ship-module';

// What stands in for each statement when the module is parsed: what convert() in the script
// writes there, as far as a parse can tell. An import's names are declared (it writes a const of
// them), an import of one of the ship's modules for its effects is a statement (it writes the
// lookup), and where it writes only the end of a statement, so does this: the lines on either
// side of one it takes out stay apart, as the statement kept them.
const STAND_INS = [
  [IMPORT, ([, list, , from]) => (list ? 'let ' + namesOf(list).map(([, alias]) => alias).join(', ') + ';' : from.startsWith('.') ? 'use;' : ';')],
  [EXPORT, () => ''],
  [EXPORT_LIST, () => ';'],
];

/** The statements the patterns read in `text`, in the order they stand, each with its stand-in. */
function statements(text) {
  let end = 0;
  return STAND_INS
    .flatMap(([pattern, standIn]) => [...text.matchAll(pattern)].map((match) => ({ index: match.index, text: match[0], standIn: standIn(match) })))
    .sort((one, other) => one.index - other.index)
    // What reads as a statement inside another is part of it (an import's path may hold a line's
    // end of the rarer kinds): convert() rewrites the import, and finds nothing after.
    .filter((statement) => {
      if (statement.index < end) return false;
      end = statement.index + statement.text.length;
      return true;
    });
}

/** `text` with each statement of `read` as its stand-in and blanks, line for line; `probed` as the word enum. */
function parsed(text, read, probed) {
  let body = '';
  let from = 0;
  for (const statement of read) {
    body += text.slice(from, statement.index) + (statement === probed ? 'enum' : statement.standIn) + statement.text.replace(/./g, ' ');
    from = statement.index + statement.text.length;
  }
  return body + text.slice(from);
}

/**
 * Where `body` stops being a converted module's body: the engine's message and the index of the
 * line it is on (-1 when the engine names none), or null when it is one. A class's static block
 * stands for the factory. It is strict, as a module is, and takes no import or export. It takes
 * no return, as a module takes none, and no await at its top however the word is followed, which
 * the factory (no async function) could not run. The two names the script's own lines read, the
 * factory's lookup and the Babylon global, are declared in it, where a name the module declares
 * for itself would meet them.
 */
function syntaxError(body) {
  try {
    new vm.Script('(class { static { let use, BABYLON;\n' + body + '\n} })', { filename: SCRIPT });
    return null;
  } catch (error) {
    if (error.name !== 'SyntaxError') throw error;
    const at = new RegExp('^' + SCRIPT + ':(\\d+)\\n').exec(String(error.stack));
    return { message: error.message, row: at ? at[1] - 2 : -1 };
  }
}

/**
 * Why the module `text` cannot be converted, as { why, line }, or null when it can: every import
 * and export in it is one the patterns above read, each of those stands where a statement can,
 * and what the script writes for them parses as the factory's body. (One inside a block or a
 * function stands where a statement can. No module holds one there, and Node says so when it
 * loads the source, except an import from @babylonjs/core/ that names nothing, made for its
 * effects or with an empty list: the script writes ";" for that line both in what Node loads
 * and in the conversion, so Node never sees it and the two agree.)
 * @param {string} text the module
 */
function unconvertible(text) {
  const refused = (why, row) => ({ why, line: (text.split(LINE_END)[row] || '').trim() });
  const read = statements(text);
  const body = parsed(text, read);

  // An import or export the patterns did not read is still there, and so is anything else only
  // a module takes (await at its top level); a name of the module's may meet one the script reads.
  const unread = syntaxError(body);
  if (unread) return refused('cannot be converted to a classic script (' + unread.message + ')', unread.row);
  // No statement begins with the word enum: with it where a statement that was read stood, the
  // text still parses only when that place is not a statement's (a comment, a string, a class).
  for (const statement of read) {
    if (!syntaxError(parsed(text, read, statement))) {
      return refused('holds a line that reads as an import or export where none can stand (a comment, a string, a class), and this script would rewrite it',
        text.slice(0, statement.index).split(LINE_END).length - 1);
    }
  }
  // A script takes an import made at run time, and would keep it and run it. In strict code the
  // word public may only be a property's name, as import may, and cannot be called: with it for
  // every import, the text still parses unless one of them was such an import.
  const called = syntaxError(body.replace(WORD, 'public'));
  if (called) return refused('makes an import at run time, which this script cannot convert', called.row);
  return null;
}

module.exports = { IMPORT, EXPORT, EXPORT_LIST, namesOf, unconvertible };
