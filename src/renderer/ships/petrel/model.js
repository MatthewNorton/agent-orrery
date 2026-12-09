// @ts-check
// Petrel, bare as the Scout and fitted with its survey ring as the Workhorse and the Capital: what
// the app needs to know about the model that its converted source (source/, written by
// scripts/import-ship.mjs) does not say itself.
'use strict';

(function () {
  const AUR = window.AUR;
  const use = AUR.useShipModule;
  // Fin tips to nose along Z in the model's units, the middle of that span, and the survey ring's
  // diameter, the ringed ship's longest side.
  const LENGTH = 15.4;
  const MIDSHIP = 0.79;
  const RING_SPAN = 19;
  // The fleet is drawn to one scale, the Breakwater yard's (ships/breakwater/model.js), which parks
  // four Petrels on its berths at the size a Scout flies. The Workhorse is that Petrel with its
  // ring, and the Capital the ringed ship drawn larger by the step the fleet's hull files take there.
  const SCOUT = AUR.SCOUT_LENGTH;
  const WORKHORSE = SCOUT * RING_SPAN / LENGTH;
  const CAPITAL = WORKHORSE * 1.55 / 1.25;
  const LIGHT = AUR.shipModels.TRIM_LIGHT;
  const PANEL = AUR.shipModels.TRIM_PANEL;
  // The position lamps and the nozzle liners are lights in the ship color; the side inlets and
  // the wing ducts are wide, so they glow as lit panels; the hull's guide lamps take the color too.
  const TRIM = {
    'port position lamp': LIGHT, 'starboard position lamp': LIGHT, 'folded bronze nozzle liner': LIGHT,
    'burnt orange bay liner': PANEL, 'orange anodized return': PANEL, 'orange wing duct': PANEL,
    'pearl pressure hull': { lamps: '#f4ba76' },
  };
  // The survey ring's inspection rail is a row of lamps, so they take the color as well, and so do
  // the halos its map paints around them in a darker amber: lamps, halos and glow in the ship color.
  const RING_TRIM = { ...TRIM, 'amber inspection rail': { lamps: '#ffc074', halos: true } };

  // The registry its hull's maps carry (registry() in source/surfaces.js; a test holds the two
  // alike): "PT–04" over a spaced "PETREL", lettered across the spine. A ship's own hull in focus
  // mode reads its name and model there instead. The paint shades across the map and keeps one
  // shade down it; the surface finish is brushed in rows.
  const PLATE = {
    finish: 'pearl pressure hull',
    maps: {
      albedoTexture: { ink: '#252423', fill: 'down' },
      metallicTexture: { ink: 'rgb(255,147,4)', fill: 'across' },
    },
    frame: { at: [593, 711], turn: Math.PI / 2, mirror: true },
    lines: [
      { stock: 'PT–04', font: 'bold 35px Arial, sans-serif', y: 0, width: 116 },
      { stock: 'P E T R E L', font: '10px Consolas, monospace', y: 23, width: 104 },
    ],
  };

  // One function for every model finished under these reflections: a scene makes them once for all.
  const probe = (scene) => use('petrel/light-probe').createInspectionProbe(scene);

  /** Both ships come from the one build, the ring fitted or not. @param {boolean} ring */
  const petrel = (ring) => ({
    build(scene) {
      const ship = use('petrel/spacecraft').createPetrel(scene);
      if (ring) ship.setRing(true);
      return ship.root;
    },
    probe,
    plate: PLATE,
    nozzles() {
      const { DRIVE } = use('petrel/exhaust');
      return [-1, 1].map((side) => ({ position: [side * DRIVE.offset, DRIVE.y, DRIVE.lipZ], radius: 0.5 }));
    },
  });

  AUR.shipModels.register({
    id: 'petrel',
    replaces: [{ hull: 'aur-lance-interceptor-v3', size: SCOUT }],
    correction: { scale: 1 / LENGTH, offset: [0, 0, -MIDSHIP] },
    trim: TRIM,
    ...petrel(false),
  });
  // Ringed, its longest side is its ring.
  AUR.shipModels.register({
    id: 'petrel-ring',
    replaces: [{ hull: 'aur-bastion-corvette-v3', size: WORKHORSE }, { hull: 'aur-helix-destroyer-v3', size: CAPITAL }],
    correction: { scale: 1 / RING_SPAN, offset: [0, 0, -MIDSHIP] },
    trim: RING_TRIM,
    ...petrel(true),
  });
})();
