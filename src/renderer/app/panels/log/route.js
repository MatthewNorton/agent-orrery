// @ts-check
// A session's route on the system map, from the SHIP'S LOG (app/panels/log/panel.js): a button in the
// header of each session with a route (TrailSessionView `route`, main's words) draws it in the scene
// (the view's showRoute, scene/system/route.js) or takes it away. One route at a time, kept by its
// session: it survives a redraw of the log, follows its session's newer wordings (a `trail` event, a
// log read again), and goes with its session or with the system view.
'use strict';

/**
 * @import { TrailSessionView } from '../../../../types/trail'
 * @typedef {{ button: HTMLElement, note: HTMLElement }} RouteControl a session's route button and its line under the header
 */

(function () {
  const AUR = window.AUR;
  const A = AUR.app;
  if (!A) throw new Error('app/state.js must load before app/panels/log/route.js');
  const S = A.state;
  const ICON = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M2.5 12.5 L6.5 5 L10 10.5 L13.5 3.5"></path>' +
    '<circle cx="2.5" cy="12.5" r="1.7"></circle><circle cx="6.5" cy="5" r="1.7"></circle>' +
    '<circle cx="10" cy="10.5" r="1.7"></circle><circle cx="13.5" cy="3.5" r="1.7"></circle></svg>';

  /** @param {string} id */
  const sessionOf = (id) => (S.shipLog.trail ? S.shipLog.trail.sessions.find((session) => session.id === id) : null) || null;
  /** The id of the session whose route is shown, or null. */
  const shownId = () => (S.shipLog.route === null ? null : S.shipLog.route.session.id);

  /** What the line under the header says while the route shows. @param {TrailSessionView} session @param {number} drawn */
  function noteText(session, drawn) {
    const stops = session.route.stops.length, { earlier, cut } = session.route;
    if (stops && !drawn) {
      return `Nothing to draw: this session's ${stops === 1 ? 'stop is on a folder' : `${stops} stops are on folders`} the map does not show.`;
    }
    return `Route on the map: ${AUR.counted(stops, 'stop')}` +
      (drawn < stops ? `, ${stops - drawn} on planets not drawn` : '') +
      (earlier ? `; ${AUR.counted(earlier, 'earlier stop')} not shown` : '') +
      (cut ? '; the log did not keep all of it' : '');
  }

  /**
   * The button says which way it goes (no aria-pressed: the label carries the state, as the
   * panels' expand buttons do), and the line under the header shows only with the route.
   * @param {RouteControl} control @param {TrailSessionView} session
   */
  function paint(control, session) {
    const route = S.shipLog.route;
    const on = route !== null && route.session.id === session.id;
    const label = on ? 'Hide the route' : `Show the route of ${session.ship} on the map`;
    control.button.classList.toggle('is-on', on);
    control.button.setAttribute('aria-label', label);
    control.button.title = label;
    control.note.hidden = !on;
    control.note.textContent = on ? noteText(session, route.drawn) : '';
  }

  /** Paints the drawn control of a session, if its section is drawn. @param {string | null} id */
  function repaint(id) {
    const control = id === null ? null : S.shipLog.drawn?.get(id)?.route;
    const session = id === null ? null : sessionOf(id);
    if (control && session) paint(control, session);
  }

  /**
   * Draws a session's route in the scene, in its provider's tint, in place of any other. The view
   * says when a planet it drew later changes how many of the stops are drawn, and the line is said again.
   * @param {TrailSessionView} session
   */
  function show(session) {
    const id = session.id;
    /** @param {number} count */
    const redrawn = (count) => {
      if (shownId() !== id) return; // a route since taken away or replaced
      S.shipLog.route.drawn = count;
      repaint(id);
    };
    const drawn = S.activeView.showRoute(session.route.stops, AUR.providerMeta(session.provider).color, session.route.earlier + 1, redrawn);
    S.shipLog.route = { session, drawn };
  }

  /**
   * Whether two wordings of a session draw the same route: exactly what showRoute draws from
   * (scene/system/route.js): each stop's key and planet, the number of the first, and the tint.
   * Whether it is cut is not drawn: its line says so from the newer wording, with no redraw.
   * @param {TrailSessionView} a @param {TrailSessionView} b
   */
  function sameRoute(a, b) {
    const x = a.route.stops, y = b.route.stops;
    return a.provider === b.provider && a.route.earlier === b.route.earlier && x.length === y.length &&
      x.every((stop, i) => stop.key === y[i].key && stop.planet === y[i].planet);
  }

  function hide() {
    if (S.shipLog.route === null) return;
    S.shipLog.route = null;
    S.activeView.clearRoute();
  }

  /** Turns a session's route on (in place of the one shown), or this one off. @param {string} id */
  function toggle(id) {
    const before = shownId();
    const session = before === id ? null : sessionOf(id);
    if (session && session.route.stops.length) show(session);
    else hide();
    if (before !== null && before !== id) repaint(before);
    repaint(id);
  }

  /**
   * A session's route button and its line, for its section (app/panels/log/panel.js); null for a session
   * with no stop.
   * @param {TrailSessionView} session @returns {RouteControl | null}
   */
  A.shipLogRouteControl = function shipLogRouteControl(session) {
    if (!session.route.stops.length) return null;
    const button = AUR.button('mod-btn log-route', '', () => toggle(session.id));
    button.innerHTML = ICON;
    button.dataset.key = `${session.id}|route`; // a redraw gives it focus back (app/panels/log/panel.js drawSession)
    const control = { button, note: AUR.el('div', 'log-route-note') };
    paint(control, session);
    return control;
  };

  /**
   * After the log changes (app/panels/log/panel.js renderShipLog, folded or not): the route shown follows
   * its session's newer wording, drawn again only when what it draws from changed, and is taken
   * away when its session is gone or has no stop.
   */
  A.syncShipLogRoute = function syncShipLogRoute() {
    const route = S.shipLog.route;
    if (route === null) return;
    const id = route.session.id;
    const session = sessionOf(id);
    if (session === route.session) return;
    if (session && sameRoute(route.session, session)) route.session = session;
    else if (session && session.route.stops.length) show(session);
    else hide();
    repaint(id);
  };
})();
