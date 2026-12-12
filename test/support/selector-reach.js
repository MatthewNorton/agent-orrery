'use strict';

// Which stylesheet selectors may reach one element, for tests that keep a style off it. It reads a
// selector's last compound alone and fails closed: ancestors, siblings, states, pseudo-classes and
// anything it does not understand count as able to match. A selector is ruled out only by what the
// element can never satisfy: another tag or id, a class or attribute it never has, or a top-level
// `:not()` naming its tag, its id or one of its classes. The element is { tag, id, classes, attrs }
// (attrs: its attribute names), for an element whose tag, id, classes and attributes never change.

/**
 * `text` cut at each character `isCut` takes outside (), [] and quotes: [piece, cut, piece, …].
 * A backslash keeps the character after it as text.
 */
function scan(text, isCut) {
  const out = [];
  let depth = 0, quote = '', piece = '';
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === '\\') { piece += ch + (text[++i] || ''); continue; }
    if (!quote && depth === 0 && isCut(ch)) { out.push(piece, ch); piece = ''; continue; }
    if (quote) { if (ch === quote) quote = ''; } else if (ch === '"' || ch === "'") quote = ch;
    else if ('(['.includes(ch)) depth++; else if (')]'.includes(ch)) depth--;
    piece += ch;
  }
  out.push(piece);
  return out;
}

/** The pieces of `text` between the characters `isCut` takes at its top level, trimmed. */
const pieces = (text, isCut) => scan(text, isCut).filter((_, i) => i % 2 === 0).map((piece) => piece.trim());

/** The length of the (…) or […] run `text` opens with, quotes and nesting kept; 0 if it never closes. */
function bracketed(text) {
  let depth = 0, quote = '';
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === '\\') { i++; continue; }
    if (quote) { if (ch === quote) quote = ''; continue; }
    if (ch === '"' || ch === "'") quote = ch;
    else if (ch === '(' || ch === '[') depth++;
    else if ((ch === ')' || ch === ']') && --depth === 0) return i + 1;
  }
  return 0;
}

/**
 * Every style rule's selectors in `css`. At-rule preludes and keyframe steps are left out. A rule
 * nested in a style rule or in `@scope` throws, as its selector alone does not say what it reaches,
 * and so do a string left open at the end of its line and a comment left open.
 */
function selectorsOf(css) {
  const out = [], open = [];
  let prelude = '', quote = '';
  for (let i = 0; i < css.length; i++) {
    const ch = css[i];
    if (ch === '\\') {
      prelude += ch + (css[++i] || '');
    } else if (quote) {
      if (ch === '\n') throw new Error(`an open string is not understood: ${prelude.trim()}`);
      if (ch === quote) quote = '';
      prelude += ch;
    } else if (css.startsWith('/*', i)) {
      const end = css.indexOf('*/', i + 2);
      if (end < 0) throw new Error(`an open comment is not understood: ${css.slice(i, i + 40)}`);
      i = end + 1;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
      prelude += ch;
    } else if (ch === '{') {
      const text = prelude.trim();
      if (/^@scope\b/i.test(text)) throw new Error(`@scope is not understood: ${text}`);
      const kind = /^@(-\w+-)?keyframes\b/i.test(text) ? 'keyframes' : text.startsWith('@') ? 'at'
        : open[open.length - 1] === 'keyframes' ? 'step' : 'style';
      if (kind === 'style' && open.includes('style')) throw new Error(`a nested rule is not understood: ${text}`);
      if (kind === 'style') out.push(...pieces(text, (cut) => cut === ',').filter(Boolean));
      open.push(kind);
      prelude = '';
    } else if (ch === '}' || ch === ';') {
      if (ch === '}') open.pop();
      prelude = '';
    } else prelude += ch;
  }
  return out;
}

/** Whether `selector` may match `element`: false only when its last compound can never hold for it. */
function mayReach(selector, element) {
  if (selector.includes('\\')) return true;
  let rest = pieces(selector.trim(), (ch) => /[\s>+~]/.test(ch)).pop();
  if (!rest) return true;
  const named = [element.tag, '*', `#${element.id}`, ...element.classes.map((name) => `.${name}`)];
  let never = false, m;
  if ((m = /^(\*|[a-zA-Z][\w-]*)/.exec(rest))) {
    never = m[1] !== '*' && m[1].toLowerCase() !== element.tag;
    rest = rest.slice(m[0].length);
  }
  while (rest) {
    let length;
    if ((m = /^[#.][\w-]+/.exec(rest))) {
      length = m[0].length;
      never = never || !named.includes(m[0]);
    } else if ((m = /^\[\s*([\w-]+)\s*(\|(?!=))?/.exec(rest))) {
      length = bracketed(rest);
      // With a namespace prefix the name read is the prefix, which says nothing of the element.
      if (!m[2]) never = never || !element.attrs.includes(m[1].toLowerCase());
    } else if ((m = /^::?[\w-]+/.exec(rest))) {
      length = m[0].length;
      if (rest[length] === '(') {
        const run = bracketed(rest.slice(length));
        if (!run) return true;
        const inner = rest.slice(length + 1, length + run - 1);
        if (m[0] === ':not') never = never || pieces(inner, (ch) => ch === ',').some((part) => named.includes(part));
        length += run;
      }
    }
    if (!length) return true;
    rest = rest.slice(length);
  }
  return !never;
}

module.exports = { mayReach, selectorsOf };
