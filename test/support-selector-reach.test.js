'use strict';

// test/support/selector-reach.js: which selectors may reach an element, failing closed.

const test = require('node:test');
const assert = require('node:assert/strict');
const { mayReach, selectorsOf } = require('./support/selector-reach');

const region = { tag: 'p', id: 'r', classes: ['sr-status'], attrs: ['id', 'class', 'role'] };
const reached = (selectors) => selectors.filter((selector) => mayReach(selector, region));

test('selector reach: a selector list is split on its own commas; at-rules and keyframe steps are left out', () => {
  assert.deepEqual(
    selectorsOf('.a p:not(.b, .c), .d { content: "}{" } /* .x {} */ @media (width < 9px) { .e p { x: 1 } } ' +
      '@keyframes k { 0%, 50% { x: 1 } to { x: 2 } } .f {}'),
    ['.a p:not(.b, .c)', '.d', '.e p', '.f']);
});

test('selector reach: a rule nested in a style rule or in @scope throws instead of being read by its own selector', () => {
  assert.throws(() => selectorsOf('.a { p { x: 1 } }'), /nested rule/);
  assert.throws(() => selectorsOf('.a { @media (width < 9px) { & p { x: 1 } } }'), /nested rule/);
  assert.throws(() => selectorsOf('@scope (.a) { p { x: 1 } }'), /@scope/);
  assert.throws(() => selectorsOf('@SCOPE (.a) { p { x: 1 } }'), /@scope/);
  assert.deepEqual(selectorsOf('@KEYFRAMES k { 0% { x: 1 } } .a {}'), ['.a']);
});

test('selector reach: a quote, a brace or a comment mark inside a string or after a backslash hides no later rule', () => {
  assert.deepEqual(selectorsOf(".a { content: '\\'' } .b { content: \"\\\"\" } .c { content: '/*' } .d\\,e, .f {} /* .g {} */ .h {}"),
    ['.a', '.b', '.c', '.d\\,e', '.f', '.h']);
  assert.throws(() => selectorsOf('.a { content: "x\n } .b {}'), /open string/);
  assert.throws(() => selectorsOf('.a {} /* .b {} .c {}'), /open comment/);
});

test('selector reach: only what the element can never satisfy rules a selector out', () => {
  assert.deepEqual(reached([
    '.a div', '.a P.other', '.a #other', '.a p[data-state]', ".a p[DATA-state='x']", '.a .other:hover', '.a p[lang|=en]',
    '.a div[svg|class]', '.a .other[svg|id]', '.a [svg|class].other', '.a p[svg|class]:not(.sr-status)',
    '.a p:not(.sr-status)', '.a p:not(.b, .sr-status)', '.a :not(p)', '.a p:not(#r)', '.a :not(*)',
  ]), []);
});

test('selector reach: ancestors, siblings, states and what it does not understand count as able to match', () => {
  const may = [
    '.a p', '.a *', '.a > *', '.a :last-child', '.a .sr-status', '.a p#r.sr-status[role=status]',
    '.a:not(.hidden) p', 'html:not(.keys-off) .a p', '.a[role=dialog] p', '.never .a p',
    'p:not(:first-child)', 'p:not(:hover)', 'p:not(.b, .c)', 'p:not(.sr-status.b)', '.a p:not(.sr-status',
    '.x ~ p', '.x + p', ':is(.x) p', ':has(.x) p', 'p:nth-child(2n + 1)', "[data-x^='a'] p", 'p[role~="status"]',
    'p:is(:not(.sr-status))', 'p::after', 'svg|p', '.a p\\:x', 'div >', '50%',
    '[svg|class]', 'p[x|role]', 'p[*|data-state]', 'p[|data-state]', 'p[role|=status]',
  ];
  assert.deepEqual(reached(may), may);
});
