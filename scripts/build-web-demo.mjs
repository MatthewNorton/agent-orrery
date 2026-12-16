#!/usr/bin/env node
// @ts-check
// Assembles the browser demo: one static folder that a plain web server (GitHub Pages) can serve.
//
// The folder keeps the repository's layout for everything the page loads, so no renderer path
// changes: the page is src/renderer/index.html, and the renderer's own `../../assets/...` and
// `../../node_modules/...` references resolve inside the folder. Into the renderer's copy go the
// demo's bridge, stylesheet and data feed (web-demo/), and index.html gets their tags, the
// demo notice and a demo badge. The site root redirects to the page.
//
// Usage: node scripts/build-web-demo.mjs [--out <folder>]     default output/web-demo (ignored by git)
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { scanText } from './leak-check.mjs';

const require = createRequire(import.meta.url);
const { scriptTags } = require('./lib/script-tags.js');
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const REPOSITORY_URL = 'https://github.com/MatthewNorton/agent-orrery';
export const PAGE = 'src/renderer/index.html';
/** "Published GitHub Pages sites may be no larger than 1 GB" (GitHub Pages limits, docs.github.com). */
export const MAX_SITE_BYTES = 1024 * 1024 * 1024;
/** Renderer files the page never loads: the type-check config and the status component's lab page. */
const RENDERER_SKIP = new Set(['tsconfig.json', 'components/project-vcs-status-lab.html']);
const DEMO_FILES = ['bridge.js', 'demo.css', 'feed.json'];
const TEXT = /\.(html|js|mjs|css|json|md|txt|svg)$/i;

/** Every file under `dir`, as paths relative to it with forward slashes. */
function filesUnder(dir) {
  const out = [];
  const walk = (rel) => {
    for (const entry of fs.readdirSync(path.join(dir, rel), { withFileTypes: true })) {
      const child = rel ? rel + '/' + entry.name : entry.name;
      if (entry.isDirectory()) walk(child);
      else if (entry.isFile()) out.push(child);
    }
  };
  walk('');
  return out.sort();
}

/**
 * Every file the site copies, as `{ from, to }` paths relative to the repository and the site.
 * @param {string} [root]
 */
export function planDemoSite(root = ROOT) {
  /** @type {{ from: string, to: string }[]} */
  const plan = [];
  const add = (rel) => plan.push({ from: rel, to: rel });
  add('LICENSE');
  add('NOTICE');
  for (const rel of filesUnder(path.join(root, 'src', 'renderer'))) {
    if (!RENDERER_SKIP.has(rel) && rel !== 'index.html') add('src/renderer/' + rel);
  }
  // The page's own script tags name the Babylon bundles it needs from node_modules; each goes
  // with its package's license.
  const html = fs.readFileSync(path.join(root, PAGE), 'utf8');
  const packages = new Set();
  for (const src of scriptTags(html)) {
    if (!src.startsWith('../../node_modules/')) continue;
    add(src.slice('../../'.length));
    packages.add(src.split('/')[3]);
  }
  for (const name of [...packages].sort()) {
    const license = fs.readdirSync(path.join(root, 'node_modules', name)).find((rel) => /^licen[cs]e(\.md|\.txt)?$/i.test(rel));
    if (license) add(`node_modules/${name}/${license}`);
  }
  // Every sky look and size (Settings switches them); the universe's backdrop, which is seed 0's
  // panorama (AUR.skyboxPath); the belt's three rocks (AUR.applyAsteroidSurface).
  for (const rel of filesUnder(path.join(root, 'assets', 'skies'))) add('assets/skies/' + rel);
  add('assets/skyboxes/skybox-001.png');
  for (const id of ['001', '002', '003']) {
    add(`assets/asteroids/asteroid-${id}.png`);
    add(`assets/asteroids/asteroid-${id}-normal.png`);
  }
  // Ships fly only the providers' families; the code-built models replace their hulls, so these
  // files load only if a model cannot be built.
  add('assets/ships/manifest.json');
  const manifest = JSON.parse(fs.readFileSync(path.join(root, 'assets', 'ships', 'manifest.json'), 'utf8'));
  const families = new Set(Object.values(manifest.providerFamilies));
  const hullFiles = new Set();
  for (const hull of manifest.hulls.filter((h) => families.has(h.family))) {
    hullFiles.add(hull.file);
    if (hull.lods && hull.lods.far) hullFiles.add(hull.lods.far);
  }
  for (const file of [...hullFiles].sort()) add('assets/ships/' + file);
  for (const name of DEMO_FILES) plan.push({ from: 'web-demo/' + name, to: 'src/renderer/demo/' + name });
  return plan;
}

/** Replaces `find` in `text` exactly once, or throws: the page changed under the demo. */
function replaceOnce(text, find, replacement) {
  const at = text.indexOf(find);
  if (at < 0 || text.indexOf(find, at + 1) >= 0) throw new Error(`index.html: expected exactly one ${JSON.stringify(find)}`);
  return text.slice(0, at) + replacement + text.slice(at + find.length);
}

