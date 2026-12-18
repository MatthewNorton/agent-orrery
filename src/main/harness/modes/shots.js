// @ts-check
'use strict';

const { app, ipcMain } = require('electron');
const fs = require('fs');
const path = require('path');
const { asarCheck } = require('../asar-check');

// --shots: cycle the three views, capture each to .shots/, then exit.
// Used for automated visual verification.
async function runShotMode(ctx, driver) {
  const { rendererEval, screenshotClick } = driver;
  const outDir = path.join(__dirname, '..', '..', '..', '..', '.shots');
  fs.mkdirSync(outDir, { recursive: true });
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const capture = async (name, settleMs) => {
    await wait(settleMs);
    const image = await ctx.win.webContents.capturePage();
    fs.writeFileSync(path.join(outDir, name + '.png'), image.toPNG());
    console.log('captured ' + name.replace(/^shot-/, '').replace(/-/g, ' '));
  };
  await wait(4000);
  let leftRailState = null;
  let shipLogState = null;
  for (const view of ['universe', 'system', 'planet']) {
    const ready = new Promise((resolve) => ipcMain.once('au:debug-ready', resolve));
    ctx.win.webContents.send('au:debug-view', view);
    await ready;
    await capture(`shot-${view}`, 1800);
    if (view === 'universe') {
      // One galaxy up close; the next view switch rebuilds the scene, so nothing needs restoring.
      const framed = await rendererEval(`(() => {
        const scene = BABYLON.EngineStore.LastCreatedScene;
        return Boolean(scene && scene.metadata && scene.metadata.frameGalaxy && scene.metadata.frameGalaxy());
      })()`);
      if (framed) await capture('shot-galaxy-close', 300);
    }
    if (view === 'planet') {
      // Test the planet drawer before switching to the split layout for its folding checks.
      await screenshotClick('.panel-nav-button[data-panel="planet"]');
      await capture('shot-planet-panel', 300);
      await rendererEval(`(() => {
        if (!document.querySelector('#planet-card.is-current-panel')?.offsetHeight) throw Error('Planet drawer did not open');
        document.getElementById('panels-menu-button').click();
        Array.from(document.querySelectorAll('#panels-menu button')).find(b => b.textContent.includes('Use split panels')).click();
      })()`);
      await wait(250);
      // Every left-rail module on screen folds to its header from its chevron, and unfolds again.
      const folded = await rendererEval(`(() => {
        const sections = Array.from(document.querySelectorAll('.rail--l .mod[data-module]:not(.hidden):not(.is-dismissed)'));
        // Summary can already be folded when arriving from icon navigation.
        for (const section of sections) {
          if (section.classList.contains('is-collapsed')) section.querySelector('.mod-h .mod-x')?.click();
        }
        for (const section of sections) section.querySelector('.mod-h .mod-x')?.click();
        const headerH = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--header-h'));
        return {
          modules: sections.map((section) => section.dataset.module),
          folded: sections.length > 0 && sections.every((section) => section.classList.contains('is-collapsed') &&
            Math.abs(section.getBoundingClientRect().height - headerH) <= 3),
        };
      })()`);
      await capture('shot-left-rail-folded', 220);
      const unfolded = await rendererEval(`(() => {
        for (const section of document.querySelectorAll('.rail--l .mod.is-collapsed')) {
          section.querySelector('.mod-h .mod-x')?.click();
        }
        return document.querySelectorAll('.rail--l .mod.is-collapsed').length === 0;
      })()`);
      // The top bar's panels button folds both rails at once, and opens them again.
      await rendererEval(`document.getElementById('panels-toggle').click()`);
      // The rails fold over --dur-collapse unless motion is reduced: measured once folded, or after
      // 2 s. Timers, not frames, so a hidden window still answers.
      const allFolded = await rendererEval(`new Promise((resolve) => {
        const rails = ['rail-left', 'sidebar'].map((id) => document.getElementById(id));
        const folded = () => {
          const title = document.getElementById('view-title').getBoundingClientRect();
          return rails.every((rail) => rail.classList.contains('is-collapsed') && rail.getBoundingClientRect().width < 80) &&
            title.left < 100;
        };
        const until = Date.now() + 2000;
        (function check() {
          if (folded() || Date.now() > until) resolve(folded());
          else setTimeout(check, 25);
        })();
      })`);
      await capture('shot-panels-folded', 220);
      await rendererEval(`document.getElementById('panels-toggle').click()`);
      const allOpen = await rendererEval(
        `['rail-left', 'sidebar'].every((id) => !document.getElementById(id).classList.contains('is-collapsed'))`);
      leftRailState = { ...folded, unfolded, allFolded, allOpen };
    }
    if (view === 'system') {
      // The ship's log opened (it starts folded), and its first planet line with a planet picked:
      // what a viewer sees, since each session's rows wait in its closed Timeline.
      await screenshotClick('.panel-nav-button[data-panel="log"]');
      await wait(250);
      const pressed = `'.log-row[aria-pressed="true"], .log-did-planet[aria-pressed="true"]'`;
      shipLogState = await rendererEval(`(() => {
        const panel = document.getElementById('log-panel');
        if (!panel?.offsetHeight || !panel.classList.contains('is-current-panel')) return { shown: false };
        const lines = Array.from(panel.querySelectorAll('.log-did-planet'));
        lines.find((line) => line.querySelector('.log-planet'))?.click();
        return {
          shown: true, open: !panel.classList.contains('is-collapsed'),
          sessions: panel.querySelectorAll('.log-session').length, rows: panel.querySelectorAll('.log-row').length,
          planetLines: lines.length, picked: panel.querySelectorAll(${pressed}).length,
          chips: Array.from(panel.querySelectorAll('.log-tools .chip')).map((chip) => [chip.textContent, chip.getAttribute('aria-pressed')]),
        };
      })()`);
      await capture('shot-system-log', 400);
      // As found, for the captures after this one: the line let go, the panel folded.
      await rendererEval(`(() => {
        const panel = document.getElementById('log-panel');
        if (!panel) return;
        panel.querySelector(${pressed})?.click();
        if (!panel.classList.contains('is-collapsed')) panel.querySelector('.mod-h .mod-x')?.click();
      })()`);
      const asteroidPreview = await rendererEval(`(() => {
        const scene = BABYLON.EngineStore.LastCreatedScene;
        const camera = scene && scene.activeCamera;
        if (!scene || !camera || !window.AUR) return false;
        for (const mesh of scene.meshes) mesh.setEnabled(false);
        const asteroid = AUR.createAsteroidMesh(scene, 'asteroid-visual-proof', 0xa57e10d, 1);
        const material = new BABYLON.StandardMaterial('asteroid-visual-proof-material', scene);
        AUR.applyAsteroidSurface(scene, material, 1);
        asteroid.material = material;
        asteroid.rotation.set(0.34, -0.62, 0.18);
        asteroid.setEnabled(true);
        const proofLight = new BABYLON.DirectionalLight(
          'asteroid-visual-proof-light', new BABYLON.Vector3(0.6, -0.45, 0.8), scene);
        proofLight.intensity = 2.4;
        camera.setTarget(BABYLON.Vector3.Zero());
        camera.lowerRadiusLimit = 1.8;
        camera.radius = 2.65;
        return true;
      })()`);
      if (asteroidPreview) {
        await capture('shot-asteroid', 650);
      }
    }
  }

  const directoryReady = new Promise((resolve) => ipcMain.once('au:debug-ready', resolve));
  ctx.win.webContents.send('au:debug-view', 'universe');
  await directoryReady;
  await wait(500);
  await screenshotClick('#command-rail-toggle');
  await wait(200);
  const compactRailState = await rendererEval(`(() => {
    const rail = document.getElementById('sidebar');
    return {
      compact: Boolean(rail && rail.classList.contains('is-collapsed')),
      compactButtons: document.querySelectorAll('.compact-rail-button').length,
    };
  })()`);
  await capture('shot-command-rail-compact', 350);
  const railStillCompact = await rendererEval(`(() => {
    const rail = document.getElementById('sidebar');
    return Boolean(rail && rail.classList.contains('is-collapsed'));
  })()`);
  if (railStillCompact) await screenshotClick('#command-rail-toggle');
  await wait(350);

  await screenshotClick('#project-directory-button');
  await wait(200);
  const directoryState = await rendererEval(`(() => {
    const panel = document.getElementById('project-directory');
    return {
      open: Boolean(panel && !panel.classList.contains('hidden')),
      projectCount: document.querySelectorAll('.project-directory-row').length,
      selectedCount: document.querySelectorAll('.project-directory-row.selected').length,
    };
  })()`);
  await capture('shot-projects', 350);
  await rendererEval(`(() => {
    const input = document.getElementById('project-directory-input');
    if (!input) return;
    input.value = 'agent-universe';
    input.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  await wait(250);
  const directorySearchState = await rendererEval(`(() => ({
    query: document.getElementById('project-directory-input')?.value || '',
    resultCount: document.querySelectorAll('.project-directory-row').length,
    resultNames: Array.from(document.querySelectorAll('.project-directory-name'))
      .map((element) => element.textContent),
  }))()`);
  await screenshotClick('#project-directory-close');
  const asar = await asarCheck();
  fs.writeFileSync(
    path.join(outDir, 'ux-state.json'),
    JSON.stringify({
      directory: directoryState,
      directorySearch: directorySearchState,
      commandRail: compactRailState,
      leftRail: leftRailState,
      shipLog: shipLogState,
      // What main.js sets before anything loads, as it stands at the end of the run, and what the
      // main process's fs then makes of a file named *.asar (grade.mjs M7).
      mainProcess: { noAsar: process.noAsar === true, asar },
    }, null, 2)
  );
  fs.writeFileSync(path.join(outDir, 'state.json'), JSON.stringify(ctx.tracker.snapshot(), null, 2));
  app.quit();
}

module.exports = { run: runShotMode };
