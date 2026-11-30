'use strict';

// The system view's focus part (src/renderer/scene/system/focus.js) on the real Babylon build: what
// focus mode shows of each ship. AUR.ships records the fades it is asked for: the hulls are its own.
const test = require('node:test');
const assert = require('node:assert/strict');
const BABYLON = require('babylonjs');
const { onNullScene } = require('../scripts/lib/ship-fingerprint.js');
const { loadUtilLayer, runRenderer } = require('./support/renderer-source');

function loadFocus(scene) {
  const window = { matchMedia: () => ({ matches: false }) };
  const AUR = loadUtilLayer(window, BABYLON);
  runRenderer('scene/common.js', { window, BABYLON });
  const fades = []; // [visibility, apart] per AUR.ships.fade
  AUR.ships = {
    fade(on, visibility, apart) {
      assert.equal(on, scene);
      fades.push([visibility, apart]);
    },
  };
  runRenderer('scene/system/focus.js', { window, BABYLON });
  // The system camera, with no canvas to take input from.
  const camera = Object.assign(new BABYLON.ArcRotateCamera('scam', 0, 1, 40, BABYLON.Vector3.Zero(), scene), {
    attachControl() {}, detachControl() {},
  });
  const view = { scene, canvas: {}, camera, ships: new Map(), outer: 20, shipFocus: null };
  Object.assign(view, AUR.sceneParts.system.focus(view));
  return { view, fades, AUR };
}

function hiddenTemplate(scene, size = 1) {
  const template = BABYLON.MeshBuilder.CreateBox('ship_template', { size }, scene);
  template.isVisible = false;
  return template;
}

// A hull as AUR.ships builds it under an asset root: a correction node holding a geometry-less
// copy of the model root and an instance of the provider's template. `writes` collects every
// visibility set on the instance.
function buildHull(scene, root, template, id) {
  const correction = new BABYLON.TransformNode('ship_correction_' + id, scene);
  correction.parent = root;
  const copy = new BABYLON.Mesh('ship_' + id + '___root__', scene);
  copy.parent = correction;
  const instance = template.createInstance('ship_' + id + '_hull');
  instance.parent = copy;
  const writes = [];
  Object.defineProperty(instance, 'visibility', { get: () => template.visibility, set: (value) => writes.push(value) });
  return { correction, instance, writes };
}

// A ship as the ships part records it: its hull (under its dart when `dart`, after the plume
// anchors the dart flew with when `anchorsFirst`) and a plume.
function addShip(scene, view, template, id, { dart = false, anchorsFirst = false } = {}) {
  const root = new BABYLON.Mesh('ship_asset_' + id, scene);
  root.metadata = { assetHullId: 'petrel', isShip: true, shipId: id };
  const hull = buildHull(scene, root, template, id);
  let mesh = root;
  if (dart) {
    mesh = BABYLON.MeshBuilder.CreateBox('s_shp_' + id, { size: 4 }, scene); // drawn by its hull now
    mesh.isVisible = false;
    mesh.metadata = { isShip: false, upgradedHullId: 'petrel' };
    if (anchorsFirst) new BABYLON.TransformNode('nz_' + id + '_0', scene).parent = mesh;
    root.parent = mesh;
  }
  const rec = {
    id, mesh, root, scale: 1, ...hull, plumes: [{ trail: new BABYLON.Mesh('t_' + id, scene) }],
    label: { isVisible: true }, suffix: { isVisible: false, text: '' },
  };
  view.ships.set(id, rec);
  return rec;
}

// A promotion as ship-assets-hulls.js makes it: a new hull under the same root, and the new id on
// the root and on the dart.
function swapHull(scene, rec, template, hullId) {
  const old = rec.correction;
  Object.assign(rec, buildHull(scene, rec.root, template, rec.id));
  old.dispose();
  rec.root.metadata = { ...rec.root.metadata, assetHullId: hullId };
  if (rec.mesh !== rec.root) rec.mesh.metadata = { ...rec.mesh.metadata, upgradedHullId: hullId };
}

const near = (actual, expected, message) => assert.ok(Math.abs(actual - expected) < 1e-6, `${message}: ${actual} vs ${expected}`);

// The visibility of every node of a ship that is not an instance: the dart, the asset root, the
// model root's copy and the plume.
const shown = (rec) => [...new Set([...rec.mesh.getChildMeshes(false), rec.mesh].filter((node) => !node.isAnInstance)
  .concat(rec.plumes.map((plume) => plume.trail)).map((node) => node.visibility))];

