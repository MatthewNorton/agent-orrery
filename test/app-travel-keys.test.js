'use strict';

// src/renderer/app/travel-controls.js (test/support/travel-app.js): Esc during a camera travel goes first to
// what is open over the view or to a text field it clears, and to the travel only after.

const assert = require('node:assert/strict');
const test = require('node:test');
const { load } = require('./support/travel-app');

const field = (tagName, type, value) => ({ tagName, type, value });

// Each thing Esc is for before a travel: how it opens, then how it closes again.
const OVER = {
  settings: [(page) => { page.state.projectSettings.open = true; }, (page) => { page.state.projectSettings.open = false; }],
  palette: [(page) => { page.state.projectSearch.els = { dialog: { open: true } }; }, (page) => { page.state.projectSearch.els.dialog.open = false; }],
  directory: [(page) => { page.state.projectDirectory.open = true; }, (page) => { page.state.projectDirectory.open = false; }],
  menu: [(page) => { page.document.getElementById('panels-menu').hidden = false; }, (page) => { page.document.getElementById('panels-menu').hidden = true; }],
};

test('travel: Esc with Settings, the Go to palette, the directory or the panels menu open is theirs, and the next ends the travel', async () => {
  for (const phase of ['wait', 'depart', 'arrive']) {
    for (const [name, [open, close]] of Object.entries(OVER)) {
      const page = await load();
      page.app.goSystem('p');
      if (phase !== 'wait') await page.turns();
      page.frame({ wait: 0, depart: 5, arrive: 50 }[phase]);
      open(page);
      const theirs = page.window.fire('keydown', { key: 'Escape' });
      const kept = page.state.travel.trip?.phase;
      close(page);
      const ends = page.window.fire('keydown', { key: 'Escape' });
      assert.deepEqual([theirs.prevented, theirs.stopped, kept, ends.prevented, ends.stopped, Boolean(page.state.travel.trip)],
        [0, 0, phase, 1, 1, false], `${phase} ${name}`);
    }
  }
});

test('travel: Esc in a text field with text is the field\'s; in an empty one, or a slider, it ends the travel', async () => {
  const cases = [
    ['text', field('INPUT', 'text', 'goal'), true], ['search', field('INPUT', 'search', 'orion'), true],
    ['notes', field('TEXTAREA', undefined, 'a'), true], ['editable', { tagName: 'DIV', isContentEditable: true, textContent: 'a' }, true],
    ['empty', field('INPUT', 'text', ''), false], ['slider', field('INPUT', 'range', '2'), false], ['button', { tagName: 'BUTTON' }, false],
  ];
  for (const [name, target, fields] of cases) {
    const page = await load();
    page.app.goSystem('p');
    await page.turns();
    page.frame(5);
    const sent = page.window.fire('keydown', { key: 'Escape', target });
    assert.deepEqual([sent.prevented, Boolean(page.state.travel.trip)], [fields ? 0 : 1, fields], name);
  }
});
