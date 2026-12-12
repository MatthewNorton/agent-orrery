'use strict';

// test/support/selector-reach.js: which selectors can reach an element, failing closed.

const test = require('node:test');
const assert = require('node:assert/strict');
const { canMatch, selectorsOf } = require('./support/selector-reach');

const region = { tag: 'p', id: 'r', classes: ['sr-status'], attrs: { role: 'status' } };
const div = (...classes) => ({ tag: 'div', id: undefined, classes, attrs: {} });

test('selector reach: a selector list is split on its own commas, not those inside :not(), and at-rules are left out', () => {
  assert.deepEqual(selectorsOf('.a p:not(.b, .c), .d {} @media (width < 9px) { .e p { x: 1 } }'),
    ['.a p:not(.b, .c)', '.d', '.e p']);
});

test('selector reach: :not() with a list excludes each of its parts', () => {
  const path = [region, div('a')];
  assert.deepEqual([canMatch('.a p:not(.b, .sr-status)', path), canMatch('.a p:not(.b, .c)', path)], [false, true]);
});

test('selector reach: a child step after a descendant step tries every ancestor, not only the nearest', () => {
  assert.equal(canMatch('.a > .b p', [region, div('b'), div('b'), div('a')]), true);
});

test('selector reach: what it does not understand throws instead of answering no', () => {
  const path = [region, div('a')];
  for (const selector of ['.a ~ p', '.a + p', '.x ~ .a p', ':is(.a) p', 'p:nth-child(2)', "[data-x^='a'] p", ':has(.a) p']) {
    assert.throws(() => canMatch(selector, path), /not understood/, selector);
  }
});
