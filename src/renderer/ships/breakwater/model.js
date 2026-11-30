// @ts-check
// Breakwater, the drydock that flies the Flagship rank with four Petrels parked on its berths: what
// the app needs to know about the model that its converted source (source/, written by
// scripts/import-ship.mjs) does not say itself.
'use strict';

(function () {
  const AUR = window.AUR;
  const use = AUR.useShipModule;
  const petrel = AUR.shipModels.model('petrel');
  // Its axis is Y and its landing decks lie at Y = 0, so it flies deck up as a ship does, its north
  // berth as its nose. Across two opposite berths' beacons in the model's units, its longest side.
  const SPAN = 54.39;
  // The size the yard draws the Petrels on its berths at, in its own units.
  const { CUTTER_SCALE } = use('breakwater/layout');

  AUR.shipModels.register({
    id: 'breakwater',
    // Sized so a Petrel parked on a berth is as long as a Scout in flight: the yard is about seven
    // and a half Scouts across, as wide as the fleet showed its Flagship long.
    replaces: [{ hull: 'aur-ark-carrier-v3', size: SPAN * petrel.correction.scale * AUR.SCOUT_LENGTH / CUTTER_SCALE }],
    correction: { scale: 1 / SPAN, offset: [0, 0, 0] },
    // No plume carries the ship color, so the yard's lights do; its parked Petrels wear the trim
    // they fly in. The ochre finish is its rails, its conduit and its small fittings (hinges, mast
    // collars); rooms() in finishes.js paints the windows' lamps '#fff0bd'.
    trim: {
      ...petrel.trim,
      'Work lights': AUR.shipModels.TRIM_LIGHT,
      'Ochre conduit and rails': AUR.shipModels.TRIM_PANEL,
      'Inhabited pressure windows': { lamps: '#fff0bd', halos: true },
    },
    build: (scene) => use('breakwater/yard').createDrydock(scene).root,
    // The yard was finished under the probe its Petrels reflect.
    probe: petrel.probe,
    // A yard has no drive of its own: it trails no plume.
    nozzles: () => [],
  });
})();