// AUR.ships fades every hull, those built later too, so focus mode asks it once per change of focus
// and fades only the meshes of a ship's own.
test('focus mode fades the other ships and hides the followed one from inside, and clearing restores every ship', () =>
  onNullScene(BABYLON, (scene) => {
    const { view, fades } = loadFocus(scene);
    const template = hiddenTemplate(scene);
    const recs = [addShip(scene, view, template, 'a'), addShip(scene, view, template, 'b', { dart: true }), addShip(scene, view, template, 'c')];
    recs[2].suffix.text = '· needs you';

    assert.equal(view.focusShip('a', { exterior: true }), true);
    assert.deepEqual(fades.splice(0), [[0.16, { shipId: 'a', visibility: 1 }]], 'outside: the followed hull in full, the others faded');
    assert.deepEqual(recs.map(shown), [[1], [0.16], [0.16]], 'the meshes of their own fade with them');
    assert.ok(recs.every((rec) => !rec.label.isVisible && !rec.suffix.isVisible), 'labels hidden');

    view.setShipFocus({ exterior: false });
    assert.deepEqual(fades.splice(0), [[0.16, { shipId: 'a', visibility: 0 }]], 'inside: the followed hull hidden');
    assert.deepEqual(shown(recs[0]), [0]);

    const built = addShip(scene, view, template, 'd'); // a ship that spawns during focus
    view.applyShipFocusVisual(built);
    assert.deepEqual([fades.length, shown(built)], [0, [0.16]], 'its hull is built faded; its meshes fade here');

    // Following another ship: app/agent-focus.js leaves focus and enters it again.
    view.clearShipFocus();
    assert.equal(view.focusShip('b', { exterior: true }), true);
    assert.deepEqual(fades.splice(0), [[1, undefined], [0.16, { shipId: 'b', visibility: 1 }]]);
    assert.deepEqual(recs.map(shown), [[0.16], [1], [0.16]]);
    const late = addShip(scene, view, template, 'e');
    view.applyShipFocusVisual(late);

    view.clearShipFocus();
    view.clearShipFocus();
    assert.deepEqual(fades.splice(0), [[1, undefined]], 'every hull restored, once');
    assert.deepEqual([...view.ships.values()].map(shown), [[1], [1], [1], [1], [1]], 'every ship restored, those built during focus too');
    assert.ok([...view.ships.values()].every((rec) => rec.label.isVisible), 'labels back');
    assert.deepEqual([...view.ships.values()].map((rec) => rec.suffix.isVisible), [false, false, true, false, false],
      'an attention suffix shows again when it has text');
    assert.deepEqual([...view.ships.values()].flatMap((rec) => rec.writes), [], 'no visibility is set on an instance');
    assert.equal(view.shipFocus, null);
  }));

