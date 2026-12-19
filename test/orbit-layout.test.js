'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { layout } = require('../src/renderer/orbit-layout');

function edit(ts, bucket = 'src', count = 1, until = ts) {
  return { ts, until, count, bucket, key: bucket, file: bucket + '/index.js' };
}

test('a session starts at noon and reads clockwise, keeping its last edit clear of the first', () => {
  const records = Object.freeze([edit(300), edit(100), edit(200)]);
  const { from, to, sweep, tracks } = layout(records, 140);
  assert.deepEqual([from, to], [100, 300]);
  const angles = tracks[0].markers.map((m) => m.angle);
  assert.deepEqual(angles, [0, sweep / 2, sweep]);
  assert.ok(2 * 140 * Math.sin((2 * Math.PI - sweep) / 2) >= 28 - 1e-8);
  assert.deepEqual(records.map((e) => e.ts), [300, 100, 200]);
});

test('nearby records merge only within a folder and retain folded counts, bounds and files', () => {
  const first = edit(10, 'src', 5, 20);
  const second = { ...edit(11), file: 'src/view.js' };
  const other = edit(11, 'test');
  const { tracks } = layout([other, first, second, edit(1000)], 300);
  assert.deepEqual(tracks.map((t) => t.key), ['src', 'test']);
  const [group, single] = tracks[0].markers;
  assert.deepEqual(group.edits, [first, second]);
  assert.deepEqual([group.from, group.to, group.count], [10, 20, 6]);
  assert.equal(single.count, 1);
  assert.deepEqual(tracks[1].markers[0].edits, [other]);
});

test('two folders can differ only by case and still share a planet key', () => {
  const first = edit(10, 'docs');
  const second = { ...first, bucket: 'Docs', file: 'Docs/page.md' };
  const { tracks, folderCount } = layout([first, second], 240);
  assert.equal(folderCount, 2);
  assert.deepEqual(tracks.map(t => t.bucket), ['docs', 'Docs']);
  assert.notEqual(tracks[0].id, tracks[1].id);
});

test('a single instant needs no synthetic duration and folders with no planet retain their identity', () => {
  const records = ['.', '__proto__', 'tmp'].map((bucket) => ({ ...edit(500, bucket), key: null, file: null }));
  const { from, to, tracks } = layout(records, 210);
  assert.equal(from, to);
  assert.deepEqual(tracks.map((t) => t.bucket), records.map((e) => e.bucket));
  assert.ok(tracks.every((t) => t.markers[0].angle === 0));
  const empty = layout([], 140, 7);
  assert.deepEqual([empty.pages, empty.page, empty.from, empty.to, empty.tracks], [1, 0, 0, 0, []]);
});

test('the label for withheld locations never assigns files to a real planet with that name', () => {
  const real = edit(10, 'Off the map');
  const withheld = { ...real, key: null, file: null };
  const { tracks, folderCount } = layout([real, withheld], 280);
  assert.equal(folderCount, 1);
  assert.deepEqual(tracks.map((t) => t.key), ['Off the map', null]);
  assert.deepEqual(tracks[1].markers[0].edits, [withheld]);
});

test('a resized chart clamps the page and keeps all pages on one clock', () => {
  const records = Array.from({ length: 13 }, (_, i) => edit(i, 'folder-' + i));
  const first = layout(records, 140, -1);
  assert.deepEqual([first.page, first.pages, first.tracks.length], [0, 4, 4]);
  const last = layout(records, 140, 99);
  assert.equal(last.folderCount, records.length);
  assert.deepEqual([last.page, last.tracks.length], [3, 1]);
  assert.deepEqual([first.from, first.to, first.sweep], [last.from, last.to, last.sweep]);
  const expanded = layout(records, 600, last.page);
  assert.deepEqual([expanded.page, expanded.pages, expanded.tracks.length], [0, 1, 13]);
});

test('dense sessions keep distinct targets at laptop and desktop sizes without losing any edit', () => {
  const records = Array.from({ length: 40000 }, (_, i) =>
    edit(1700000000000 + i, 'folder-' + (i % 11), 1 + i % 3));
  for (const radius of [140, 268, 600]) {
    const remaining = new Set(records);
    const { pages } = layout(records, radius);
    for (let page = 0; page < pages; page++) {
      const { tracks } = layout(records, radius, page);
      let outer = Infinity;
      for (const track of tracks) {
        assert.ok(outer - track.radius >= 28 - 1e-8 && track.radius >= 56 - 1e-8);
        outer = track.radius;
        let previous = track.markers.at(-1).angle - 2 * Math.PI;
        for (const marker of track.markers) {
          const separation = 2 * track.radius * Math.sin((marker.angle - previous) / 2);
          assert.ok(separation >= 28 - 1e-8);
          previous = marker.angle;
          assert.equal(marker.count, marker.edits.reduce((n, e) => n + e.count, 0));
          for (const record of marker.edits) assert.ok(remaining.delete(record));
        }
      }
    }
    assert.equal(remaining.size, 0);
  }
});
