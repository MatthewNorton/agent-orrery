'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { scriptTags } = require('../scripts/lib/script-tags.js');

const ROOT = path.join(__dirname, '..');
const load = () => import(pathToFileURL(path.join(ROOT, 'scripts', 'build-web-demo.mjs')).href);
const PAGE_HTML = fs.readFileSync(path.join(ROOT, 'src', 'renderer', 'index.html'), 'utf8');

test('the site copies the renderer, the Babylon bundles, the skies, the hulls and the demo files', async () => {
  const { planDemoSite } = await load();
  const plan = planDemoSite(ROOT);
  const to = new Set(plan.map((f) => f.to));
  assert.equal(to.size, plan.length, 'no file is copied twice');
  for (const f of plan) assert.ok(fs.existsSync(path.join(ROOT, f.from)), f.from);
  for (const src of scriptTags(PAGE_HTML)) {
    const rel = src.startsWith('../../') ? src.slice(6) : 'src/renderer/' + src;
    assert.ok(to.has(rel), 'the page loads ' + rel);
  }
  for (const name of ['babylonjs', 'babylonjs-gui', 'babylonjs-loaders']) assert.ok(to.has(`node_modules/${name}/license.md`), name);
  assert.ok(to.has('LICENSE') && to.has('NOTICE'));
  assert.ok(to.has('src/renderer/fonts/Archivo-OFL.txt'));
  assert.ok(to.has('src/renderer/worlds/worker.js'));
  assert.ok(to.has('src/renderer/fonts/Archivo-Variable.woff2'));
  const skies = JSON.parse(fs.readFileSync(path.join(ROOT, 'assets', 'skies', 'manifest.json'), 'utf8'));
  for (const look of Object.keys(skies.looks)) {
    for (const size of skies.sizes) for (const face of skies.faces) assert.ok(to.has(`assets/skies/${look}/${size}/${face}.webp`));
  }
  const ships = JSON.parse(fs.readFileSync(path.join(ROOT, 'assets', 'ships', 'manifest.json'), 'utf8'));
  const families = new Set(Object.values(ships.providerFamilies));
  for (const hull of ships.hulls) assert.equal(to.has('assets/ships/' + hull.file), families.has(hull.family), hull.file);
  assert.ok(to.has('assets/skyboxes/skybox-001.png'), 'the universe backdrop');
  for (const id of ['001', '002', '003']) assert.ok(to.has(`assets/asteroids/asteroid-${id}-normal.png`));
  for (const name of ['bridge.js', 'demo.css', 'feed.json']) assert.ok(to.has('src/renderer/demo/' + name));
  assert.ok(!to.has('src/renderer/tsconfig.json'));
  assert.ok(!to.has('src/renderer/index.html'), 'the page is written, not copied');
  assert.ok(![...to].some((rel) => rel.startsWith('assets/planets/') ||
    (rel.startsWith('assets/skyboxes/') && rel !== 'assets/skyboxes/skybox-001.png')));
});

test('the site stays under the GitHub Pages size limit', async () => {
  const { planDemoSite, MAX_SITE_BYTES } = await load();
  const total = planDemoSite(ROOT).reduce((n, f) => n + fs.statSync(path.join(ROOT, f.from)).size, 0);
  assert.ok(total < MAX_SITE_BYTES, `${total} bytes`);
});

test('the demo page loads the stand-in bridge before every app script and keeps the CSP', async () => {
  const { demoPage, REPOSITORY_URL } = await load();
  const page = demoPage(PAGE_HTML);
  const tags = scriptTags(page);
  assert.equal(tags[0], 'demo/bridge.js');
  assert.deepEqual(tags.slice(1), scriptTags(PAGE_HTML));
  const csp = (html) => /<meta http-equiv="Content-Security-Policy"[^>]*>/.exec(html)[0];
  assert.equal(csp(page), csp(PAGE_HTML));
  assert.match(page, /<link rel="stylesheet" href="demo\/demo.css" \/>\n<\/head>/);
  assert.match(page, /<span class="brand-badge">DEMO<\/span><span class="demo-note" role="note"><span class="demo-note-text">Made-up projects and agents/);
  assert.ok(page.includes(`href="${REPOSITORY_URL}"`));
});

test('the demo page refuses a page it no longer recognises', async () => {
  const { demoPage } = await load();
  assert.throws(() => demoPage(PAGE_HTML.replace('<span class="brand-badge">MULTI-PROVIDER</span>', '')), /exactly one/);
  assert.throws(() => demoPage(PAGE_HTML.replace('</head>', '</head></head>')), /exactly one/);
});

test('the site root sends the browser to the page by a relative link', async () => {
  const { redirectPage, PAGE } = await load();
  const html = redirectPage();
  assert.ok(html.includes(`content="0; url=${PAGE}"`));
  assert.ok(!html.includes('href="/'), 'no root-relative link: the site lives under a sub-path');
});

test('siteLeaks reports a home folder in a text file and passes binaries by', async (t) => {
  const { siteLeaks } = await load();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'web-demo-leaks-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const home = ['C:', 'Users', 'realperson', 'x'].join('\\');
  fs.writeFileSync(path.join(dir, 'a.json'), JSON.stringify({ path: home }));
  fs.writeFileSync(path.join(dir, 'b.png'), home);
  const files = ['a.json', 'b.png'].map((rel) => ({ rel, bytes: 1 }));
  const found = siteLeaks(dir, files);
  assert.equal(found.length, 1);
  assert.equal(found[0].file, 'a.json');
});

test('the build empties only a folder that is absent, empty or a site it built before', async (t) => {
  const { buildDemoSite, replaceable } = await load();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orrery-demo-out-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  assert.equal(replaceable(path.join(dir, 'absent')), true);
  assert.equal(replaceable(dir), true, 'empty');
  const kept = path.join(dir, 'notes.txt');
  fs.writeFileSync(kept, 'someone\'s file');
  assert.equal(replaceable(dir), false);
  assert.throws(() => buildDemoSite({ out: dir }), /refusing to empty/);
  assert.throws(() => buildDemoSite({ out: ROOT }), /refusing to empty/);
  assert.equal(fs.readFileSync(kept, 'utf8'), 'someone\'s file');
  fs.writeFileSync(path.join(dir, '.nojekyll'), '');
  assert.equal(replaceable(dir), false, 'the marker alone is not a site');
  fs.mkdirSync(path.join(dir, 'src', 'renderer', 'demo'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'src', 'renderer', 'demo', 'bridge.js'), '');
  assert.equal(replaceable(dir), true);
  assert.throws(() => replaceable(kept), /ENOTDIR/);
});
