'use strict';

// Which stylesheet selectors can reach one element, for tests that keep a style off it. It fails
// closed: what it does not understand (`+`, `~`, `:is()`, `:has()`, `:nth-child()`, an attribute
// test other than `=`) throws instead of answering no. An element is { tag, id, classes, attrs },
// with `anyAttrs` the attributes that may hold any value; a path is the element, then its ancestors.

/** `text` cut at each character `isCut` takes outside (), [] and quotes: [piece, cut, piece, …]. */
function scan(text, isCut) {
  const out = [];
  let depth = 0, quote = '', piece = '';
  for (const ch of text) {
    if (!quote && depth === 0 && isCut(ch)) { out.push(piece, ch); piece = ''; continue; }
    if (quote) { if (ch === quote) quote = ''; } else if (ch === '"' || ch === "'") quote = ch;
    else if ('(['.includes(ch)) depth++; else if (')]'.includes(ch)) depth--;
    piece += ch;
  }
  out.push(piece);
  return out;
}

/** A selector list's selectors, split on its own commas, not those inside `:not(.a, .b)`. */
const selectorList = (text) => scan(text, (ch) => ch === ',').filter((_, i) => i % 2 === 0)
  .map((selector) => selector.trim()).filter(Boolean);

/** Every rule's selectors in `css`, at-rule preludes left out. */
function selectorsOf(css) {
  return [...css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/(@?)([^{}@;]+)\{/g)]
    .flatMap(([, at, prelude]) => (at ? [] : selectorList(prelude)));
}

/** A test of one element for a compound selector (`p:not(.sr-status)[data-state='failure']`, say). */
function compound(text, selector) {
  const tests = [];
  const type = /^(\*|[a-z][\w-]*)/.exec(text);
  if (type && type[1] !== '*') tests.push((node) => node.tag === type[1]);
  let rest = type ? text.slice(type[0].length) : text, m;
  while (rest) {
    if ((m = /^([#.])([\w-]+)/.exec(rest))) {
      const [, kind, name] = m;
      tests.push(kind === '#' ? (node) => node.id === name : (node) => node.classes.includes(name));
    } else if ((m = /^\[([\w-]+)(?:=(['"]?)([^'"\]]*)\2)?\]/.exec(rest))) {
      const [, name, , value] = m;
      tests.push((node) => (node.anyAttrs || []).includes(name) ||
        (name in node.attrs && (value === undefined || node.attrs[name] === value)));
    } else if (rest.startsWith(':not(')) {
      const inner = scan(rest.slice(5), (ch) => ch === ')')[0];
      const either = selectorList(inner).map((part) => compound(part, selector));
      tests.push((node) => !either.some((test) => test(node)));
      m = [`:not(${inner})`];
    } else if (!(m = /^::?[\w-]+(?![\w(-])/.exec(rest))) { // :hover, ::before and the like can hold
      throw new Error(`not understood: "${rest}" in ${selector}`);
    }
    rest = rest.slice(m[0].length);
  }
  return (node) => tests.every((test) => test(node));
}

/** Whether `selector` can match `path[0]`, the rest of `path` being its ancestors, nearest first. */
function canMatch(selector, path) {
  const pieces = scan(selector.trim(), (ch) => /[\s>+~]/.test(ch));
  const tests = [], links = [];
  let gap = '';
  pieces.forEach((piece, i) => {
    if (i % 2) { gap += piece; return; }
    if (!piece) return;
    if (/[+~]/.test(gap)) throw new Error(`a sibling combinator is not understood: ${selector}`);
    if (tests.length) links.push(gap.includes('>') ? '>' : ' ');
    tests.push(compound(piece, selector));
    gap = '';
  });
  if (/[+~]/.test(gap)) throw new Error(`a sibling combinator is not understood: ${selector}`);
  tests.reverse();
  links.reverse();
  const reach = (i, at) => {
    if (i === tests.length) return true;
    if (links[i - 1] === '>') return at < path.length && tests[i](path[at]) && reach(i + 1, at + 1);
    for (let k = at; k < path.length; k++) if (tests[i](path[k]) && reach(i + 1, k + 1)) return true;
    return false;
  };
  return tests[0](path[0]) && reach(1, 1);
}

module.exports = { canMatch, selectorList, selectorsOf };