/**
 * The app's page as the demo serves it: the stand-in bridge loads before any app script (each
 * reads window.AU once, when it loads), the demo stylesheet after the app's, the badge says DEMO
 * and a notice says what the page shows. The CSP and everything else stay as the app has them.
 * @param {string} html src/renderer/index.html
 */
export function demoPage(html) {
  const first = scriptTags(html)[0];
  let page = replaceOnce(html, `<script src="${first}"></script>`,
    `<script src="demo/bridge.js"></script>\n  <script src="${first}"></script>`);
  page = replaceOnce(page, '</head>', '  <link rel="stylesheet" href="demo/demo.css" />\n</head>');
  return replaceOnce(page, '<span class="brand-badge">MULTI-PROVIDER</span>',
    '<span class="brand-badge">DEMO</span><span class="demo-note" role="note">' +
    '<span class="demo-note-text">Made-up projects and agents, replayed in a loop</span>' +
    `<a href="${REPOSITORY_URL}" target="_blank" rel="noopener noreferrer">Source on GitHub</a></span>`);
}

/** The site root: sends the browser on to the page, relative, so any sub-path works. */
export function redirectPage() {
  return '<!doctype html>\n<html lang="en">\n<head>\n  <meta charset="utf-8" />\n' +
    `  <meta http-equiv="refresh" content="0; url=${PAGE}" />\n  <title>Agent Orrery demo</title>\n</head>\n` +
    `<body><p><a href="${PAGE}">Open the Agent Orrery demo</a></p></body>\n</html>\n`;
}

/**
 * Whether `out` may be emptied: it is not there, it is empty, or it is a site built here before.
 * @param {string} out
 */
export function replaceable(out) {
  let entries;
  try {
    entries = fs.readdirSync(out);
  } catch (error) {
    if (/** @type {NodeJS.ErrnoException} */ (error).code === 'ENOENT') return true;
    throw error;
  }
  return entries.length === 0 ||
    (entries.includes('.nojekyll') && fs.existsSync(path.join(out, 'src', 'renderer', 'demo', 'bridge.js')));
}

/**
 * Writes the site into `out` (emptied first, so only a folder `replaceable` passes) and returns
 * what it holds.
 * @param {{ root?: string, out: string }} options
 */
export function buildDemoSite({ root = ROOT, out }) {
  const resolvedOut = path.resolve(out);
  if (resolvedOut === path.resolve(root) || !path.basename(resolvedOut) || !replaceable(resolvedOut)) {
    throw new Error(`refusing to empty ${resolvedOut}: it holds files and is not a demo site built before`);
  }
  const plan = planDemoSite(root);
  fs.rmSync(resolvedOut, { recursive: true, force: true });
  for (const { from, to } of plan) {
    const target = path.join(resolvedOut, to);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.copyFileSync(path.join(root, from), target);
  }
  fs.writeFileSync(path.join(resolvedOut, PAGE), demoPage(fs.readFileSync(path.join(root, PAGE), 'utf8')));
  fs.writeFileSync(path.join(resolvedOut, 'index.html'), redirectPage());
  fs.writeFileSync(path.join(resolvedOut, '.nojekyll'), ''); // Jekyll would drop node_modules/
  const files = filesUnder(resolvedOut).map((rel) => ({ rel, bytes: fs.statSync(path.join(resolvedOut, rel)).size }));
  return { out: resolvedOut, files, total: files.reduce((n, f) => n + f.bytes, 0) };
}

/** Leak-check's findings in the site's text files (scripts/leak-check.mjs scans only tracked files). */
export function siteLeaks(out, files) {
  return files.filter((f) => TEXT.test(f.rel))
    .flatMap((f) => scanText(fs.readFileSync(path.join(out, f.rel), 'utf8'), f.rel));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const at = process.argv.indexOf('--out');
  const out = at > 0 && process.argv[at + 1] ? process.argv[at + 1] : path.join(ROOT, 'output', 'web-demo');
  const site = buildDemoSite({ out });
  const mb = (n) => (n / 1048576).toFixed(1) + ' MB';
  const problems = siteLeaks(site.out, site.files).map((f) => `${f.file}:${f.line} ${f.rule} ${f.match}`);
  if (site.total > MAX_SITE_BYTES) problems.push(`the site is ${mb(site.total)}, over the Pages size limit`);
  console.log(`wrote ${site.out}: ${site.files.length} files, ${mb(site.total)}`);
  for (const f of [...site.files].sort((a, b) => b.bytes - a.bytes).slice(0, 8)) console.log(`  ${mb(f.bytes).padStart(9)}  ${f.rel}`);
  if (problems.length) {
    console.error(`FAIL\n  ${problems.join('\n  ')}`);
    process.exit(1);
  }
}
