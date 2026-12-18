// Build a local, read-only replay. No transcript, commit message, author or source text is exported.
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { readRenderer, rendererSource, runRenderer } from '../../test/support/renderer-source.js';
import replay from './history.js';

const here = fileURLToPath(new URL('.', import.meta.url));
const root = join(here, '../..');
const out = join(root, 'output/living-planets');
const log = execFileSync('git', [
  'log', '--first-parent', '--diff-merges=first-parent', '--no-renames', '--no-ext-diff',
  '--format=%x1e%H %cs', '--name-only', '--diff-filter=AM', '-n', '48', 'HEAD', '--', ...replay.folders,
], { cwd: root, encoding: 'utf8', maxBuffer: 2 ** 22 });
const steps = replay.history(log);
if (!steps.length) throw new Error('No matching changes. Run from a checkout with src history.');
const model = replay.atlas(steps);
console.log(steps.length, 'steps', steps[0].date, 'to', steps.at(-1).date, steps.at(-1).hash);
console.table(model.districts.map(d => ({ district: d.path, buildings: d.files.length })));
mkdirSync(out, { recursive: true });
writeFileSync(join(out, 'recording.js'), 'window.AUR = { recording: ' + JSON.stringify(steps) + ' };\n');

// Bake both of the desktop renderer's worlds once. Binding the buffers from a local script also
// works when the browser disallows fetch() on file URLs.
const self = {};
for (const name of ['noise', 'classes', 'maps']) {
  runRenderer('worlds/' + name + '.js', { self });
}
const bodies = {};
for (const [cls, seed, palette] of [
  ['rocky', 1019766990, ['#23232a', '#696361', '#b4aea0']],
  ['oceanic', 2238529249, ['#071b35', '#17617a', '#b7cab8']],
]) {
  const maps = self.AUR.worlds.generate({cls, seed, palette, hue: 0, width: 1024, height: 512});
  const encode = layer => layer && Buffer.from(layer).toString('base64');
  bodies[cls] = { width: maps.width, height: maps.height, surface: encode(maps.surface), clouds: encode(maps.clouds),
    emission: cls === 'oceanic' ? encode(maps.emission) : null };
}
writeFileSync(join(out, 'maps.js'), 'window.AUR.maps = ' + JSON.stringify(bodies) + ';\n');
const modules = ['worlds/shaders.js','worlds/textures.js','worlds/material.js','ships/modules.js'].map(readRenderer);
modules.push(rendererSource('ships/petrel/source'), rendererSource('ships/breakwater/source'));
writeFileSync(join(out, 'scout.js'), modules.join('\n'));
const shared = join(root, 'src/renderer/settlement');
for (const file of ['layout', 'sequence', 'harbor', 'terrain', 'habitat', 'equipment', 'crane', 'workshop', 'worksite', 'city']) {
  copyFileSync(join(shared, file + '.js'), join(out, file + '.js'));
}
for (const file of ['index.html', 'style.css', 'history.js', 'planet.js', 'construction.js', 'atlas.js', 'view.js', 'controls.js']) {
  copyFileSync(join(here, file), join(out, file));
}
console.log('Open', join(out, 'index.html'));