// The chase camera stands back in proportion to the hull's diagonal (CHASE.distance in focus.js).
test('the chase camera measures a hull again when a promotion swaps it in place, and under a dart measures the hull, not its plume anchors', () =>
  onNullScene(BABYLON, (scene) => {
    const { view } = loadFocus(scene);
    const small = hiddenTemplate(scene);
    const back = (rec) => BABYLON.Vector3.Distance(scene.activeCamera.position, rec.mesh.getAbsolutePosition());

    const built = addShip(scene, view, small, 'a');
    view.focusShip('a', { exterior: true });
    const unit = back(built);
    swapHull(scene, built, hiddenTemplate(scene, 3), 'workhorse');
    view.updateShipFocusCamera(true, 0);
    near(back(built), unit * 3, 'a hull built in place, promoted to one three times the size');

    const upgraded = addShip(scene, view, small, 'b', { dart: true });
    view.clearShipFocus();
    view.focusShip('b', { exterior: true });
    near(back(upgraded), unit, 'a hull under its dart, as the same hull built in place');
    swapHull(scene, upgraded, hiddenTemplate(scene, 2), 'workhorse');
    view.updateShipFocusCamera(true, 0);
    near(back(upgraded), unit * 2, 'and promoted');

    // The dart's plumes hang on it until the frame after its hull arrives.
    const arrived = addShip(scene, view, small, 'c', { dart: true, anchorsFirst: true });
    view.clearShipFocus();
    view.focusShip('c', { exterior: true });
    near(back(arrived), unit, 'the hull, not the anchor before it');

    // Measured per mesh too: another mesh of the same hull id is measured again.
    const bigger = addShip(scene, view, hiddenTemplate(scene, 2), 'bigger', { dart: true });
    arrived.mesh = bigger.mesh;
    view.updateShipFocusCamera(true, 0);
    near(back(arrived), unit * 2, 'a mesh of its own');

    // A drone is a twentieth of that hull: the camera stands off by its span too, and the wheel
    // brings it nearer until the hull's own radius and the near plane stop it.
    const drone = addShip(scene, view, hiddenTemplate(scene, 0.05), 'drone');
    view.clearShipFocus();
    view.focusShip('drone', { exterior: true });
    near(back(drone), unit * 0.05, 'a small hull, by its own span');
    const wheel = (deltaY) => {
      view.orbitShipFocus({ type: BABYLON.PointerEventTypes.POINTERWHEEL, event: { deltaY } });
      view.updateShipFocusCamera(true, 0);
    };
    wheel(-5000);
    const nearest = Math.sqrt(3) * 0.05 / 2 + scene.activeCamera.minZ;
    near(back(drone), nearest, 'at its nearest, clear of the hull and the near plane');
    assert.ok(back(drone) < unit * 0.05, 'nearer than it started');
    // The wheel stopped where the camera did, so the first turn back out moves it.
    wheel(200);
    assert.ok(back(drone) > nearest * 1.1, 'a turn out moves the camera at once');

    // After a large hull, the drone's chase camera opens from its room at the drone's own
    // stand-off, on an eased frame as the app draws them, and the wheel is held to the drone's limit.
    const frame = () => view.updateShipFocusCamera(false, 1 / 60);
    view.clearShipFocus();
    view.focusShip('c', { exterior: true });
    view.clearShipFocus();
    view.focusShip('drone', { exterior: false });
    view.setShipFocus({ exterior: true });
    frame();
    near(back(drone), unit * 0.05, 'not easing in from the last hull\'s span');
    view.orbitShipFocus({ type: BABYLON.PointerEventTypes.POINTERWHEEL, event: { deltaY: -5000 } });
    frame();
    near(back(drone), nearest, 'at the drone\'s nearest');
    view.orbitShipFocus({ type: BABYLON.PointerEventTypes.POINTERWHEEL, event: { deltaY: 200 } });
    frame();
    assert.ok(back(drone) > nearest * 1.1, 'and a turn out moves the camera at once');
  }));

// Not the box the hull fills along the scene's axes at the heading it is first followed at, and
// not the size it is drawn at that frame: the ships part sizes each ship every frame (AUR.fitShip),
// to the pixel floor from the system camera and smaller through an activity flash.
test('the chase camera stands off by a hull\'s own span at its ship\'s scale, whatever its heading and the size it is drawn at', () =>
  onNullScene(BABYLON, (scene) => {
    const { view, AUR } = loadFocus(scene);
    const hull = hiddenTemplate(scene);
    const back = (rec) => BABYLON.Vector3.Distance(scene.activeCamera.position, rec.mesh.getAbsolutePosition());
    const followed = (id, dress = () => {}) => {
      const rec = addShip(scene, view, hull, id);
      dress(rec);
      view.clearShipFocus();
      view.focusShip(id, { exterior: true });
      return rec;
    };
    const unit = back(followed('a'));

    const turned = followed('turned', (rec) => {
      rec.mesh.rotation.y = Math.PI / 4;
      rec.scale = 2;
      rec.mesh.scaling.setAll(2);
    });
    near(back(turned), unit * 2, 'a hull turned an eighth of a circle, at twice the scale');

    const far = followed('far', (rec) => {
      rec.scale = 0.5;
      rec.mesh.scaling.setAll(0.5 * 8);
    });
    near(back(far), unit * 0.5, 'a ship drawn eight times its size from afar');
    far.mesh.scaling.setAll(0.5 * 0.4);
    view.updateShipFocusCamera(true, 0);
    near(back(far), unit * 0.5, 'and drawn smaller through a flash');

    // A hull that shows no geometry has no span to measure: the camera stands off as from a hull
    // about a Scout across, not one several times that. The unit hull is a cube one unit a side.
    const empty = followed('empty', (rec) => rec.correction.dispose());
    near(back(empty), unit / Math.sqrt(3) * 1.2 * AUR.SCOUT_LENGTH, 'a hull with nothing to measure');
  }));
