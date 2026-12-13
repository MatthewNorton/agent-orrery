// @ts-check
// What turns camera travel (app/travel.js) on or off, or ends one from outside the views: Settings ›
// Graphics › Camera travel, Esc, a lost graphics context, and the test runs' hold.
'use strict';

(function () {
  const AUR = window.AUR;
  const A = AUR.app;
  if (!A) throw new Error('app/state.js must load before app/travel-controls.js');
  const S = A.state, C = A.const;

  /** Whether a route asked for now travels: as Settings says, and never under agent focus or the test runs' hold. */
  A.travelOn = () => !S.travel.testHold && !S.agentFocus.shipId && !S.agentFocus.pendingShipId &&
    (S.travel.mode === 'always' || (S.travel.mode === 'system' && !AUR.reducedMotion()));

  /** For the harness's test runs (kit/SPEC.md §8): cuts for the page's life, whatever the setting. */
  A.holdTravel = function holdTravel() {
    S.travel.testHold = true;
    A.endTravel();
    A.dropTravelStreak();
  };

  /** Disposes the streak kept (keepStreak in app/travel.js), which no travel uses once the graphics tier changes or travel is turned off. */
  A.dropTravelStreak = function dropTravelStreak() {
    const kept = S.travel.streak;
    S.travel.streak = null;
    if (kept) kept.pass.dispose();
  };

  /**
   * Whether Esc is for what is open over the view (Settings, the Go to palette, the panels menu, the
   * directory) or for a focused text field with text, which app/keys.js leaves Esc to as well.
   * @param {EventTarget | null} target
   */
  function escapeTaken(target) {
    if (S.projectSettings.open || S.projectSearch.els?.dialog?.open || S.projectDirectory.open) return true;
    if (document.getElementById('panels-menu')?.hidden === false) return true;
    return Boolean(window.AUR_SHORTCUTS.fieldText(target instanceof Element ? target : null));
  }

  A.wireTravel = function wireTravel() {
    const stored = AUR.storedJson(C.TRAVEL_STORAGE_KEY, null);
    if (C.TRAVEL_CHOICES.some((choice) => choice.key === stored)) S.travel.mode = stored;
    // Esc goes to what escapeTaken names first, then to a travel, and the Esc that ends one does
    // nothing else: this runs before every other key handler (the window, capturing) and stops it.
    window.addEventListener('keydown', (event) => {
      if (event.key !== 'Escape' || !S.travel.trip || AUR.composing(event) || escapeTaken(event.target)) return;
      event.preventDefault();
      event.stopPropagation();
      A.endTravel();
    }, true);
    S.engine.onContextLostObservable.add(() => A.endTravel());
    const group = document.getElementById('camera-travel');
    const value = document.getElementById('camera-travel-value');
    if (!group || !value) return;
    const pairs = C.TRAVEL_CHOICES.map((choice) => [group.appendChild(AUR.button('settings-locate', choice.label)), choice.key]);
    const press = AUR.choiceButtons(pairs, (key) => {
      S.travel.mode = key;
      AUR.storeJson(C.TRAVEL_STORAGE_KEY, key);
      if (!A.travelOn()) {
        A.endTravel();
        A.dropTravelStreak();
      }
      show();
    });
    const show = () => {
      press(S.travel.mode);
      value.textContent = C.TRAVEL_CHOICES.find((choice) => choice.key === S.travel.mode).label;
    };
    show();
  };
})();
