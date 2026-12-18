# Agent Orrery — live app and renderer spec

The Electron main process passively watches Claude Code and Codex transcript
JSONL files plus explicitly configured metadata-only Signal directories, then
streams one normalized event vocabulary to three Babylon.js views over a
context-isolated bridge. An independent read-only replay source can reconstruct
that same vocabulary from bounded historical ranges. Passive observation does
not launch or own agent processes. Two explicit LIVE-only controls sit outside
that boundary: Open Terminal focuses the selected live agent's existing terminal
(Windows Terminal/classic console on Windows, Terminal.app on macOS). Only dormant
projects open a fresh shell; no agent is started by this action,
while the global IDEAS queue can assign a tagged goal to a trusted project and
start Codex for that exact task.

Gold samples (visual ground truth, in repo root):

- `3.universe-map-view.png` — universe map: project solar systems on a starfield
- `2.solar-system-view.png` — one project: sun, orbits, planets, asteroid belt, ships
- `1.planet-view.png` — one planet close-up with status panels

Frozen files: the **Frozen files** bullet in `AGENTS.md` is the one authoritative list. The main-process layout is described in
`.docs/architecture.md`.

## 1. Hard constraints

1. Plain JavaScript only: no `.ts` files (types are JSDoc, checked by `npm run typecheck`),
   no JSX, no bundler, no `npm install`.
2. Classic `<script>` tags only — **no ES modules** (`file://` module loading is
   blocked by CORS in Electron). Load order gives you globals; attach your own
   code to a single `window.AUR` namespace object.
3. Babylon is loaded from local UMD bundles (globals `BABYLON` and
   `BABYLON.GUI`). Script paths relative to `src/renderer/index.html`:
   - `../../node_modules/babylonjs/babylon.js`
   - `../../node_modules/babylonjs-gui/babylon.gui.min.js`
4. The renderer is fully offline. Zero network requests, no CDN, no fonts from
   the web. The two UI faces (Archivo, IBM Plex Mono; OFL) ship as WOFF2 under
   `src/renderer/fonts/` with their licences and are declared in
   `styles/tokens.css`; Babylon GUI labels keep the
   `system-ui, 'Segoe UI', sans-serif` stack until their width estimates are retuned.
5. `contextIsolation` is on. The ONLY way to reach the main process is
   `window.AU` (documented below). No `require`, no `process`.
6. New renderer files live flat in `src/renderer/` (the gates scan only the top level).
   Keep each file at about 300 lines, 400 at most; `grade-structure.mjs` fails any
   renderer file over 400. Growth means extracting a part or a helper.
7. One `BABYLON.Engine` for the whole app lifetime. Views may each build their
   own `BABYLON.Scene`; dispose the old scene on view switch.

## 2. Renderer files

Stylesheets live in `src/renderer/styles/`, one per concern (`tokens`, `base`, `modules`, `topbar`, `settings`,
`directory`, `rail`, `log`, `focus`, `focus-rooms`, `cards`, `surface`, `hud`, `navigation`, `history`), linked from `index.html`
in that order, each under the same 300–400 line guideline as the JS. Gates that grep
styling read every file in that folder.

`index.html` loads, in order: the three Babylon UMD bundles (core, GUI,
loaders), then:

| Layer | Files |
|---|---|
| Shared libraries | `util.js` (creates `window.AUR`; `fnv1a`/`mulberry32` copied from `src/main/shared/hash.js` so seeds agree), `util-scene.js` (Babylon helpers), `procedural-worlds.js` (world profiles: class, palette, hue, seed; asteroids), `worlds/` (kit 15: the pure map generator `noise.js` + `classes.js` + `maps.js`, run by `worker.js`, a worker file and not a page script; `textures.js`, the map service on `AUR.app.state.worldMaps`; `shaders.js`; `material.js`, a world's globe and shells; `sun.js`, the system sun's photosphere plugin and billboards), `ship-assets.js` + `ships/livery.js` (what a hull wears: its studio reflections and livery materials) + `ship-assets-hulls.js` + `ship-assets-api.js` (`AUR.ships`), `ships/` (ship models built in code: `modules.js`, the registry the converted modules load into; `models.js`, `AUR.shipModels`; `plate.js`, `AUR.shipPlate`, which letters a ship's own name and model on the stock plate of the hull it has apart in focus mode; one folder per model, `ships/petrel/` with its generated `source/` and the hand-written `model.js`), `polish-math.js`, `travel-math.js` (a camera travel's choreography), `galaxy-layout.js` and `galaxy-field.js` (pure UMD; the field is a galaxy's emission/dust atlas and the stars drawn from it), `search-core.js`, `components/project-vcs-status.js` |
| Views | `scene/common.js` (`AUR.sceneParts`), `scene/sky.js` (`AUR.addSky`, the system and planet views' baked sky), `scene/travel.js` (`AUR.travelRig`, a travel's camera and streak), then for each view in `scene/<view>/` (universe, system, planet) its parts before its `view.js` |
| App state | `app/state.js` — the only file that assigns `AUR.app` (`state`, `const`) |
| App modules | every other file in `app/`, `app/away/`, `app/project/`, `app/panels/` and `app/panels/log/`, in `index.html` order; the last of them is `app/route.js`, the routes (universe, system, planet, the back button, the debug views of §8) |
| Boot | `app/boot.js` — boot, event routing, view switching (`A.setView`) |

View contract: each `scene/<view>/view.js` registers
`AUR.views.<name> = (engine, data, ctx) => ({ scene, update(eventBatch), dispose() })`
where `ctx` provides `openSystem(projectId)`, `openPlanet(projectId, name, system?)`,
`shown(scene)` (the stream the app shows that scene in, `null` once another view has its place:
a view compares it around a call of its own that it awaits, and drops an answer that comes after
a change), the
shared `store`, the graphics `quality` tier, the `galaxyFields` cache and `worldMaps`, the generated
planet maps (`worlds/textures.js`: a view opens an epoch on its scene and requests maps in it; disposing the scene closes the epoch),
and the Settings `skyLook` and `orbitRings` (§4). The app builds every view through
`AUR.buildView` (`scene/common.js`): a factory that throws leaves no scene behind, since any scene it
had made is disposed before the error is passed on. What a view keeps outside its scene (an element
on the page, a timer) it ties to the scene's `onDisposeObservable`, so it goes with the scene
whether the build failed or the view was disposed; `AUR.disposeView` disposes the scene even when a
step before it throws. `A.setView` makes the route (`AUR.app.state.current`: the view, and the
project and planet its data names, `A.viewRoute` in `app/route.js`) the new view's only once the
view is built. A system or planet view that cannot be built falls back to the universe; a universe
that cannot be built leaves the view shown, and its route, as they were.
Views may also implement `resize`,
`setQuality`, `setSkyLook`, `setOrbitRings`, `setSearchMatches`, `setShipFocus`, `focusShip`, `shipFocusState`,
`travelAnchor(route)`, `setTravelFade(level)`, `setTravelPose(light, level)`, `markPlanet(key, bucket)`,
`markShip(id, name)`, `showRoute(stops, color, first, onDrawn)` and `clearRoute()`;
the app fills in a no-op default for any they leave out (`VIEW_DEFAULTS` in `app/boot.js`).
`markPlanet` is the system view's light for a SHIP'S LOG row (§4): it finds the planet by key as a
build does (`AUR.planetOfBuild`), keeps its label up (as hover does, and through hover) and pulses it
once; a null key, or a planet not drawn, takes the light back. It returns whether a planet is lit.
`markShip(id, name)` is the universe's and the system view's mark for a Fleet row's body (§4), one
helper for both (`AUR.shipMarker` in `scene/common.js`, given the view's framing as
`frameIf(mesh, fits)`): four corner brackets (2 px arms, 44 px across) around the ship on the view's GUI layer (`AUR.shipMark`, its numbers in
`AUR.SHIP_MARK`), with `name` in 13 px mono, dark
(`--space`), on a filled pill under them, in both views; the brackets and the pill take the ship's
provider tint (`AUR.shipTint`, as its Fleet glyph and its hull), so the pill is the only filled,
colored label on a map. Its lengths are CSS pixels: the GUI layer counts device pixels, so they are
multiplied by `devicePixelRatio`. The brackets and the pill sit above every other control on the
layer (`zIndex`); the universe's repository markers, page elements over the canvas that no control
can draw above, are hidden while the mark is up (`.universe-vcs-layer.under-ship-mark`), and in a
system the ship's own label and attention suffix are, so its name shows once; both come back
however the mark goes. It shows from the first frame the view's own camera draws, closes in from
eight times its size over 0.7 s with an ease-out, holds 5 s at full alpha and fades; under reduced
motion the brackets and the pill show at once at their size, hold still and go without the fade. Marking another ship moves it; a null id, the ship leaving, the system's
`focusShip` or the view's disposal takes it off. A ship the view's own camera does not put inside
the part of the map the chrome leaves clear (`AUR.chromeBounds`), 24 px in from its edges
(`AUR.meshInView`), brings back the view's opening framing at once, without animating the camera, before it
is marked, and the framing is kept only if the ship is then in that area: the whole map
(`frameCameraIf`, the fit a double-click on open space gives) on the universe, at the viewer's
angles and then at the opening ones, since the fit takes the galaxies' X as across the screen and a
turned map can stay cut off; in a system its opening
distance and tilt (`frameHomeIf`) at the opening angle, else turned so the ship stands beyond the sun,
before it, or to either side, the first that holds. A ship in view leaves the camera where the
viewer put it, and one no framing puts in view leaves it there too. It returns true once the ship
is marked, false where the view does not draw it, and where no framing puts it in view why:
`'covered'` when the last framing tried drew it inside a shown piece of the chrome (the top bar, a
rail or the timeline: `AUR.meshUnderChrome`), else `'away'`. Only true is read from a system's; the universe's other answers pick the toast (§4).
`showRoute` draws a SHIP'S LOG session's route (§4; `scene/system/route.js`), in place of any other:
a 2 px line (a strip of its own turned to the camera each frame, alpha 0.9, unlit, out of the glow
pass) in `color` through the planets of its `stops` (`{ key, planet }`, found as `markPlanet` finds
one) in order. Each leg is a quadratic curve sampled at 16 points; where the straight leg would come
within `sunDia × 0.75 + 1.5` of the sun, its control point is pushed out from the sun so the curve
keeps that far away, and a leg wide of the sun stays straight. Its points follow the planets' centers
each frame after they orbit: the route's code makes nothing per frame (preallocated arrays, written
straight into the strip's vertex buffer with `updateDirectly`, so the mesh's geometry is not marked
updated and its vertex arrays and material are not prepared again), and a badge's offset is written
only when it moves a whole pixel; Babylon GUI still places each linked badge every frame, as it does
the planets' labels. GreasedLine is not used: moving its points means `setPoints`, which builds its
buffers again each call. Beside each planet, on the side away from the sun on screen and clear of
its disc (measured in the GUI layer's pixels, the display's), a badge (Babylon GUI, linked to the
planet, shown once the GUI has measured it): a filled rectangle in `color` with dark numerals (13
CSS px, mono, medium) giving the numbers of its stops, the first numbered `first` (`1 · 4` for a planet
visited twice, up to three in full, past that the first, the last and how many: `1 – 29 ×15`; stop
1 is numbered as any other and never called the start, since the log cannot tell whether it saw a
session from its start), and under it the planet's name (13 CSS px); both made with `AUR.label`, as the scene's
labels are, the name with their outline, and no part of it takes the pointer. It is left out while the
planet's own label is up (hover, the heaviest planets). Unlike the scene's labels, whose sizes are
GUI pixels, the badge (text, padding, gap) is sized in CSS pixels on any display: scaled by the GUI
layer's pixels to a CSS pixel. The view's own planet labels, hover and `markPlanet` are not changed. A stop whose planet is
not drawn is skipped and keeps its number; when the view draws a planet later (a build started it,
live or in playback), the route is planned again, drawn again if its path changed, and `onDrawn`
is told the new count. A route of fewer than two drawn stops has badges and no line. Nothing of it
animates; on a camera travel out of the view its line fades with the badges (`setTravelFade`). It
returns how many stops are drawn. What it draws from is each stop's key and planet, `first` and
`color`; the panel compares these to know whether to draw again. `clearRoute` takes it
away; disposing the view does too (the badges with the GUI layer, the strip with the scene).
Camera travel (`app/travel.js`, its setting, Esc and the test runs' hold in `app/travel-controls.js`,
`travel-math.js`, `scene/travel.js`): the routes the viewer asks
for (a click in a view, Back and Backspace, the Go to palette, a project link) fly a camera of
the travel's own at an object both views draw, and hand it from one scene to the next at the same
size, place and speed: the universe's glyph sun and the system's sun, or a system's planet on its
orbit and the planet view's globe. Each view names that object in `travelAnchor(route)`. The view
left is asked about the route the travel goes to twice, when the route is asked for and when the
new view is booked, and gives the same answer both times; the new view is asked once, at booking,
about the route the travel comes from. A route either view answers with `null` (a planet to the
universe or to another system) gets the cut it always had. A travel flies in (`TIMING.in` in
`travel-math.js`) when the new view's answer says it is the object's close-up, and out otherwise,
however far either camera stands. A world lit in both views is seen at the same heading from its
light in each: flying in, the camera turns on the way to the new view's heading and pitch, and at
the swap the travel turns the new globe about its own axis (its `rotation.y`) to show the camera
the face the old one showed. At the swap the close-up is posed as the other view shows the object
(`setTravelPose`): untilted, and lit from the same direction. It takes that pose over the
departure when it is the view left, and eases back to its own over the arrival when it is the new
view. To travel, a view needs:
- an `ArcRotateCamera` as its scene's active camera, holding its rest framing. It never moves
  during a travel, and it is the scene's camera again, with the pointer, once the travel ends;
- per-frame code that reads `scene.activeCamera`, not its own camera, for what is drawn (the
  travel's camera has the scene meanwhile; `AUR.travelDraws(scene)` in `scene/common.js` says
  whether it does, as `AUR.travelRig` marks its camera);
- `travelAnchor(route)`: `null`, or `{ mesh, light, closeUp }`. `mesh` is a sphere whose
  parents are each scaled the same on every axis; its radius is its bounding box's half size times
  its largest world scale, read at booking. `light` is, for a lit world, where its light stands at
  rest (as the view gives it to the world's `setSun`), in a vector of the answer's own, and absent
  for a sun; the streak's veil closes nearer an object with a light than one without (`HALO` in
  `travel-math.js`). `closeUp` is true from the view that is the object's close-up: the system for
  its sun, the planet view for its globe. An answer changes nothing a view shows: asked about a
  route that then cuts, its object goes on growing in and pulsing. While a travel's camera has the
  scene, the object a view was last asked about is at its full size: the universe grows its glyph in
  at once, and the system holds the planet at its full size, without its pulse. An answer may set
  the object's scale to the one its radius is read at, which the view's next frame sets back unless
  a travel's camera has the scene. A view relies neither on its object's
  `rotation.y` nor on its own camera's being the scene's while a travel is under way;
- `setTravelFade(level)`, which fades what it draws over the scene: from 0 at rest to 1 at full
  speed, and back to 0 by the travel's last frame, as the streak is (after the swap both go over
  the travel's last `STREAK.fade` seconds, `ending` in `travel-math.js`), so nothing steps as the
  view's own camera takes the scene back; 0 again then. A booked view is set to 1, so what
  it draws over the scene waits for the swap. The universe also hides its repository
  markers while a travel's camera has the scene and fades them back in once its own camera has it,
  and lays its labels out at its own camera's framing throughout, so they fade in where they stay.
  A system flying at one of its planets dims its sun's photosphere, corona and glow with the same
  level, as the planet view draws none of them, and draws them whole again at rest;
- `setTravelPose(light, level)`, for a close-up posed unlike the other view: at `level` 1 it
  is posed as that view shows the object, lit from `light` (a unit vector in its own scene: the other view's
  light turned by the travel's turn in heading), and at 0 it is at rest again (`light` is then
  `null`). The planet view untilts its globe and moves its sun, which the globe's shells and rings
  and its moons share, and its key light with it.

A view's readiness hold lifts once a travel's camera has its scene: the planet view then shows the
widest map cached, and the sharper ones as they come, as a cut does, without waiting for its detail
map. The planet card goes down as a travel is booked, not at the click: it stays up while a travel
waits for its view, also when that wait lapses and the route then cuts. `A.setView` draws the chrome
as it books the travel, and `A.endTravel` draws the card again once the travel is over.

Nothing moves until the next view is built, drawn and ready. The view shown keeps its camera, and
the picture stays still, while the route's data comes. `A.setView(name, data, trip)` then builds
the view and makes it the active view, so events reach it. The new view is drawn under the view
shown (`A.drawFrame` in `app/boot.js`) until it is ready to draw: its textures loaded (the sky
among them), its streak and visible meshes compiled; the check compiles what it asks about. The
travel's clock starts when it is ready, or, once it has been drawn, 0.6 s of wall-clock time after
it was built (`START_BY` in `travel-math.js`), ready or not. The swap waits for it to be ready,
1 s at most, and a mesh added before the swap is drawn under again until it is compiled. A
travel whose clock has not started 1.2 s after the click ends where it stands, and the view opens
as a cut (once its data comes, if it has not). One whose clock has started ends once none of its
frames has run for 1.2 s. The view left stays on screen until the
travel's swap and is disposed in the task after the travel ends, or, when a route or agent focus
ends the travel to build a view of its own, before that view is built (`A.endTravel(true)`; as at
any view switch, a scene whose environment texture is still decoding goes once it is ready, 4 s at
most): two
scenes are alive from the moment the next view is built until then (§9).

Boot's first view, a rebuilt route, a fallback and the views of §8 cut as before. So does a travel
that Settings, agent focus or a test run turns off. Every route ends a travel under way that is not
its own (`A.beginRoute` in `app/route.js`), and agent focus ends one before it takes the system's
camera. Each of these ends the travel at once: Esc (which then does nothing else: the travel's key
handler runs first and stops it) unless Settings, the Go to palette, the panels menu or the
directory is open or a text field with text has focus, which take that Esc first and leave the
travel going; a second navigation, a rebuilt route, a lost
WebGL context, the old scene's disposal, and an error in a travel's frame. Then the view shown is
at rest and one scene is left. A travel that throws as it starts or books its view is logged, and
the route still opens, as a cut.
Agent focus (`focusShip(id, settings)`, `setShipFocus(settings)`) takes `{ vantage, exterior }`:
`exterior` (the default environment, a chase camera outside the hull that stands off by the hull's
own span; a left drag orbits it and the wheel zooms, as in the system view, and a chosen vantage or
environment re-seats it) or one of the first-person rooms, each a `camera: 'room'` entry in
`C.AGENT_FOCUS_ENVIRONMENTS`. The overlay never takes the pointer itself (its button groups do):
the scene gets it, and the view spends it on the chase camera's orbit or, in a room, ignores it.
Three more members are optional and have no default: the `planetData` field, read through
`A.activePlanetData()`, and the `systemData` field and `clearShipFocus()` method, which
`app/agent-focus.js` checks for before using them. The system view carries `systemData`, its
system as it stands, and hands it to a planet it opens.

## 3. The `window.AU` bridge (matches `src/preload.js`)

`src/types/contract.d.ts` (with `calls.d.ts`, which it exports again) is the type-checked version of
this section; where they differ, it wins.

The ship's log (`src/main/trail/`, `src/types/trail.d.ts`) is recorded in the main process. At
recording level 1, the default, it holds signals only (times, kinds, project-relative file names,
counts per status, ship names and models, session and project ids); at level 2, which the user
turns on in Settings (`AU.trailSettings`, below), also each Claude Code session's title, the
newest `custom-title` record of its transcript or else `ai-title`, as one plain line of at most 120
characters (Codex transcripts carry no session title). It holds only what the live Tracker saw,
never history playback. What
a project id spells, and what a project at or above the home folder keeps of its edits: the top of
`src/types/trail.d.ts`. The app keeps it in a file per UTC day in userData `trail/` (test modes keep
it in memory): the newest 180 days with crumbs, 40,000 crumbs at most. The renderer gets it only
in words (`src/main/trail/words.js`): a getSystem answer's `trail`, and LIVE `trail` events
(below). A `trail` event names its project by the id the window already holds for every project;
no session id crosses (a session is named by a hash), and no file's absolute path (a file is
relative to its project, and not named under the home-folder rule). An outside string (a ship,
model, drone, file or folder name, a session's title) is one plain line with a cap (`plainLine` in
`src/main/shared/values.js`: tabs and line breaks are a space; other control characters, format
characters such as bidi marks, and the line and paragraph separators go).

```js
AU.snapshot()  -> Promise<{ projects: Project[], ships: Ship[], feed: FeedEntry[],
                            eventSequence: number, streamEpoch: number,
                            playback: PlaybackStatus,
                            buildHistogram?: { day: number, bins: number[] },  // LIVE: builds per half hour today
                            warnings?: string[] }>  // LIVE: problems this run (format drift, providers.json, the ship's log)
AU.getSystem(projectId)          -> Promise<SystemData | null>
AU.getPlanet(projectId, name)    -> Promise<PlanetData | null>
AU.openProject(projectId)        -> Promise<string> // shows the folder in the file manager
                                   // (shell.showItemInFolder: Explorer, Finder, on Linux the desktop's
                                   // file manager), selected in the folder that holds it where the file
                                   // manager can; the project folder itself is never opened, so one
                                   // macOS takes as a package (.app and the like) is shown, not run.
                                   // On Linux, when neither a file manager nor the desktop portal
                                   // answers, Electron falls back to xdg-open on a folder above it: in
                                   // Electron 45 the folder two levels up (OpenParentFolderFallback in
                                   // its platform_util_linux.cc). That fallback is taken from
                                   // Electron's source, not its documentation. Resolves '',
                                   // shown or refused. Main hands the shell only a path spelled local
                                   // whose lstat walk (each link read and its target checked) ends at
                                   // a folder at the time of the click: never a file
AU.openExternal(url)             -> Promise          // only https://github.com/<owner>/<repo>
AU.openTerminal(targetId)        -> Promise<{ok:Boolean, code?:String}>
                                   // LIVE-only project or ship ID (win32/darwin)
AU.onEvents(cb)                  // cb(eventBatch: Event[], {streamEpoch, mode})
AU.replay({ action, ts?, speed? }) -> Promise<{playback, streamEpoch, snapshot?}>
AU.onReplayState(cb)             // bounded playback progress/status updates
AU.onProjectVcsStatusChanged(cb) // cb(status, {streamEpoch, mode}) — LIVE only
AU.onDebugView(cb)               // cb('universe'|'system'|'planet') — shots mode
AU.debugReady()                  // call after requested view has rendered a frame

// Per-project GOALS.md checklist (TASKS panel), LIVE only
AU.tasksGet(projectId)                 -> Promise<{exists, path, items} | null>
AU.taskAdd(projectId, text)            -> Promise<{ok, items}>
AU.taskSetDone(projectId, request)     -> Promise<{ok, items}>
AU.taskRemove(projectId, request)      -> Promise<{ok, items}>
AU.onTasksChanged(cb)                  // cb({projectId, taskId, phase})

// Global IDEAS queue; assign/retry start Codex on a tagged GOALS.md item
AU.rootTasksGet()                      -> Promise<{items}>
AU.rootTaskCreate(text)                -> Promise<{ok, …} | {ok:false, code}>
AU.rootTaskRemove(taskId)              -> Promise<…>
AU.rootTaskAssign(taskId, projectId)   -> Promise<…>
AU.rootTaskRetry(taskId)               -> Promise<…>
AU.onRootTasksChanged(cb)              // cb({taskId, phase})

// Moved-project recovery (settings dialog), LIVE only
AU.projectPathsScan()                  -> Promise<{ok, root, matches, truncated, …}>
AU.projectPathLocate(projectId)        -> Promise<…>   // a folder main does not read (a refused
                                                       // spelling or link target, or a real path that
                                                       // is no local folder), or a file, answers
                                                       // INVALID; a missing folder, one under a folder
                                                       // it cannot read, or one realpath cannot read,
                                                       // answers NOT_FOUND; one another project holds
                                                       // answers IN_USE, one a backup gave and nothing
                                                       // confirmed (Universe backup below) by its
                                                       // spelling in any letter case, so such a holder
                                                       // spelled through a link is not caught: its
                                                       // folder is not looked at
AU.projectPathApply(projectId, token)  -> Promise<…>   // token from scan/locate; its folder answers
                                                       // INVALID or NOT_FOUND as for locate
   // A folder chosen through a link (a junction, a symlink) is kept by its real path, and the
   // path it was chosen through leads to the project too: agents working through the link join
   // it. The same holds for projectAdd.

// Forgetting a project (settings dialog, system-view project card), LIVE only
AU.projectForget(projectId)            -> Promise<{ok, canceled, playback, streamEpoch, snapshot}
                                                  | {ok:false, code}>
   // main confirms with a native dialog; refused with ACTIVE while a ship is in the project.
   // Success starts a new LIVE stream epoch: the renderer reseeds from `snapshot` and rebuilds
   // its route (no project-removed event exists). The project is recorded as forgotten in
   // universe-state.json and stays off the map while its transcripts only hold older work;
   // newer activity brings it back as a new system. History playback still shows it.
AU.projectForgetMany(projectIds)       -> Promise<{ok, canceled, forgotten, skipped, playback,
                                                   streamEpoch, snapshot} | {ok:false, code}>
   // The settings dialog's Forget selected: missing projects only, at most 10,000 ids. Main
   // confirms once (naming up to ten, one per line, and counting the rest), then looks again
   // at only the projects it asked about and forgets those still missing, with no ship, in one
   // save of universe-state.json; a project that became forgettable while the dialog was open
   // is not forgotten. `skipped` lists {projectId, code} for each project that is gone (NOT_FOUND), not
   // missing (NOT_MISSING) or has a ship (ACTIVE), before the dialog or after it. With none left
   // nothing is forgotten: {ok:true, canceled:false, forgotten:0, skipped} and the stream goes
   // on (with none before the dialog, nothing is asked). Otherwise success restarts the stream
   // as projectForget does.

// Adding project folders (settings dialog), LIVE only
AU.projectAdd()                        -> Promise<{ok, canceled, added: Project[],
                                                   skipped: {path, name, code}[],
                                                   joined: {projectId, name}[]} | {ok:false, code}>
   // Main opens a multi-select folder picker; the renderer names no path. More than 256 folders
   // fail with TOO_MANY. The folders are added in one save of universe-state.json, each by its
   // real path; a failed save adds none (FAILED). A folder no project has yet is a new project
   // with no builds, shown by a project-added event. Each folder is skipped with the code
   // projectPathLocate would answer for it (INVALID, NOT_FOUND, or IN_USE for one a project on
   // the map has, an unconfirmed one by its spelling in any letter case), or FAILED for any
   // other failure; `name` is the folder's own name. Adding a folder confirms it, as Locate
   // does, for the project that takes it. A forgotten project's folder brings it back as a new
   // system under its old id. A project on the map with no folder that Claude Code's folder name
   // for the path names (an old Claude project; paths that differ only in characters other than
   // letters and digits share that name) takes the folder and keeps its builds: announced by
   // project-updated, listed in `added` under the folder's name and in `joined` under the name
   // it went by before, which the status line shows. Each takes the id agents working there
   // later resolve to, so they join the same system.

// The SHIP'S LOG's Export .md (system view), LIVE and history
AU.trailExport(projectId)              -> Promise<{ok:true, name} | {ok:false, code}>
   // code: INVALID (not the app's own page), BUSY (an export's dialog is open), UNKNOWN_PROJECT
   // (not a project the window shows, or a history project with no live log at its folder),
   // EMPTY (no session yet), CANCELED, WRITE_FAILED (the log could not be read or the file
   // written). Main checks the id (`validProjectId`), finds the project in the active source and
   // checks that its log holds a session, then asks where to save it in a save dialog
   // (`ships-log-<name>-<YYYY-MM-DD>.md` in Documents, the name in letters, digits, `.`, `_` and
   // `-` only; a `.md` filter). After the dialog it answers UNKNOWN_PROJECT when the window moved
   // to another source or the project was forgotten meanwhile; else it words the project's whole
   // log once, as it is then (`EXPORT` in `src/main/trail/words.js`: every session and row, 50
   // files a row), and writes it there itself (`writeFileAtomic`). The renderer gets the file's
   // name only, never its folder. The file and its name call the project by its name only when it
   // has a folder in canonical form and its name is not its id; else `a project` (`project` in the file name), and
   // the home folder or one above it `Home folder` (`home-folder`), so neither a Claude Code id,
   // which spells a path, nor the account's name is written. The file
   // (`src/main/trail/markdown.js`): `# Ship's log: <project>`, an export line, a `## <day>` per day oldest first, a `### <ship> · <provider> ·
   // <time>` per session started that day (drone of, model, span, ending, stats, where it left
   // off), then `What it did:` (its `did`: a `- <planet>: <words>` item per planet with its files
   // under it, `- and N more planets` before the edits no planet holds, then its lines; left out
   // when it has none), then `Timeline:` and its rows oldest first
   // as `- HH:MM <words> <object>` with its files under it. Times
   // are local. Every outside string (project, ship, model, drone, folder, file) is one plain line
   // with a cap in a code span whose fence is longer than any backtick run in it, so none makes a
   // heading, list, link, image or HTML. A session's title, kept at level 2, is its `- Asked:` line.

// The SHIP'S LOG's recording level (Settings > Ship's log), LIVE and history
AU.trailSettings(change?)              -> Promise<{ok:true, level} | {ok:false, code}>
   // No argument answers the level main holds; { level: 1 | 2 } saves it and applies it, and
   // answers the level then held. code: INVALID (not the app's own page, or a change that is
   // not exactly { level: 1 } or { level: 2 }), UNAVAILABLE (no live Tracker), WRITE_FAILED (the
   // file could not be written: a move to level 2 has then changed nothing, and a move to level 1
   // holds all the same until the app closes, so the page asks again for the level held). Main
   // keeps the level in `trail-settings.json` beside `universe-state.json` (test modes keep it in
   // memory), a versioned file like the log's own; one that is missing, unreadable, from a later
   // version or holds anything but level 2 reads as level 1. While one could not be read when the
   // app started the log records signals only, and the day files wait, unread and unwritten, until it can be
   // read or a level is chosen; while they wait the answer holds no level (`{ok:true}` alone),
   // so the pane shows no choice and either can be chosen. A new title changes every day file
   // that names its session, and a day file read back whose title is not its session's
   // now (another, or none) is written again, for a session with a crumb left in it. Level 1 records signals only; level
   // 2 also a Claude Code session's title. Back at level 1 main takes every title from the log
   // and writes the days that held one at once. A day file read at level 1 loses its titles at
   // the next save. Turning level 2 on titles the sessions of ships still followed at once.
   // Either way each session the change retitled or untitled is sent as a `trail` event while
   // the window shows LIVE; in history, where main sends none, the page reads the open system's
   // log again (`A.reloadShipLog`). A title a day file holds that the read does not keep goes
   // from the file at the next save, at either level.

// Universe backup (settings dialog)
AU.universeExport()                    -> Promise<{ok, canceled, path, projects, ideas}>
AU.universeImport()                    -> Promise<{ok, canceled, added, merged, ideas}>  // LIVE only
   // One JSON file: universe-state.json as the model stands plus the IDEAS queue's texts.
   // Import merges (larger build counts, earlier firstSeen, later lastActivity) and never
   // removes; new projects arrive as project-added events, imported ideas as new items.
   // A project the model already has keeps its folder, missing or not: the file's folder (or
   // folder override) goes only to a project the import adds, or to one with no folder. An
   // entry is matched by the folder it would give (its override before its path): one whose
   // folder a project holds, an earlier entry's too, merges into that project, and no project is
   // given a folder another one holds by its spelling (its key); one spelled in another letter
   // case on a case-insensitive volume (a macOS key keeps case), or through a link, is not
   // caught, since an unconfirmed folder is not looked at. A folder key the file ties to a
   // project (`pathIds`), which decides the project a later session in that folder shows under,
   // is taken only for a project the import adds and only when the key leads to no live project.
   // Such a folder is shown and not used until it is confirmed: the project is missing
   // (`exists: false`, Locate offered), and no terminal, agent, GOALS.md read, git status, Open
   // Folder, planet listing or existence check looks at it, and the Locate and scan dialogs do
   // not start along it (they start in Documents). A transcript on this machine that names that
   // folder for the project confirms it (the discovery that adopts a folder: a Claude project's
   // newest transcript, read again when its transcripts grow, a Codex rollout, a Signal entry's
   // folder and Ollama's home folder), and so does the owner's
   // Locate or a scan match applied to it. The mark is kept in universe-state.json
   // (`unconfirmedPaths`, the folder by project id), survives a restart, and is never read from a
   // backup file; a folder the owner located before the import is not marked. A mark whose value
   // names no usable folder holds whatever folder the project has.
   // A project is kept under its id when the id is plain text, not blank and 256 characters at
   // most (`validProjectId`), `__proto__` and `constructor` included, and well formed (no lone
   // surrogate, as no id the app makes has; a `pathIds` value too). A folder keeps one
   // bucket, by the rule of the path the project ends with (its own, else the one the file gives
   // it): under a Windows path each side's counts for `docs` and `Docs` are made one, and the
   // larger of the two sides is kept. How one side's casings are made one follows whether its
   // builds were counted under a path, which a project keeps with its buckets (`bucketsCounted`,
   // saved in the state file and the backup) through any change of path; `setProjectPath` and
   // `mergeBuckets` in `src/main/build-buckets.js` say how. A folder never has more builds than
   // its project.
   // Every build count (a folder's, a project's total, a ship's), here, in the state file and
   // as builds add to it, is a whole number up to Number.MAX_SAFE_INTEGER: anything else in a
   // file counts as none, and a build adds nothing to a count that is already the largest.
   // A saved project's name, path, buckets and counts have one reader (`live/saved-project.js`)
   // for both files: an entry that is not a record is passed over; a name is kept only as plain
   // text (no control character, 4,096 characters at most, and not `__proto__`, `constructor`
   // or `prototype`) and otherwise the project goes by its folder or its id; a bucket is a name
   // a build can start one under (`isBucketName`, below), `__proto__` and `constructor` too,
   // with a whole count above none, and a project's total is at least its largest bucket. The
   // path alone has a rule per file: the state file's is used when it is local, a backup's only
   // when it is also absolute, and normalized.
```

```js
PlaybackStatus = {
  mode: 'live'|'replay', available, indexing, minTs, maxTs, cursorTs,
  playing, speed: 1|10|100|1000, sourceCount, truncated
}
// replay actions: index, seek, play, pause, speed, live
```

Shapes (all fields always present unless marked `?`):

```js
Project = { id, path, name, exists, firstSeen, lastActivity, totalBytes, totalBuilds,
            seed, galaxy: { key, label }, vcs? }   // vcs: LIVE snapshot/system only
// id: slug string; path: absolute dir or null (a live Claude session whose working folder the
// local-path rule refuses makes a project with no path; history drops its records instead);
// exists: bool, true when path was a local folder, in LIVE as of the last scan, in history as of
// the project's creation or the last checkpoint restored: fully qualified for the platform, with
// every link along it read and its target held to the same rule (false = deleted/temp project, a
// path that is no folder, or one main does not read: a share or a link to one,
// `\\wsl.localhost\…` included, a POSIX path on Windows, a Windows symlink to `\\?\Volume{…}`
// -> render as dim "derelict" system). The rule, by the spelling (path-rule.js): no UNC or device
// path, no `.` or `..` name, no lone surrogate, no drive-path name ending in a dot or space, no
// `:` past the drive,
// no DOS device name, no POSIX path through `/net`, `/Network`, their `/System/Volumes/Data/…`
// forms, `/proc` or a top-level dot folder. A network mount that is no link (`/Volumes`, `/mnt`,
// a bind mount) is local by it. A folder whose path holds `;` gets no Windows Terminal. A drive-letter path is local by its spelling, a mapped network drive or a
// `subst` drive included; one whose real path is a share gets no terminal, agent or git status
// (vcs unavailable). vcs.git counts tracked changes only: no untracked file, nothing inside a
// submodule (a submodule whose commit moved counts); the user's global attributes and excludes
// files do not apply; filters are off, so a Git LFS or git-crypt file whose stat data changed
// counts as changed. A repository whose `.git` file, `commondir`, alternates, gitlinks,
// submodule git folders, local configuration, git folders or tracked folders name or link to a
// share or device path (a link below the git folders or at a tracked folder by its real path
// too), that has a gitlink and a `.gitmodules` that is a link, or that has a configuration
// include, a refs store at a path or a submodule git folder named in its local configuration
// (`submodule.<name>.gitdir`, `extensions.submodulePathConfig`), more
// than 32 gitlinks, 64 submodule git folders or 10,000 tracked folders, or git folders past the
// walk's caps, gets no git status either (vcs unavailable, code PROJECT_UNAVAILABLE; src/main/vcs-status/,
// SECURITY.md). So does a gitlink whose `.git` git might not take for a repository (HEAD,
// objects, refs), and, with a git older than 2.54, one whose configuration sets a repository
// format past 1 or any extension. One git cannot read (GIT_FAILED), or no git 2.38 or newer on
// PATH (GIT_UNAVAILABLE), reads vcs unavailable too. A folder with no
// `.git` on the way up, a bare repository as the project folder among them, is NOT_REPOSITORY.
// lastActivity: ms epoch;
// totalBytes: transcript bytes (proxy for historical activity); seed: uint32;
// galaxy is derived portably from cwd (workspace/home/container/path) and
// deleted paths use key `graveyard` with label `Graveyard`.

Ship = { id, name, provider, project, kind, status, detail, lastEvent,
         attention, attentionSince, builds, local, model, taskId?, turnOutcome? }   // ?: LIVE only
// provider: 'claude'|'codex'|'generic'|'local'; names use Claude-/Codex-/Signal-,
//   and a local server's own label (Ollama-).
// kind: 'main' | 'drone' (drone = subagent, render smaller);
// status: 'Building'|'Exploring'|'Gathering Resources'|'Scanning'|'Delegating'|
//         'Planning'|'Working'; detail: string|null (e.g. relative file path).
// attention: 'question'|'permission'|'stalled'|'done'|null;
// attentionSince: ms epoch|null.
// builds: build events attributed to this ship since its source first read it
//   (catch-up included). LIVE tails transcripts already on disk at startup from
//   EOF, so a session running before launch restarts at 0. A ship-updated can
//   precede the build it reports; the renderer also counts `build` events.
// local: the session runs a local model. Codex: session_meta.model_provider is a
//   local server (oss, ollama, lmstudio, llama.cpp, vllm, localai). Claude: the
//   latest assistant message.model is not a Claude model. Drones inherit it from
//   their parent; a change arrives as ship-updated. The provider stays claude/codex.
//   The 'local' provider is the server itself: a model loaded in Ollama, read from
//   its loopback /api/ps, is a ship named Ollama-<n> in the Ollama system (the
//   server's home folder), always local: true with model set; detail is its size
//   and CPU/GPU split, and an activity (tool 'ollama') marks each request it serves.
// model: the model name the transcript last reported, as written (Claude
//   message.model; Codex session_meta.model and each turn_context.model, which the
//   adapter emits as a `turn-context` signal), control characters dropped, cut to 64
//   chars, null until known. Any model, any provider; the renderer prints it and never
//   interprets it. Drones inherit it; a change is a ship-updated.

FeedEntry = { kind, text, project, ts }
// kind: 'discover'|'form'|'build'|'info'|'spawn'|'depart'|'attention'|'done'|'warning'

SystemData = { project: Project, planets: Planet[], beltDensity: number, planetTotal?, trail? }
// planets: the project's biggest, at most 8, which the system view draws; planetTotal: how many
//   it has, present only when that is more
// trail: the project's ship's log in words (TrailView, `src/types/trail.d.ts`), LIVE and in
//   history alike: the log is the live Tracker's, and history finds it by the project's path
//   (a project's id there is history's own). Null when it could not be worded. Every answer
//   carries it, also for a caller that reads only the planets: main keeps each session worded
//   until it changes, so an unchanged log costs well under a millisecond and about 50 KB on a busy
//   day (about 0.5 MB at the caps with plain names), measured. At the very worst (every name at its
//   cap in 4-byte characters, a name's cap counting code points; every planet key at the gate's 256
//   UTF-16 units, each at most 3 bytes in UTF-8) one session is under 215 KB: its rows' names 125
//   KB, its route's 31 KB, what it did 50 KB (12 planets and the files of the edits off the map),
//   its own 2 KB; so a `trail` event is under 215 KB and an answer of 20 sessions under 4.3 MB
//   (src/main/trail/words.js). A fetch of its own would be a new bridge call.
//   { rev, total, sessions: TrailSessionView[] }: the newest 20 sessions, newest first, of `total`;
//   a session { id, ship, provider, kind, parent, model, title, from, to, span, ending, endingText,
//   stats, leftOff, rows, rowTotal, route, did } with its newest 30 rows, newest first; a row { ts, time, kind,
//   words, object, planet, key, files, more } with its first 6 files. `route` { stops, earlier, cut }:
//   where its edits went, across all its crumbs (not only the rows sent), its newest 30 stops oldest
//   first, how many earlier ones are left out, and whether it is cut: the log once held more of the
//   session and let it go (a cap, per session, a day file's size or the total, dropped crumbs:
//   `dropped` above 0; or the day the log first saw it was dropped). It claims nothing about what
//   came before the log first saw a session: one already under way then is not cut; a stop { key, planet } is a run of edits on one
//   planet (key and folder), which crumbs of other kinds and edits no planet holds do not split,
//   its `planet` as a row's. `id` is a hash, the same in
//   every answer and event; `ending` is done|aborted|quiet (its last ends), running|waiting|stuck
//   (a ship flies it now), or unknown; `title` is the session's title at recording level 2, else
//   null; `leftOff` { time, words, object } is set when it went quiet, was stopped or has no end
//   seen. An edit row's `planet`/`key` are the bucket and planet key its edits named (null under
//   the home-folder rule). Times of day are the machine's local time.
//   `did` { planets, morePlanets, lines } (`src/main/trail/did.js`): what the session did, across
//   all its crumbs (not only the rows sent), which the panel and the export both draw in one
//   order: the planets with a key, `+ N more planets` when `morePlanets`, the planets with key
//   null, then `lines`. `planets`: its first 12 planets (the export: all) in the order it first
//   edited each, a planet { key, planet, words, files, more } named as a row names it, `words`
//   fixed text with counts and no name in it (`Formed it with 7 edits to 3 files`), its distinct
//   files newest edit first, the first 6 (the export: 50) and how many more; then at most two with
//   `key` and `planet` null: the edits that name a file but no planet (`4 edits to 2 files off the
//   map`), and those the home-folder rule kept no file for, a planet grew but the log does not
//   know which (`Made 3 edits`, no files). `morePlanets`: the planets with a key past those listed.
//   `lines` [{ kind: 'tools' | 'waits' | 'drones', words }], only those with something to say, in
//   the order to show them; a renderer shows `words` and classes it by `kind`, never naming a
//   line. `tools`: the other tool calls, commonest first by kind with counts (`Read or searched
//   files ×40, ran commands ×12`), worded as the Timeline's work rows word them
//   (`src/main/trail/plain.js` callWords); a work crumb holds only a count per ship status, so a
//   read and a search are one kind and no file, command or search is named; an edit call counted
//   as work is `edited other files` for Claude Code (no file of the project placed for it: one
//   outside it, or a call naming none the log reads) and `applied patches` for Codex (its
//   files also counted on its planets); a Claude Code Task or Agent call, also a drone, is left
//   to the drones line, and only the delegations past the drones sent are `delegated`. `waits`:
//   the waits on the user and the stalls apart, closed ones counted and timed (`Waited on you
//   twice, 5 min in all · seemed stuck once, 28 min`); an open one is `waiting on you now` or
//   `seems stuck now` only while its `ending` is waiting or stuck, else counted with `no end
//   seen`, never timed. `drones`: `Drones: 3 sent, 2 came back, 1 timed out`. A session with
//   none of these has no line: its stats already say `No edits`. No clock time is in it. A
//   folder or file named only by characters a plain line takes out is `unnamed folder` or
//   `unnamed file`, in the summary, the rows, the route and the export.
Planet     = { name, key, files, builds, procedural? }   // name '(root)' possible
// key: which planet this is, decided by main (`planetKey` in `src/main/build-buckets.js`): one
//   key for every casing main counts as the folder. A Planet, a PlanetData and a `build` event
//   are of one planet when their keys are equal; the renderer compares them and never reads them.
//   Names are unique in a system and keys almost always are: a case-sensitive folder under a
//   Windows path (WSL) can hold `Docs` and `docs`, two planets with one key and one build count.
//   A build then goes to the one it spelled (`bucket`), else the first (`AUR.planetOfBuild`).
// A planet folder, live: an entry the project folder's listing types as a folder (`planetFolders`
//   in `src/main/live/system-view.js`); a link or junction is typed a link, so it is never one. A
//   planet's file is every other entry, a link or junction too, and is never followed: one rule
//   (`isPlanetFile`) says what a file is wherever an entry's type is read, so a link or junction
//   is one file. The counts reach differently. In the system view a planet's `files` is a rough
//   size (`shallowCount`): its folder's files, and every entry, of any type, in each of its
//   folders that is not ignored, stopping past 400; `beltDensity` and `(root)`'s `files` are
//   the project folder's own files. The planet card's `files` counts files down the folder's
//   tree (`readFolder`: five levels, 600 files and 300 folders at most, ignored folders passed
//   over), and for `(root)` the top-level files alone.
//   getSystem draws the planet folders that are not ignored (a name starting with `.`, or one of
//   `IGNORE_DIRS` such as `node_modules`), and `(root)` from the top-level files' own bucket, by
//   that exact key, when it has builds. getPlanet reads any planet folder. So a folder with builds
//   that the system view does not draw (`.github`) stays in `Project.planets` (every bucket's
//   key), which Go to lists, and opens as a planet that reads its folder. Every bucket opens: a
//   bucket's name is one a planet can have (one plain path segment) with no control character
//   (`isBucketName` in `src/main/build-buckets.js`), and a project keeps 10,000 at most. One rule
//   for both models' counting and both files' reader, so a bucket reads back after a restart as
//   it was.

PlanetData = { name, key, project: Project, builds, files, sizeKb, subdirs,
               resources: string[], procedural?, folderRead?, settlement? }   // resources = top file exts;
// settlement: LIVE only, omitted for procedural planets and where the log keeps no file names.
//   { plots: [relative file, edit count][], limit: 84, overflow: number, through: number }.
//   The first 84 plain file names in edit order have individual plots. Files which require
//   shortening/cleaning by trail/plain.fileName and further edits share a workshop (overflow).
//   A visit uses the retained snapshot plus live edits. Reopening reflects log pruning.
//   through is the last published sequence included. It keeps a delivered edit from counting twice at view entry.
// name: the planet as the system view draws it, which seeds its globe: live, the folder as the
//   disk spells it; in history, its bucket's key. Under a Windows path it can differ in case from
//   the name asked for, and the renderer takes it as the planet's name.
// procedural: a stand-in with invented folder numbers. Live: the project has no folder on disk,
//   or the planet has a stand-in's name (`Sector-N`), no builds, and by the project folder's
//   listing nothing or a file at that name, or the listing could not be had (the rule is
//   `planetFolders`'; getSystem draws stand-ins when it has no planet to draw). A folder the
//   listing had that is gone by its read is 'gone', not a stand-in. History: no builds at the cursor.
// folderRead: live only. 'full'; 'partial' (the read stopped short, so files and size are
//   floors); 'gone' (the folder is not there); 'none' (it is there and could not be read: locked,
//   a passing error, a link, or a project folder that cannot be listed). A planet read never
//   descends into a link: the planet's folder is a planet folder (above) and every folder below is
//   typed by its parent's listing, which types every link and junction as a link, never as a
//   folder. A link inside a planet counts as a file of the link's own size, and a file named
//   `*.asar` as the plain file it is: main turns Electron's asar handling off before anything
//   else loads (`process.noAsar` in `main.js`), which would otherwise open and parse it. A folder swapped
//   for a link between its parent's listing and its own read can still be followed (that needs a
//   process already writing inside the project).
//   Absent when there was no folder to read (procedural, or history).
// builds, project: as they stand when the answer is made, after the folder was read. A project
//   forgotten meanwhile answers null. A project whose folder changed during the read is read once
//   more; if it changed again the answer is null, so counts and project are never of two folders.
// A name that is not one plain path segment (a separator, `.`, `..`, a NUL, over 255 characters;
//   `(root)` is one) answers null, LIVE and replay alike, whatever folder the project has: main
//   checks it before either is asked (`au:planet`), so nothing is read for it and no stand-in made.
```

Event batch entries (from `AU.onEvents`):

```js
{ type: 'project-added',  project }        // new system discovered
{ type: 'project-updated', project }
{ type: 'ship-spawned',   ship }
{ type: 'ship-updated',   ship }           // status/detail changed
{ type: 'ship-departed',  shipId, ts }
{ type: 'build', project, bucket, key, file, shipId, isNew, ts }
   // project is the ID string; bucket = the edit's top-level folder as the edit wrote it, or
   // '(root)'; file = the edited file's path inside the project. An edit inside one of the
   // project's Claude Code worktrees (`.claude/worktrees/<name>/…`, the two folder names in any
   // casing under a Windows path) counts as the same path in the project, for bucket, file and
   // the feed alike (`projectFileOf` in `src/main/build-buckets.js`): `.claude/worktrees/fix-x/
   // src/a.js` is file `src/a.js`, bucket `src`; one at the worktree's top is a '(root)' file.
   // Any other path under `.claude/` stays in `.claude`.
   // Every feed line is one plain line (no control or format character; `pushFeed` in both models).
   // The line for a build shows the file's path cut to its last 120 characters
   // (`buildFeedLine` in `src/main/universe/builds.js`); the event's file is the whole path.
   // Counts saved before this rule are not moved: a project keeps the `.claude` planet its earlier
   // worktree edits grew, at its saved count, in LIVE, while history, rebuilt from the transcripts,
   // shows those edits on the project's own folders. The ship's log keeps the build crumbs it stored
   // before the rule as they were, and words them by it (`src/main/trail/reread.js`): under the
   // project's path, its route, rows and summary put them on the project's own folders.
   // isNew => planet formation. A folder whose name can be no bucket (`isBucketName`),
   // or a new one in a project that has 10,000, starts none: the build counts in the project's
   // and the ship's builds only, with isNew false and key null, so it is on no planet and no
   // planet card counts it. Under a Windows path main keeps one bucket for a folder's casings, so
   // the planet is found by `key` (the Planet's and PlanetData's), not by the bucket's spelling.
   // An edit's path is checked once, trimmed, where its transcript is read (`safePath`): one that
   // is blank, holds a NUL, CR or LF, or is over 4096 characters, names no file. Where builds are
   // counted (`relativeInside`), one that is relative, or not in its project path's syntax (a
   // Windows path with no drive, a share), is in no project; under a POSIX path its leading
   // slashes are one, as the system opens it (`//home/u/a` is `/home/u/a`). Either is no build,
   // live and in history alike; its tool shows all the same.
{ type: 'activity', project, shipId, tool, status, detail, ts }
{ type: 'feed', entry: FeedEntry }
{ type: 'attention-answer', shipId, name }  // LIVE only: the viewer clicked that agent's desktop
   // notification; sent at once (Tracker.answerAttention). `name` is the agent's when it was raised.
{ type: 'trail', project, rev, total, id, session: TrailSessionView | null }
   // LIVE only, sent while the window shows LIVE, in a batch of its own after the batch that
   // changed the ship's log, or after the log's save tick (every 30 s), whose batch carries
   // whatever the log changed outside a batch (its limits' cuts, a wording tried again): one per
   // session changed (a crumb added or merged, or cut by the log's limits), and one per drone
   // session the panel was given whose words changed with its parent's ship name; worded as in
   // SystemData.trail; `session` null for a session the log let go.
   // project is the ID string the window holds; id is the session's `TrailSessionView.id`, a hash;
   // total: the sessions its log holds. No seq: a session is newer when its `rev` is higher. Sent
   // for every project, whatever view is open (main does not know the view); the page drops what
   // it does not show. A view or module that does not know a type ignores it.
```

Every other event entry also carries additive `seq: number`, monotonically increasing
within its source stream. The renderer reconciles `(streamEpoch, seq)` with the
snapshot boundary so live/replay transitions and events racing an invoke are
neither mixed, lost, nor applied twice.

The renderer-side store lives in `AUR.app.state.store` (`app/state.js`):
`projects` Map, `ships` Map, feed array (cap 60). `app/boot.js` applies every batch to
the store first, then hands the batch to the active view's `update()`, then
re-renders the affected overlay DOM. The renderer also synthesizes one event of
its own, `{ type: 'project-vcs-status' }`, when a git status push arrives.

## 4. Shared chrome (all three views — copy the mockups)

Design tokens (put in `:root`):

```css
--bg: #04050a;            --panel: rgba(13, 17, 28, 0.82);
--panel-border: rgba(120, 140, 190, 0.14);
--text: #e8ecf6;          --muted: #8b93a8;
--accent: #6c8cff;        --radius: 10px;
```

- **Top bar** (full width, `--bar-h`): ring-and-star logo, `AGENT ORRERY`
  (letter-spaced, semibold), mono badge `MULTI-PROVIDER`. Window controls are
  native — do not draw min/max/close.
  The controls sit on the right, led by a square search button and the GitHub filter. The button
  (or `/`, or Ctrl K) opens the Go to palette (`app/project/search.js`, rows by
  `app/project/search-rows.js`, `styles/search.css`): a modal dialog near the top centre, up to
  800 px wide, with its field first and the results below. The query ranks up to 6 projects, 4
  agents and 4 folders (`search-core.js`): prefix, then substring, then a project's path,
  repository or branch (an agent's status) holding the query, then fuzzy matches, the query's
  characters in order (3 or more), scored by how close they sit and whether they start words; a
  word counts the same wherever it sits in the name (`dsb` finds `web-dashboard` as it finds
  `dashboard`), and how far along the match starts only orders the matches.
  PROJECTS ranks its query the same way, whole matches only (`rankProjects` with `fuzzy: false`
  runs no fuzzy pass). Both rank and mark the name they show (`A.projectLabel`, so a project
  without a name is found by its id) and match real values only:
  the `Unnamed project`, `Branch unavailable` and `Detached HEAD` labels match nothing, and case
  folds letter by letter (`İ` as `i`, `ς` as `σ`; the VCS component's own search folds the same
  way). Each row shows the live dot (an agent's is its
  provider colour), the name with the characters its match found marked (none when the path,
  repository, branch or status found it), the full path, the repository and branch (an agent's
  status) and its kind. Short of room the repository gives way first, then the start of the
  path; the path's last two folders stay, or as many as tell it from a result of the same name (a
  folder of a project at a drive or filesystem root reads `D:\src`, with one separator).
  Arrows, Enter and click pick a result through the existing guarded routes. The arrows move the
  selection on the rows as they stand, and a refresh from the store keeps the elements of every
  row whose entry is still listed, also when a row comes in or goes above it (`A.renderListbox`),
  and the list stays scrolled where it was. A row is its entry's key, and every entry has one of
  its own: a project `p:<id>`, an agent `a:<id>`, a folder `f:` + the JSON of
  `[<project id>, <folder>]`. The kinds differ in the first letter, and no two id and folder pairs
  are written as the same JSON, whatever they hold (an id and a folder name may each hold a
  quote). `A.renderListbox` logs, once for a key, two entries that share one: a click on either
  row would open the first. A click opens the entry that was pressed (`A.wireListbox`): when the
  rows moved under a pointer that stayed put, the release lands on another row and the pressed
  entry, found by its key, still opens while it is listed.
  PROJECTS shares all of it (its key is the project id). While an input method
  composes text (`AUR.composing`), Enter, Escape and the arrows are its own. Escape, a click
  outside (pressed and released outside the dialog's own box with the main button, so a drag out
  of the field selecting text keeps it; Settings follows the same rule, `AUR.closeOnBackdrop`), a
  pick or a view switch closes the palette and clears the query; focus goes back where it was,
  except after a pick, which leaves it on the page (a field the palette was opened from would
  take the next keys as text), and stays in the dialog while it is open. The
  backdrop is a light shade, so the universe's matching systems show behind. The GitHub filter
  narrows the results (and their agents and folders), the map and the PROJECTS directory, and is
  wired apart from the palette; the
  palette's footer says so while it is on. A bar under 1100 layout px (text size counts) keeps
  PROJECTS to its mark and count; a bar still short of room takes it from the brand (the badge
  gives way to an ellipsis, then the name), so the controls on the right stay on screen. The
  chrome's other width rules count the text size too: PROJECTS opens at the window's edge, not
  beside the right rail, once the chrome has 1040 layout px or fewer across.
  A persistent gear opens Settings, one tab at a time: Graphics · Panels · Shortcuts · Projects ·
  Backup · Ship's log (`app/settings-tabs.js`; arrow keys, Home and End move between the tabs the page shows, the
  last tab chosen stays chosen while the app runs, and Settings opens on Projects while a project folder is
  missing). On Graphics, quality is a
  stepped slider over `AUR.app.const.RENDER_QUALITIES` (Low · Balanced · High), kept per
  viewer in localStorage; High is the default and the look every gate grades (§9). Below it,
  Space backdrop picks the look of the system and planet views' sky from `AUR.app.const.SKY_LOOKS`
  (Vivid · Soft · Distant · Faint; Distant is the default), and Orbit rings turns the system
  view's orbit rings on or off (on by default). Both are kept per viewer in localStorage
  (`app/scenery.js`) and change the open view at once. Camera travel (`app/travel-controls.js`, kept per
  viewer; `C.TRAVEL_CHOICES`) is Follow system · Always · Never: Follow system, the default,
  travels unless the system asks for reduced motion, and a stored value that is none of the three
  reads as Follow system; a pick that turns travel off ends a travel under way. On Panels (`app/panels/look.js`, both
  kept per viewer), Panel opacity sets the fill of the rail modules, the compact rail buttons and
  the timeline from 20% to solid through one token, `--panel-fill`; 86%, the alpha of `--paper`, is
  the default, text and controls stay, and at 100% the panels drop their blur. Text size zooms the
  chrome around the star chart (top bar, rails, view title and hint, timeline,
  directory, Go to palette, panels menu, toast and Settings) by 100 · 110 · 125 · 150%
  with CSS `zoom`; the star chart keeps its size. The zoom stops where the window would leave the
  chrome less than 1024 × 576 CSS px, the least room it was checked to lay out in without its parts
  overlapping (`C.TEXT_SIZE_ROOM`), and Settings says so under the sizes when it does. While a
  control for those two has focus, the dimming behind Settings lifts so the panels show as they
  change. Panels also holds the At launch layout (see Panels below). On Projects, missing project folders
  can be recovered with a bounded scan beneath a user-chosen parent or a
  native `Locate…` picker. Scan matches require explicit confirmation, remaps
  keep the original project ID/history, and path changes are LIVE-only. Backup exports the
  universe to one file and merges one back in (`app/project/backup.js`). Ship's log
  (`app/panels/log/level.js`) picks what the log records, as main keeps it (`AU.trailSettings`,
  §3), with two native radio choices: `1 · Signals only` (Default) and `2 · Plus words from the
  conversation` (Opt in), the second with a caution that a title can hold anything the user typed
  and is written to the log's files and to exports. The choice shown is the level main holds, asked each time Settings opens, and none while main
  has not said. The choices hold still while a save is out (`aria-disabled`, so the keyboard keeps its place); a
  choice main could not save says `The ship's log setting could not be saved. Nothing changed.`
  and the one before stays chosen; a move to level 1 it could not save holds all the same, is
  shown chosen, and says it may record words again the next time the app starts; when main cannot say
  which level it holds then, the pane says so, shows no choice, and either can be chosen again. The message
  goes when Settings closes. The panel's titles come and go with the `trail` events main sends; in history the pane has
  the open system's log read again after a change.
- **Panel navigation** (`app/panels/navigation.js`, `styles/navigation.css`). The default layout uses
  one scrollable left rail of 44 px buttons. Each view shows its available panels, with live
  counts where applicable. Needs you appears while an agent waits. Selecting a button or
  pressing a panel's letter opens that panel in a drawer beside the rail. Selecting it again,
  pressing the header chevron or pressing Escape closes it. Escape puts back an expanded drawer
  first. Keyboard focus returns to the icon on close or to the top bar's Panels button if the icon
  disappears. The back button, view name and counts share a line above the chart.
  - The top bar's Panels button and `\` toggle the rail. `[` hides it and `]` shows it. The panels
    menu switches between *Use split panels* and *Use left icon rail*. The viewer's choice persists.
  - Settings › Panels controls which icons appear at launch. The rail starts with no drawer open.
    Summary and Galaxies are available on new and uncustomized layouts. Saved custom visibility,
    split panel sizes and Timeline controls carry over. Both layouts use the same panel elements.
  - Left and right placements, folding, resizing and rail shortcuts below describe split panels.
    In the icon layout either side's panel opens on the left. Expanding widens that drawer.
- **Right sidebar** (split layout, fixed ~330px, full height under top bar, panel style):
  - `ACTIVE AGENTS` header with right-aligned `N Running`.
    Rows: small ship glyph (inline SVG, tinted from the provider palette), name
    (`Claude-3`, `Codex-2`, or `Signal-1`), colored status dot, compact
    `CLAUDE`/`CODEX`/`SIGNAL` tag, and `Status · ProjectName` in muted. Drones:
    slightly smaller row, dimmer. Empty state: `No agents in flight`.
  - `EVENT FEED` header with exact `LIVE` + green dot or `REPLAY` while history
    is visible. Rows: colored dot, text
    (wrap 2 lines max), right-aligned relative time (`12s ago`). Newest on top,
    cap 30 rows. Kind colors: build `#4da3ff`, form `#ffb454`, spawn `#34d399`,
    depart/info `#8b93a8`, discover `#a78bfa`, warning `#ff5d5d`. The run's warnings
    (`snapshot.warnings`, plus every `warning` entry since) stay pinned above the list in both modes:
    a transcript format this version does not recognise, a `providers.json` error, or the ship's
    log: an unreadable forget record set aside and a new log started; day files set aside because
    its forget record would pass 4 MB; its lock found held (a lock
    left behind is taken over within 15 minutes); or the log not saved in this run (another copy
    used its lock while this one ran, something else is in the lock's place, or a forget record it
    could not set aside).
  - **Expanded panel** (`app/panels/expand.js`). Tasks, Fleet, Galaxies, the Event feed, the Ship's log and Ideas each have an expand button left of the fold chevron in their header: a `<button>` whose label names the panel and says which way it goes (*Expand the fleet*, *Put the fleet back*; no `aria-pressed`, the label carries the state). The fold chevron beside it reads *Fold Fleet* or *Open Fleet*, so the two never share a verb. Expanded, a panel widens its rail to 46% of the window, up to 640 px and never narrower than the rail was; a width dragged while expanded is kept apart (`leftExpanded`, `rightExpanded`). A drag of the rail's width ends when a panel of that rail is expanded or put back under it, so neither width is written with the other's. It takes the rail's height, and the rail's other panels show folded without changing their own state; the Needs you alert is the exception and stays open above it, since it never hides while an agent waits. One panel is expanded at a time: expanding another puts it back, and so do Escape, folding or hiding it, folding its rail (Fold every panel too), opening one of its rail's other panels (the Needs you alert excepted), and a view hiding it (Tasks and the Ship's log outside the system view; the Ship's log stays expanded as another system opens). Above an expanded panel the alert keeps the height the viewer gave it (its rows' own height if they gave none) up to 40% of the rail, however long the expanded panel's list is; its rows scroll, and its height grip is hidden until the panel is put back. Fleet, Galaxies, Ideas and Tasks show the same list with more room. The Ship's log shows the same sessions, and keeps its picked row or planet line, its route and the route's line through expanding and putting back; expanded, it is not held to 44% of the rail, and the project's name in its header and the planet chips are cut short only past wider caps (360 and 220 px).
  - **Expanded feed** (`app/panels/feed.js`). The feed also expands from *Expand the event feed* in the panels menu and from Shift E, and lists every event it keeps (60):
    - each event's time of day and its whole sentence
    - a search by agent, project or file, and filter chips with counts: All, Builds, Ships, Attention, Systems (`AUR.feedGroup`: build and form are Builds, attention, done and warning Attention, discover Systems, the rest Ships)
    - "{n} of {total} shown" below
    - a "{n} new events" jump back to the top when events arrive while the list is scrolled; a scrolled list keeps its place (rows are kept per event, and `overflow-anchor` holds the view), and a text selection survives new events
    - a click that ends a selection of a row's text does not open the row's system
    - Put back, it lists its newest events again, from the top.
  - **SHIP'S LOG** (`app/panels/log/panel.js`, `styles/log.css`; right rail, system view only, folded at
    launch). What each Claude Code and Codex session did in the project shown, in main's words
    (§3 `SystemData.trail`). The header gives the project and `N sessions` (`N of M sessions` past
    the 20 main sends; at any rail width the panel's title stays whole and the count comes first: the project's name shows whole, up to its cap, or not at all, its dot with it, and a count with no room is cut with an ellipsis, never painted under the header's buttons). Under it the filter chips All, Edits, Waits and Endings, buttons with
    `aria-pressed`; they filter the Timeline rows: a session with no row of the kind picked is left
    out, a chip other than All opens every Timeline shown (its count then the rows it lets through),
    and choosing a chip sets each Timeline back to what that chip opens. One section per session,
    newest first: its provider's dot, its ship (and `drone of <parent>` for a drone), and how it
    ended at the right, then, for a session whose `route` has a stop, a small route button
    (`app/panels/log/route.js`): a `<button>` whose label says which way it goes (*Show the route of
    <ship> on the map*, *Hide the route*; no `aria-pressed`, as the expand buttons). On, it draws
    the session's route on the map (the view's `showRoute`, §2) in its provider's tint, numbered on
    from the stops left out, and a line under the header says `Route on the map: N stops`, adding
    `, N on planets not drawn`, `; N earlier stops not shown` and, for a route that is `cut`,
    `; the log did not keep all of it` when so; when the map draws none of its stops, it says
    `Nothing to draw: this session's N stops are on folders the map does not show.` instead (for one
    stop, `Nothing to draw: this session's stop is on a folder the map does not show.`). One route at a time: turning
    one on draws it in place of the other. It survives a redraw of the log (a filter, a fold, another session's
    event), follows its session when it is worded again (a `trail` event, the log read again), drawn
    again only when its stops (planet and key), the stops left out or its tint changed (whether it
    is cut changes only its line), its line said
    again when the view draws a planet of it later, and goes when its session leaves the log, or the
    system view is left or built again. A route
    button that had focus in a redrawn section gets it back. When main sends its title (recording level 2), one line `ASKED: "<title>"`,
    the label as the box's below and the whole title on hover; its span and model, then its stats,
    in mono; a `WHERE IT LEFT OFF` box when
    it went quiet, was stopped or has no end seen; then what it did (`app/panels/log/did.js`, its
    `did`, §3): a line per planet, a `<button>` with `aria-pressed` holding the planet in a chip and
    its words (`Formed it with 7 edits to 3 files`), its files under it; `+ N more planets` past
    twelve; then the edits no planet holds, no chip (`4 edits to 2 files off the map`, `Made 3
    edits`); then main's lines in main's order, each a plain line classed by its `kind`. A file
    list, a planet line's or a picked row's, is one markup: a `<ul>` named `Files`, a file a line
    in mono, wrapped so its name at the end stays in view, and `+ N more` past six. Picking a planet line
    marks it and lights its planet as a row does (no file list: its files show). Then its Timeline
    (`app/panels/log/timeline.js`), a `<button>` with `aria-expanded` (`TIMELINE` and how many rows
    the session has, or under a filter the rows it lets through, a chevron that points down while
    open), closed by default, open for every session while a filter other than All is chosen (the
    panel says which, the Timeline knows no filter), holding its rows, newest first, each a `<button>`
    with `aria-pressed`: the time (mono), the sentence, its object (mono, dimmer) and its planet in a
    chip. Picking a row marks it, lists its files under it (`+ N more` past six) and lights its
    planet in the scene (the view's `markPlanet`, §2); picking it again, or a row with no planet,
    takes the light back. A row past the 30 main sends is counted at the end of the Timeline. A
    Timeline the viewer opened or closed stays so through its session's redraws, until the filter
    changes or the system view is built again. Empty: `No log
    yet. Sessions in this project are logged as their agents work.`; a log main could not read:
    `The ship's log could not be read.`; a filter with no row: `No entries of that kind in these
    sessions.` When the log is not saved this run it still shows this run's sessions; the warning
    pinned in the feed says why, and the panel does not say it again. In LIVE each `trail` event
    (§3) words one session again, or takes away one the log let go: it replaces the session held
    when its `rev` is newer (a session the answer held counts as worded at the answer's `rev`), and
    the total follows the newest; with no log read, the first event starts one. The panel keeps
    the newest 20 sessions, as an answer holds. Only a change redraws, and only that session's
    section (several changed at once are placed from the bottom of the list up, so the list stays
    newest first); a pick marks its row and lists its files in place.
    While the panel itself is folded or hidden it builds no rows and keeps its header line current,
    and builds them as it opens (with the whole right rail folded, or another panel expanded over it, a
    change still redraws its session's section). A picked row or planet line no longer shown (its session changed or let go, the filter left it
    out, or a row's Timeline closed, by the viewer or by a chip) is let go, no longer pressed, and its planet's light taken back. The events for a system being opened (up to
    40) are kept until it shows, so one that came between main reading the system and the view
    opening is not lost. A row that had focus in a redrawn section gets it back (by a key of its
    session, time, kind and planet), as do a planet line (by its session, key and planet) and the
    Timeline button, or the list does when that control is gone; a filter change starts
    the list at the top. Everything from main is set as text. `Export .md`, at the right of the
    tools row (on a line of its own under the chips when the rail is too narrow for both, as at its
    default 312 px), saves the project's whole log as a Markdown file (`AU.trailExport`, §3); it
    waits while the log has no session (a log that could not be read may still be asked for: main
    answers), and a click while an export is out does nothing. The toast says how it went: `Saved the
    ship's log as <name>.`, `An export of the ship's log is already open.`, `The ship's log does not
    know this project.`, `The ship's log has nothing for this project yet.` or `The ship's log could
    not be exported.`; a canceled dialog says nothing.
- A Fleet row (`.agent-row`, `app/chrome.js`, with `data-ship-id` and `data-provider`) holds two
  buttons, each with its own hover tint and focus ring. The ship glyph (`.agent-glyph`) enters the
  ship view (agent focus, `A.enterAgentFocus`), or leaves it for the ship it follows; it carries
  `aria-pressed`, `aria-busy` and the `Enter agent focus for …` / `Exit agent focus for …` label, and
  leaving the ship view gives it focus back. The rest of the row (`.agent-body`, `Show <name> on the
  map`, described by what it shows: `aria-describedby` names its attention badge and model tag
  when it has them and its status line, by ids from the row's place, never from the ship's id) never
  enters the ship view: `A.showShipOnMap` (`app/route.js`) leaves the ship view, shown
  or on its way, drops a route on its way (except a rebuild of the view shown after a history seek,
  `A.rebuildRoute`, which lands, wherever its own fallbacks take it (`A.fallBack`), and then runs
  what the last click left in its `after`: this again, in the view it built; a second seek before it
  lands, or a project that comes back (`app/boot.js`), hands that `after` on to its own rebuild, or runs it
  in a task of its own once the universe is shown when it rebuilds none (unless another route began first); until it lands the
  view shown marks the ship if it can and nothing else is done, no travel and no toast), and marks the ship
  where the view shown draws it and can bring it into view (`markShip`, the view contract in §2: the
  universe, or the ship's own system); otherwise it travels to the universe (`A.goUniverse`) and
  marks it there, and focus goes back to that row's body. A ship that is gone is not marked; one the
  universe draws but no framing puts in view says why in the toast: `<name> is behind a panel.` where
  a piece of the chrome covers it, else `<name> could not be brought into view.` The universe draws every ship whose project is in the store, drones, signal and
  local ships included, and main only makes a ship in a project it knows, so a row's ship is always
  on the map; should the map still not draw it, the click says `<name> is not on the map.` in the
  toast. A feed row is clickable: it opens the system view of its project (no-op if already
  viewing that system; pointer cursor + hover tint signal it).
- **Needs you** (left rail, `app/chrome-hud.js`; shown while an agent waits on a question or a
  permission, with the top bar's alarm, which follows the first). One row per waiting agent: its
  name, what it waits on, how long, and its project; a click on it follows the agent (agent focus).
  Under it (unless the project's folder is gone, as on the card; Shift N then says the agent is
  unavailable), the row's own `Open Terminal` (named `Open terminal for <agent>`, or `Opening terminal for <agent>`
  while its request is out) asks `AU.openTerminal` for
  that agent's ship ID through the card's request path (`A.requestProjectTerminal`). While any
  terminal request is pending every terminal control is disabled and busy, and the requested one
  reads `Opening…`, also when the rows are drawn again; in history the control stays, disabled. A
  failure is told under the row in the card's words until the agent leaves the panel, the next
  terminal request from a row, the card or the cockpit, or history playback starts (it stays gone
  back in live); an agent that left, or stopped waiting, before the click is told in a toast, as is
  a failure that comes back once history playback has started or while the rows are off screen
  (not rendered, as with the module or the left rail folded, or inert under agent focus; no note
  then waits for their return), and one that left is never asked for. A failure for the agent the
  cockpit follows, from a row or Shift N, is told only in the cockpit's own status.
  A row's failure is also written into the panel's one lasting live region (`#needs-you-status`,
  visually hidden; see Live regions). The rows are drawn again on their own (`CHROME.NEEDS_YOU`) as a
  history command starts and settles and as the playback mode changes. A redraw keeps a row that
  would be drawn the same, its wait time written in place, and replaces only one that differs, so
  focus on a kept row is not touched. It gives focus back in a replaced row: on the same control,
  or on the row's follow button while its `Open Terminal` is disabled, and back on `Open Terminal`
  once it is enabled again, unless focus has moved on; it
  never takes focus from outside the list, nor moves focus the viewer put on a follow button (the
  window going away and coming back is not the viewer's move).
- **Live regions** (`app/toast.js`: `A.sayInRegion`, `A.sayWhenHeard`). What the viewer sees
  changes at once; only what a screen reader hears waits for a modal dialog (Settings, Go to) to
  close. A status line is plain text, its words and look written at once, and a hidden polite region
  beside it says it. The two are one message: the visible line is `aria-hidden`, so the region is
  the only copy a screen reader meets (a terminal button's `aria-describedby` still reads the line),
  and no style meant for the line reaches the region. The regions: the Needs you panel's
  `#needs-you-status` (for a row's note), the project card's lasting
  `#project-card-status` (the card's last child, drawn before and never moved), and
  `#agent-focus-action-region`, `#ideas-status-region`, `#tasks-status-region` and
  `#history-project-event-region` for the cockpit's, the IDEAS panel's and the Tasks panel's lines
  and the Timeline's NEW SYSTEM line (a `<span>`: an `<output>` is a live region of itself). A region's text is written only when it changes.
  The card and the cockpit show `A terminal request is already in progress.` while another
  control's request is out, and their regions say nothing then: the request is the viewer's own.
  A refused forget's note on the card is shown and said in its place, as at any other time.
  What comes while a modal dialog is open is said when it closes, in a task after the close event:
  after the dialog's own close handling has moved focus (Settings to its gear, Go to back to its
  opener), so the focus change does not cut it off. That order is by design; it has not been checked
  with a screen reader. The toast is seen and heard in one element, so a toast told behind a dialog
  shows as it closes, its time starting then; only the latest one waits, the viewer's dismissal
  drops it, and the toast on screen running out does not.
- **Desktop notifications** are raised by the main process (`src/main/attention-notifier.js`), never
  by the page and never in a test mode. In live, an agent that comes to need you (a question or a
  permission) raises `<agent> needs you` / `<what it waits on> · <project>`, throttled per agent
  and overall; none while the tray menu's "Notify me when an agent needs you" (on by default,
  saved in `tray.json`) is off. The choice applies only where the tray offers it: not on Linux, and
  not when no tray could be made. It asks for no timeout (the owner's call; macOS shows it by its own banner setting,
  then keeps it in Notification Center): it stays until clicked or dismissed, or until
  main closes it once that agent no longer needs you or departs, or the app quits. A click brings
  the window forward and, in live only, sends `attention-answer` at once; in history it only brings
  the window forward. Once its batch is applied (`app/boot.js`), the page (`app/chrome-hud.js`)
  follows that agent unless it is already followed, a modal dialog is open, or a follow is opening
  (one of another agent makes the click do nothing), then asks for its terminal as Shift N does,
  also when the follow fails. A refusal (the agent left, its ID now names another agent, a request
  pending) is a toast that names the agent; a failure is told in the cockpit's own status when the
  cockpit follows that agent, otherwise in a toast that names it.
- **Summary card** (left rail, hidden at launch by default): 3–4 big-number stats per view (below).
- **Panels.** Every panel is open, folded to its header, or hidden.
  - **Which panels.** The panels are Needs you, Summary, Project, Tasks and Planet on the left rail; Fleet, Galaxies, Event feed, Ship's log and Ideas on the right; and the Timeline at the bottom. The tables of rails and panels are `panel-layout.js`, a UMD helper the Node tests share; the menu, Settings, folding and the compact rail read them.
  - **Folding.** A panel folds from the chevron at the right of its header. Each rail folds from the chevron at its top: the left rail to a strip, the right rail to its compact section buttons. The top bar's panels button folds or opens both rails at once. Folding is one mechanism: `app/modules.js`, `[data-module]` plus `.is-collapsed`.
  - **Hiding.** A panel hides from the panels menu (the caret beside the panels button, `app/panels/menu.js`). The menu lists the panels the view shows, with a tick each, and actions to fold every panel, start every run with this layout, and open Settings › Panels.
    - A hidden panel takes `.is-dismissed`, apart from the `.hidden` a view sets, and keeps its fold for when it comes back.
    - Hiding shows a toast with Undo (`app/toast.js`), centred under the top bar.
    - A hidden Galaxies list skips its renders and renders as it comes back.
    - Needs you never hides and the timeline never folds.
    - A rail with no panel on screen takes no room, and the view's name or hint moves into it (CSS `:has()` in `hud.css`). With the timeline hidden, `--dock-h` is 0, so the chrome above it reaches down.
  - **Resizing** (`app/panels/resize.js`). Sizes are CSS px, so they grow with the text size, and are stored per viewer (`agent-universe.panel-sizes.v1`).
    - **Rail width.** A rail's inner edge is a `role=separator` grip. It drags the rail's width (`--rail-l`, `--rail-r`), down to 240 px, with no other limit than stopping 24 px short of the other rail (`fitRails` in `panel-layout.js`). When the two do not fit, the side being dragged or put back gives way, otherwise the left rail. The view title and hint, the directory and the universe labels' clear area follow; the universe map does not move or scale, as it frames to the default rail widths.
    - **Panel height.** The gap under Needs you, Summary, Fleet, Galaxies, the Event feed, the Ship's log or Ideas drags that panel's height (`--panel-h` with `.is-sized`). A sized panel keeps its height and gives it up last when its rail runs short, so it never pushes the rail past its end. It folds as usual.
    - **Keys and reset.** Arrow keys step 16 px, Shift 64; Home and End go to the least and greatest size; Enter or a double-click puts one size back; the panels menu's *Reset panel sizes* puts them all back. A hairline shows on hover and turns orange with a size badge while dragged or focused.
  - **Each run.** Every run starts from the At launch layout in Settings › Panels (`app/panels/launch.js`, stored in localStorage). By default Summary and Galaxies are hidden, Tasks, Ship's log and Ideas folded, and the rest open. The menu, the chevrons and the keys change only the run in progress. The first run with launch layouts carries over the panels folded before.
- **Keyboard shortcuts** (`shortcuts.js`, a UMD table the Node tests share, run by `app/keys.js`). Settings › Shortcuts lists them and turns single keys on or off (`agent-universe.single-keys.v1`, on by default).
  - **Go to and views.** `/` or Ctrl K opens the Go to palette (or returns to its field); Backspace goes back one level; N opens the first agent that needs you, and Shift N that agent's terminal (the first Needs you row's Open Terminal, which names the key in its title); Ctrl , opens Settings and ? opens it on Shortcuts. On macOS ⌘ stands in for Ctrl.
  - **Timeline.** Space plays or pauses history; L returns to live.
  - **Panels.** `[` and `]` fold or open the left and the right rail, `\` every panel, and Shift E expands the event feed or puts it back. A panel's `letter` in `panel-layout.js` hides or shows it: F Fleet, G Galaxies, E Event feed, O Ship's log, I Ideas, S Summary, P Project, T Tasks. In a view without that panel, a toast says where it shows.
  - **When a key is not a shortcut.** Single keys wait while a text field has focus, while Settings is open, with Alt held, and while they are off; Space on a focused button presses the button. Ctrl shortcuts always work, except behind the Go to palette: while it is open only `/` and Ctrl K act, putting the caret back in its field. Escape closes the panels menu, then Settings, then puts back the expanded panel, then the toast, unless the Go to palette, the agent view (with no dialog over it) or the directory took it first (the palette closes and nothing else does), or a text field with text has focus. During a camera travel, an Escape none of the palette, Settings, the panels menu, the directory or such a field takes ends the travel and does nothing else (§2). While Settings is open, or agent focus has made the top bar inert, `/` and Ctrl K leave the palette shut.
  - **Hints.** The panels menu and the At launch rows show each panel's key, the menu's actions theirs, the hiding toast says which key shows the panel again, the view hint ends with `? shortcuts`, and the search button, the panels button and the feed's expand button give theirs in their titles and `aria-keyshortcuts` (the title names the first key that works, `aria-keyshortcuts` every one: the search button says `/` and Ctrl K, or Ctrl K alone). Single-key hints go while single keys are off.
- **Back control** (system + planet views, top-left under the project card or
  above it): `← Universe` / `← Orion System` style button.
- **History bar** (all views, fixed bottom): Play/Pause, `1x`/`10x`/`100x`/
  `1000x`, historical clock, scrubber, and exact `LIVE`. Existing sidebar,
  summaries, and planet tabs remain above it at 1200×720. The bar of a window 1280 px wide or
  less at 100% text, or as narrow in layout px at a larger text size (a container query on its own
  width), closes up: less room between its parts, narrower buttons, no `PROJECT STARTS` caption. Seeking atomically
  reseeds the store; returning LIVE installs a fresh tracker snapshot.
- **While you were away** (`app/away/`, `styles/away.css`). After at least one minute away
  from LIVE (window blur or hidden), recorded activity or outstanding requests put one button
  in the timeline's inactive Play and Speed slot. Nothing opens or navigates automatically.
  A dialog gives the interval, affected projects, distinct agent IDs and project-relative files,
  verified edits, turns newly signalled ready for review, and up to three agent names per project.
  Counts use the sequenced live build, activity and ship updates, never feed copies or replay.
  Each absence holds at most 64 projects, 256 agents and 4,096 file identities (512 characters
  apiece). Partial counts are marked. File identities are discarded on return.
  Needs you now follows the live Fleet order (first 12, with total). Locate marks the ship,
  Review opens its project, and Replay from first edit uses the existing history controls,
  refreshing an out-of-date index on request. Unavailable history leaves the report usable.
  Close or Esc keeps the report. Dismiss, a new meaningful absence or a store reseed retires it.
  The only saved value is a timestamp (`agent-universe.last-visit.v1`, cleared on return).
  After relaunch, project last-activity timestamps and current waits are available from the
  snapshot. Closed-interval edit and completion counts are explicitly unknown.
- Status dot colors: Building `#4da3ff`, Exploring `#a78bfa`,
  Gathering Resources `#ffb454`, Scanning `#34d399`, Delegating `#f472b6`,
  Planning `#facc15`, Working `#94a3b8`.
- Provider colors (`AUR.PROVIDERS`): Claude terracotta `#d97757`, Codex pearl
  `#f2f0ea`, generic Signal `#94a3b8`; a `local` ship of either provider is red
  `#ff3344` (`AUR.LOCAL_MODEL`). `AUR.shipColor(ship)` and `AUR.shipTint(id,
  provider)` both resolve local, so hulls, agent rows and focus mode agree. The
  chrome says it too: a fleet row ends with the ship's `model` (`.agent-model-tag`,
  "Local · <model>" in `--local` red when local), the focus telemetry appends it to
  the provider, and the universe legend lists "Local model".
  Missing provider values in legacy fixtures normalize to Claude; raw/unknown
  values normalize to Signal.
- Fleet hulls (`assets/ships/fleet-v3`) carry authored hull maps the app keeps
  as baked (`hull_white`, `hull_grey`, `hull_dark`). The ship color is the
  hull's trim lighting: `accent_livery` (stripes, chevrons, collars) and
  `engine_glow` emit it over a dark surface (Claude terracotta, Codex pearl, a
  local model red; linearized for the PBR slot, at 1.5x so a line outshines the
  lit hull) and the system view's glow pass blooms them. The root's unlit
  evidence material carries the exact hex. `window_light` is a cool lit pane
  and `canopy_glass` keeps its authored smoke with stronger reflections
  (`materialRole` in `ships/livery.js`). Every fleet material gets a
  procedural studio environment for reflections; the system and planet views
  add a viewer-relative key and rim that only ship meshes see
  (`AUR.shipLights`).
- Main Claude/Codex ships fly the `aur-fleet-v3` rank ladder in
  `assets/ships/manifest.json`: the hull is the highest rank whose `minBuilds`
  the ship's `builds` has reached (Scout 0, Workhorse 5, Capital 20, Flagship
  60); the hull files' display length grows 1.9× over the ladder, and the
  models that fly these ranks have sizes of their own (below). A drone flies the first rank
  at `AUR.DRONE_SCALE` of its size. Ship size is one policy (`AUR.SHIP_SIZE`
  per view, `AUR.fitShip` with a pixel floor so a hull sized to its planets
  still reads from the default orbit). The floor (`minPx`) is the least a
  hull one fleet unit long is drawn at, and every rank keeps its own length
  against it, so the ranks keep their scale, one against another: under the
  floor the yard (1.9 units) is drawn at 1.9 times `minPx` and a Scout
  (`AUR.SCOUT_LENGTH`) at about a quarter of it. This is the owner's choice
  of size, true to the yard's scale in every view. A drone is the one
  exception to that scale, and the owner's choice too: under the floor it is
  drawn at its rank's size, a Scout's, so it stays as easy to see as one,
  and at `AUR.DRONE_SCALE` of it only nearer than the floor reaches (a drone
  flies a Scout's hull until it has a model of its own). In a system and on
  the map the floor holds for any ship more than a few units from the camera,
  which is nearly all of them at any zoom, so a ship keeps one size on screen
  there (measured on a 1180 px high view: a Scout about 5 px in a system and
  3 on the map, the yard 38 and 23); only a ship passing close by the camera
  at the nearest zoom of a small system is drawn larger, at its true size.
  The chase camera, opened from the fleet list, is what shows a ship close.
  - **Instancing.** Each hull is one file. Every view draws its ships as
    instances of a hidden template, one per hull file and palette (the
    provider's, or local red), in one draw per part. An instance shows its
    template's material, visibility and lights, so the template carries the
    light layer. On the lightless map every hull file lights itself faintly,
    one with no far file too, and so does a far file a near view steps down
    to; the near views light their hulls.
    Babylon sorts a template's ships as one, at the template's place (the
    scene origin, where the sun's glow is too), so every template carries an
    `alphaIndex` of `Infinity`, past the default (`Number.MAX_VALUE`) that
    every other mesh keeps: a faded fleet draws after every other blended mesh
    (the sun's corona and glow, the planets' shells), wherever its ships are.
    A template uploads its ships' matrices only when a pass draws another
    list of ships than its last upload of the frame, or draws the template
    itself, not before each part's draw in each pass (on WebGPU, where each
    pass keeps its own buffer, Babylon's own rule stands);
    `test/ship-assets-hulls.test.js` guards it.
  - **Focus fade.** `AUR.ships.fade(scene, visibility, apart)` shows every
    hull at `visibility`, written on the templates, and a hull built later
    starts at it. The ship `apart` names (`{ shipId, visibility }`) shows its
    own: above 0 on a template of its own unless it is the fleet's, at 0
    disabled where it is. Focus mode fades the fleet to 0.16 and shows the
    followed ship at 1 from outside and 0 from inside, then restores 1. A ship
    is rebuilt exactly when it must move onto or off a template of its own
    (onto one when it is shown apart above 0 at a visibility other than the
    fleet's, off it when it is shown at the fleet's); hiding or showing a ship
    that stays on the template it has rebuilds nothing. Focus mode shows one
    ship apart at a time, so entering or leaving focus rebuilds at most one
    hull and following another ship at most two. A ship whose rebuild fails
    keeps the hull it has, drawn exactly when the fade shows it and at the
    fade's visibility as far as that hull allows, and is rebuilt at a later
    fade. An opaque hull material gives its transparency mode up, because
    Babylon ignores a mesh's visibility while its material is set opaque or
    cut-out. No flown hull has a blended material in full, its glass included;
    a cut-out would keep its mode and not fade, and no hull has one.
  - **Triangle budget.** Past its budget a ship keeps its dart, or its current
    hull when a promotion does not fit, a near view first trying the hull's far
    file when it has one: 2.7M in a system or planet view, which
    holds thirteen ships of the top rank (the Breakwater yard, 196,672
    triangles), sixty-six of the two below it (Petrel with its survey ring,
    40,840) or 153 of the first (Petrel, 17,544), and 3.72M on the universe
    map, which holds eighteen, ninety-one or 212. A hull is
    checked in the step that builds it, so ships
    waiting on one container keep to the budget, and a request that ends while
    it waits (its dart gone, its swap superseded) loads and builds nothing more.
  - **Promotion.** `AUR.ships.refresh(scene, ship)` swaps the hull inside the
    asset root the scene already holds; `app/boot.js` calls it after
    `ship-updated` and `build` events, and the new hull lands as the fade shows
    the ship.
- A rank can be flown by a ship model built in code instead of a file
  (`AUR.shipModels`, `ships/models.js`). A model lists the ranks it
  `replaces`, lowest first, each as the manifest hull whose rank it takes and
  its size there (`{ hull, size }`, its longest side in fleet units, one when
  not given), and flies in those hulls' ranks (`selectHull` asks
  `AUR.shipModels.inPlaceOf`); the frozen manifest is unchanged. A model with
  several ranks flies the first as its id and a later one
  as `<id>-<n>`, n counting the model's own ranks from 1 (the ringed Petrel's
  Capital, its second, is `petrel-ring-2`), so a promotion between two of them
  rebuilds the hull at its new size, while every rank keys the same container
  and template. Petrel
  (`ships/petrel/model.js`) flies the Scout rank, so it is also every drone;
  the same build with its survey ring fitted (`petrel-ring`) flies the
  Workhorse and Capital ranks. Breakwater
  (`ships/breakwater/model.js`), a drydock with four Petrels parked on its
  berths, flies the Flagship rank, as wide as the fleet shows that hull long
  (1.9), its landing decks up and its north berth as its nose. The fleet is
  drawn to the yard's scale, so a Scout in flight is as long as a Petrel
  parked on a berth (the yard draws its parked ships at 0.475 of its own
  units, and its size here takes that in): the Scout is 0.256 fleet units
  long, the Workhorse the same Petrel with its ring (0.32 across the ring, its
  longest side), and the Capital the ringed ship drawn 1.24 times larger
  (0.39). So every rank
  of the Claude and Codex fleets is a model, and the manifest's hull files
  load only for a rank a model has not taken.
  - **Container.** The ship is built and merged into one mesh
    with a sub-mesh per finish, because every mesh of a hull is placed and
    culled once per ship. A part the build instances (the yard builds one
    quadrant and one Petrel, and instances each three times) becomes a mesh
    of its own first, since a merge takes no instance; a part that uses
    instanced values (a color per instance, say) is refused, and so is a
    build that merges into no mesh, each by name. A build stalls the page
    while it runs (the yard about 0.45 s the first time in a run of the app,
    and, when every scene built it again, about 0.26 s each time after), and
    every view makes a scene of its own, so a model is built once in the
    app's lifetime: `ships/recipe.js` keeps what the build left (the merged
    hull's vertices, each finish as Babylon serializes it, the maps the model
    painted, as canvases; about 59 MB once all three models have flown), and
    a later scene makes the hull from that, with materials and maps of its
    own, in a fraction of the time (the yard in about a tenth). Every hull
    made that way draws from those same kept arrays and canvases, so nothing
    writes to a model hull's vertices or paints on its maps once it is built.
    A model whose hull cannot be kept whole (a finish that is not PBR, or one
    holding a map that was not painted on a canvas) is built in every scene,
    and the log says so once. So is a model whose kept hull fails to be made:
    what was kept is dropped, and that scene and every scene after build the
    model. A scene's models are made one at a time, each in a task
    of its own with a frame's gap before it. The reflections a model's
    finishes were tuned under are made once per scene, for every model
    finished under them, and are the scene's. From there a container goes
    the way of a hull file's container (the hull entry `inPlaceOf` returns
    carries the `model`, which tells the two apart), so all the ships of one
    model and palette draw in one draw per finish (the bare and the ringed
    Petrel are two models). Like a file's container it owns the materials and
    textures it was built with, so disposing it releases them; the BRDF
    lookup texture a scene's first PBR material makes stays the scene's. A
    model registers under an id and for ranks no other model has, and flies
    under ids no other does: one that does not is refused, and nothing of it
    is registered.
  - **Finishes and light.** A model keeps the finishes it was authored with:
    its materials reflect its own probe and use their own tone curve (ACES).
    In the views that light their ships, three fixed lights are all that
    reaches a model hull (`AUR.shipModels.LAYER`: the model lights include only
    that layer and every other light of the view excludes it, since a material
    draws four lights at most; the fleet's key and rim stay on
    `AUR.SHIP_LAYER`).
  - **Ship color.** It is still trim lighting, never hull paint: the model
    lists its trim by material name, and each is copied once per palette as a
    light in the ship color (a number: `TRIM_LIGHT` for a lamp, lower for a
    wide surface that should glow as a lit panel) or, for `{ lamps: <the color
    its emissive map is painted in> }`, keeps its surface and has that map show
    the ship color, at the level of the emissive color's brightest channel, so
    lamps the art lights in a tint of their own show it too (Petrel lights its
    guide lamps in grey and its ring's inspection rail in amber). That divides
    one color out, and the glow pass reads the map without linearizing it, so
    a map painted in other colors as well takes `halos: true`: its copies wear
    one grey copy of the map (each pixel's luminance, made once per model and
    scene and released with the hull materials) and emit the linear ship color
    scaled so the lamps keep that level. The frame and the glow then show the
    ship color wherever the map paints: the rail's lamps, the darker amber
    halos its map paints around them (as much dimmer as the art paints them),
    and the glow of both, which takes the hue the trim lights glow in.
    `AUR.shipModels.trimLight` is that light, and the fleet's livery stripes
    and nozzles are made by it too. Breakwater has no plume, so its lights carry
    the ship color: its work lights are lamps in it, its ochre finish
    (the rails round its berths, the conduit under its rim, and its small
    fittings: airlock hinges, mast collars) glows in it as lit panels, and
    its windows show the rooms the art lights behind them in it (the map read
    in grey, as the ring's rail is, their lamps at the level the art lights
    them to). Its parked Petrels wear the trim they fly in.
- A model's `source/` folder is generated: `node scripts/import-ship.mjs <ship>
  <source folder>` converts the ship's ES modules to page scripts that register
  with `AUR.shipModule` (one file per module, run on first use, so page load
  builds nothing), and writes `source.json`: the source commit, each module's
  hash, exports and the hash of the file generated from it, and a fingerprint
  of the built ship's geometry (each part's vertices and where the part
  stands) and of each variant the script names for the
  ship (a call on the built ship: Petrel's `ring` is `setRing(true)`), each of
  which the script first proves equal to what the original modules build.
  A ship built on another ship's modules borrows them (Breakwater imports the
  Petrel's from the folder beside its own): they are not converted a second
  time, each must be the module the lender's `source.json` records, and the
  borrower's converted files ask for the lender's (`use('petrel/<module>')`),
  so the lender's scripts and adapter load first. Never edit those files: change the ship at its source and run the script
  again (`--check` reports whether they are current); it prints the script
  tags `index.html` needs. `test/ships-source.test.js` holds the committed
  files to those hashes, rebuilds the ship and each variant from them and
  compares the fingerprints.

## 5. Universe view (`3.universe-map-view.png`)

- Backdrop: `assets/skyboxes/skybox-001.png` (2048×1024 equirectangular) via
  `BABYLON.PhotoDome` (size 1600), universe-only texture level `0.028`, plus a
  ~2500-point starfield (PointsCloudSystem or small billboards). Keep it dark —
  the mockup is near-black. The galaxy gate measures it over the clear centre of
  the frame: median luma ≤ 24 and p90 ≤ 48 (of 255).
- Each project = a **mini solar-system glyph**:
  - Emissive sun sphere; diameter ~ `1.2 + log10(totalBytes+1) * 0.35`.
    Sun color from seed: pick from `#ffb454, #ff7a59, #dfe6ff, #ffd27d, #9db8ff`.
  - Soft corona behind the sun in its colour: a billboard on the shared soft disc,
    excluded from the glow layer.
  - 2–3 thin elliptical orbit rings (LinesMesh circles, alpha ~0.25, tilted
    slightly toward camera like the mockup).
  - 3–5 tiny planet dots on the rings (deterministic from seed).
  - Label above: `PROJECT: <NAME uppercased>` — GUI TextBlock linked to the sun.
- Render every project glyph; never hide systems to solve label crowding.
  Labels use a deterministic, 6px-padded screen-space collision pass. Priority
  is hovered project → question/permission → galaxy → online project → recent
  idle project. The pass clips to the canvas area outside fixed DOM chrome,
  reveals a hidden project label on hover, allows more recent idle labels as
  the camera zooms in, and reruns only when camera/viewport, hover, project,
  galaxy, or ship state becomes dirty.
- **Deterministic galaxy layout** (persistent universe — same every launch):
  group projects by their additive `galaxy.key`. A galaxy is a spiral: two to four
  arms (by member count) twisting out from a core, sized as if its systems sat a step
  apart along them. The systems scatter through that disc instead of lining the arms:
  core to rim loosely by recency (the most recently active lean toward the core, with
  neighbours in the ranking mixing freely), each at the first of its own seeded spots
  that clears the systems placed before it (a roomy spacing first, then a minimum,
  else the clearest spot), and lifted within the
  disc's thickness (a bulge at the core, thicker in wider galaxies). A lone system sits
  at the centre. The same layout for the same activity history; a project drifts
  inward when it is worked on. The largest galaxy anchors the
  cluster and each other one touches a placed galaxy at the free slot nearest the
  cluster's centre, with a positive gap; every galaxy is lifted and tilted on its own
  pivot, which everything of its rides: the glyphs (and so their ships, pulses and
  labels) and the body.
- **Galaxy body**: a spiral galaxy, after the Sidereal observatory. `galaxy-field.js`
  computes an emission/dust atlas over the disc (cloudy logarithmic arms from the
  galaxy's spiral phase, a warm core, star-forming knots, dust lanes inside the arms,
  the arms leaning toward the galaxy's colour) and draws the resolved stars from it; the
  systems scatter through the disc on their own, so the light winds as a galaxy's does
  while neighbouring systems stay a spacing apart. The renderer gives each galaxy a
  non-pickable volume box (the region mesh) that raymarches the atlas with a luminous
  bulge and dust extinction, and one point cloud of stars dimmed by the dust column in
  front of them; both are children of the pivot in the field's local frame scaled to the
  radius, rebuilt only when the radius or the graphics quality changes (the atlas pixels persist across view
  switches in `AUR.app.state.galaxyFields`), added to the scene (so glyphs inside stay
  legible) and outside the glow layer. No star is larger than the smallest sun
  (`AUR.SUN_DIAMETER_MIN`) or 12px. The pivot carries the label anchor, the camera
  bounds and the colour proof; a faint outline and a `GALAXY: <LABEL> · N SYSTEMS`
  label sit on it. Exposure is a design value; the backdrop luma budget above is a
  ceiling it clears. Graveyard is muted and peripheral.
  Galaxy and project labels share the 6px screen-space
  declutter pass. Camera framing uses the world-space bounds of every outline, lift
  and tilt included, and fits them below the top bar, between both side rails and above the
  timeline as they sit at their default sizes (`AUR.app.defaultPanelRoom` in
  `app/panels/resize.js`: `--rail-l`, `--rail-r` and `--dock-h` with their margins, at the
  current text size), whatever is showing now and whatever the viewer's At launch choices are.
  Opening, folding, hiding or resizing a panel never moves or scales the map. A fit keeps the camera's angles, so it gives the same camera however often it runs.
  ArcRotateCamera keeps
  wheel zoom + drag rotation and a dynamically sufficient radius clamp; the sky dome
  (1600 across) grows with a big world, so the camera zoomed all the way out stays inside it
  wherever the target is panned. Right-drag pans
  along the ground (`mapPanning`), the ground following the pointer at any zoom, and the
  target stays within the galaxies' footprint; only a left-click opens a system, and a
  double-click on open space re-fits every galaxy. A layout change, a window resize or a
  text-size change re-fits only while the viewer has not zoomed, panned, turned or tilted the
  camera.
- States: system with ≥1 ship = "online" (brighter, sun pulse, label full
  opacity). Idle = normal dim. `exists: false` = derelict (very dim, ~40%
  opacity, no pulse).
- While the Go to palette has a query (or the directory has one, or the GitHub
  filter is on), matching system glyphs and labels brighten through those same
  state materials and nonmatches dim, in view behind the palette's light
  backdrop; closing the palette, clearing or leaving the universe restores the
  ordinary online/idle/derelict appearance. Behind the backdrop a label still
  keeps clear of the chrome, as it does with the palette shut, and of the
  palette's own box: a hit test skips the page a modal dialog makes inert, so
  `scene/universe/labels.js` tests the boxes of the elements that take the pointer (measured
  when the dialog opens or closes or the window changes size, and again every 300 ms it stays open).
- Ships: every live ship = its hull (a dart until it loads) cruising outside
  its project's glyph rings (slow orbit, gentle bob), instanced per provider.
  Drones smaller. On `ship-spawned`: warp-in grow; `ship-departed`: removed.
- Events: `build`/`activity` → that system's sun does a quick pulse.
  `project-added` → glyph grows in from zero.
- Interaction: hover glyph → highlight + pointer cursor; click → zoom/fade
  transition into system view.
- Summary card: `UNIVERSE SUMMARY` — Systems / Agents / Online
  (online = distinct projects with ≥1 ship). The view title's line reads
  `<n> solar systems · <m> online`.

## 6. Solar system view (`2.solar-system-view.png`)

Data: `AU.getSystem(projectId)`, through `AUR.fetchSystem` (`util.js`): `null` when main has no
such system, its answer has no `planets` list, or the call throws, which it logs. For `null` the
route logs that and shows the universe instead (`app/route.js`).

- Backdrop: `AUR.addSky` (`scene/sky.js`), a cube baked offline by `scripts/bake-sky.js` from the
  author's Sidereal Deep Field shader (region The Veil): nebula gas, dust and stars in one
  `assets/skies/<look>/<size>/` set of six WebP faces, in the Settings look at the graphics tier's
  face size (`RENDER_QUALITIES[].sky`: 1024 · 1536 · 2048). A new look or size loads beside the
  one shown and replaces it once ready, one load at a time: a change asked for mid-load starts
  when that load ends. The stars are baked in, so the view adds no runtime
  starfield, unless no faces load at all; then `AUR.addStarfield` stands in.
- Orbit rings: one `AUR.orbitRing` per planet, all under one node that is disabled while
  Settings has them off.
- Central sun: the emissive `StandardMaterial` sphere `sunMat`, with the
  photosphere from `worlds/sun.js` injected by a material plugin: granulation
  (fading in as the sun grows past 60 px on screen; none on the low tier),
  sunspot belts, faculae, limb darkening and reddening, and a soft ACES clip
  that keeps the star's colour (30 % of the way to a hue-preserving clip, so pale
  suns keep their tint). It is tinted by `sunMat.emissiveColor`, which the subtle
  pulse drives. In the glow layer the sun is dark: the view's
  `customEmissiveColorSelector` gives it the neutral colour, so it adds no glow
  but hides the glow of ships behind it. A corona and a wider glow billboard
  (additive, sorted by distance with the planets' shells) surround it.
- Planets: one per `planets[]` entry, on concentric orbit rings
  (LinesMesh circles, like the mockup's grid rings). Orbit radius by index
  (e.g. `10 + i*6`); diameter `1.1 + sqrt(files + builds*5) * 0.18` clamped
  [1.1, 4.5]. Surface: a generated world (`worlds/material.js`) whose class,
  seed, palette and hue come from `AUR.worldProfile` (the class by
  `1 + fnv1a(project.id + ':' + name) % 31`, the index that once picked a PNG).
  Its equirectangular maps come from the `worlds/` workers: a placeholder at
  once, then 256 (low) or 512 wide, the three biggest planets first. Lit from
  the sun; rings on about half the gas giants; no cloud shell here. The hovered
  planet's detail map is prefetched for the planet view. Slow orbital motion, varied speeds
  (0.02–0.08 rad/s, deterministic per planet). Planet label (name) appears on
  hover; keep labels for 2–3 largest planets always on, like the mockup.
- Asteroid belt: ring of instanced small rocks (one low-poly mesh +
  `thinInstance` transforms), count `min(beltDensity*4, 300)`, placed in an
  annulus between two middle orbits, slow rotation.
- Ships (only ships where `ship.project === projectId`): the hull of §4 (a dart
  until it loads) + name label (GUI, always visible, like `Claude-1` callouts in
  the mockup) + an exhaust plume from each stern nozzle (the `exhaust` part
  reads them off the hull's `engine_glow` islands, or takes them from
  `AUR.shipModels.nozzles` for a model, and a model that names none, as the
  Breakwater yard does, trails nothing; a dart trails from its tail). Modes: `patrol` outside the last orbit and the
  belt; on `build` → `flyto` (`AUR.MOTION.flyToSeconds`, arcing over the belt
  and the largest planet) to a standoff beside the `bucket` planet → `hold`
  (~2.4s, a thin emissive beam, a fifth of a Scout's length across at its ship's
  full scale when it is made (`AUR.shipScale`: the ship's own, or the pixel
  floor's where that is larger, never the smaller size a warp-in or an activity
  flash draws it at); planet pulses 1 → 1.15 → 1) → `return` to the
  ring (`AUR.MOTION.returnSeconds`). The `bucket` planet is the one whose `key` the build
  carries (`AUR.planetOfBuild`; the view keeps its planets by name). On `build` with
  `isNew: true` and no such planet: re-fetch `AU.getSystem` (the view's `systemData` follows),
  one request at a time and once more for a planet that started while one was out, grow the new
  planet in from zero, feed shows planet formation. An answer is drawn only while the app still
  shows the view in the stream it was asked in (`ctx.shown`). A fetch that fails is not tried
  again, unless a planet started while it was out, which is a new reason to ask once more. Until
  the answer to a request made after the last planet started comes back while
  the app shows the view in the stream it was asked in, or the view is built
  again, the view stays behind: its system is not handed to a planet, which fetches its
  own. A planet that cannot be built, when the view opens or later, leaves no ring, globe,
  shell, material or label behind and gives its maps back to the map service (a world's own
  `dispose()`, `worlds/material.js`, which never disposes the blank texture its scene shares); it
  is logged once and does not stop the others, and the next re-fetch builds it again. A folder is
  one planet whatever its casing: one renamed in case only keeps the globe it has, under the name
  it was drawn with, until the view is built again; a key gets a second globe only when the
  answer lists it twice.
  On `activity`: brief thruster flash.
- Project card (top-left, panel): `PROJECT: <NAME>`; rows: `STATE` (any ship
  Building → `Building` in accent blue; else the busiest ship status; no ships →
  `Dormant`), `BUILDS <totalBuilds>`, `LAST SIGNAL <relative time>`; plus an
  `Open Folder` button → `AU.openProject(id)` and a LIVE-only `Open Terminal`
  button → `AU.openTerminal(id)` (both hidden when `exists` is false). History
  replay keeps the terminal action visible but disabled. The renderer supplies
  only the project ID, or the exact ship ID from the agent-focus overlay, a Needs
  you row, Shift N or a notification; main
  resolves and revalidates the live working directory and session. A project with
  one live agent focuses that session, several agents require selecting a ship,
  and a dormant project opens a new shell. Unavailable session terminals report
  failure without opening a substitute shell. Drones use their known parent.
  (The mockup shows a fake progress %; we deliberately show honest metrics in
  the same visual style.) In the system view the card also holds the repository
  status (`components/project-vcs-status.js`): `BRANCH`, `WORKTREE` (`Clean` or
  `<n> uncommitted`) and `PULL REQUESTS`; a vcs status that is `unavailable`
  for any reason but `NOT_REPOSITORY` reads `Status unavailable` in `WORKTREE`,
  with no count on the card or the project markers, no `GITHUB` / `LOCAL ONLY`
  badge, and `Not fetched` in `PULL REQUESTS`.
- TASKS panel (system view only, below the project card): reads the trusted
  project's root `GOALS.md`, shows open/total checklist progress, and supports
  adding, toggling, or removing manual goals. Removal is confirmed and uses an
  exact line/text check so stale views cannot delete a different entry;
  internally tagged agent goals remain protected. It refreshes every 10
  seconds so external agent edits appear without reopening the view; prose and
  source line endings in the file are preserved.
- IDEAS panel (global command rail): captures root-level to-do ideas before a
  project is selected. In LIVE mode the user can assign one to an existing
  project (the picker's lines are `A.projectSubtitles`: name, then galaxy, repository,
  branch and path; projects that share a name lead with the end of the path that tells
  them apart), which idempotently adds an internally tagged `GOALS.md` item and
  starts Codex. Any idea that is not mid-start or mid-run can be removed after
  confirmation; removing an assigned one also drops its unfinished tagged
  `GOALS.md` line when the project is reachable. The task shows Agent working while correlated work
  is active and Ready for review after successful agent completion marks it
  checked.
- Summary card: `PROJECT SUMMARY` — Active Agents / Building / Gathering /
  Exploring (counts of this project's ships by status; Scanning counts as
  Exploring).
- Interaction: hover planet → highlight + label; click planet → planet view.
  Back button → universe.

## 7. Planet view (`1.planet-view.png`)

Data: `AU.getPlanet(projectId, name)`, and the project's system alongside it for the planet
card's solar-system totals: the system view hands over its own when the planet is clicked there
(`ctx.openPlanet(projectId, name, system)`), and any other way in fetches it
(`AUR.fetchSystem`, which the system view's refetch uses too: `AU.getSystem`, or `null`). The system view hands over none while its own is
behind a planet that has just started. The app holds it in `S.planetSystem`; when there is
none, those rows show `—`; a `build` with `isNew: true` in the open planet's project fetches it
again, one request at a time (`A.refreshPlanetSystem`), and one that arrives while the planet
is still opening does so as soon as it has opened (`A.requestPlanetSystem`,
`A.planetSystemOpened`). An answer is drawn only if no route was asked for and no stream adopted
since it was asked for (`S.routeRequestGeneration` counts both, so a seek into history never
shows the live system on the planet it reopens) and the card still shows that project. A fetch
that fails follows the system view's rule: not tried again, unless a planet started while it was
out. The view and the route take the planet's name from the answer
(`PlanetData.name`), not from the name asked for.

- Large generated world (same class rule) filling ~60% of view height, slow
  rotation about a tilted axis, the atmosphere shell, clouds on oceanic worlds on
  the high tier, rings on ringed giants. Its detail map (1024 or 2048 wide by
  tier) lands after the view opens; the scene stays unready until it is bound or
  6 s pass, or a travel's camera takes it (§2). 1–2 small rocky moons with their own maps. The system view's baked sky (`AUR.addSky`)
  as backdrop.
- This project's ships orbit the planet with name labels.
- Left panels (stacked):
  1. `PROJECT: <NAME>` mini-card (state + builds and the same folder/terminal
     actions as in system view).
  2. `PLANET: <NAME uppercased>` card, in plain words — status dot `Active` (ships present) or
     `Dormant`; a line saying what the globe is drawn as (its class from `AUR.worldProfile`:
     Rocky world, Gas giant, Ice world, Volcanic world, Oceanic world) and what the planet stands
     for (`a folder in <project>`, `the top-level files of <project>` for `(root)`, or, when
     `procedural`, `no folder on disk` for a project without one and `no builds here yet` for a
     stand-in of a project whose folder is there); rows `FILES`, `SIZE` (KB, MB or GB),
     `SUBFOLDERS`, `FILE TYPES` (top extensions, `MISC` shown as `other`), each `—` where main read
     no folder (`A.planetFolderCounts`), and the line says why from the planet's own data: the
     `procedural` lines above (its numbers invented), `· no longer on disk` (`folderRead: 'gone'`:
     a build bucket outlives its folder), `· could not be read` (`folderRead: 'none'`: there, and
     locked or failing just now), or `· history keeps no file counts` (`folderRead` absent: REPLAY
     never reads the disk); `FILES` and `SIZE` end in `+` when the read stopped short
     (`folderRead: 'partial'`: past 600 files, 300 folders or five levels, where a folder left
     unread counts only if it or a folder below it holds a file, at most 100 of them looked into;
     or a folder below the planet's, or a file's size, that could not be read), and a floor is
     rounded down (`0 KB+`, never `< 1 KB+`); then `BUILDS (FILE EDITS)`:
     `THIS PLANET`, `WHOLE SOLAR SYSTEM` (the project's `totalBuilds`) and a bar of the planet's
     share, a whole percent that is never `0%` of a planet with builds (`< 1%`) nor `100%` of one
     without them all (`> 99%`); then `SOLAR SYSTEM`: `PLANETS` (the planets the system view
     draws, `8 of <planetTotal>` when the project has more, from `S.planetSystem`) and `AGENTS`. A
     `build` event with the open planet's `key` raises its count in place.
- No tab bar: the mockup's `Overview … Scans` row was dropped because its tabs did nothing.
- Summary card: `PLANET SUMMARY` — Agents / Files / Subfolders / Builds.
- Back button → system view.

### Living Planets

Every planet opens on its normal globe with its moons, ships and panels. In LIVE the renderer
remembers each ship's latest verified write by project and folder. A ship has a selectable
orange bracket on the globe while its file has a retained plot. Markers wrap with space
between them and scroll within the globe at capacity. A new edit can move a marker but
cannot navigate. Completion, departure and a new snapshot clear it. History, procedural
stand-ins and folders without a file log have no landing controls.

Selecting a marker takes the camera from the chosen point on the globe to that ship's lot.
The ground and globe share a planet route. Camera travel (§2) blends the outgoing frame
into the arrival. Back returns to the saved orbit before leaving for the system.
The site uses `scene/planet/landing.js`, `scene/planet/surface.js`, the shared models in
`settlement/` and the live file readout in `app/surface.js`. The first moon appears above the ridge.
The landing site, ship and utilities are scenery. Each occupied plot is a project-relative file
in the retained log. It gains a deck at 1, 2, 4, 8 and each further doubling of its edits.
Intervening edits refit the rooftop equipment. Two cranes can work simultaneously. Further
edits queue by path and preserve the current assembly until its last stage. The camera
follows the chosen ship until the viewer takes the controls. The animation illustrates work
and never generates edits. The cap limits new plots, leaving existing ones free to grow.
Select a building for a local inspection replay. Escape returns to live activity, then to orbit.

## 8. Debug / shots contract (grading depends on this — get it exact)

`npm run shots` launches with `--shots`. Main will send view names via
`AU.onDebugView(cb)`. On each:

- `'universe'` → show universe view.
- `'system'` → open the system for the best demo project: `exists === true`
  with the most recent `lastActivity`.
- `'planet'` → open that same system's largest planet.
- When the requested view has actually rendered (first frame after scene ready —
  e.g. `scene.executeWhenReady` then one `onAfterRenderObservable` tick), call
  `AU.debugReady()`. Main then waits ~1.8s (animations settle) and captures.

On the system view the shots run also opens the SHIP'S LOG (it starts folded), picks the first
planet line that holds a planet chip (what a viewer sees: the rows wait in closed Timelines) and
captures `shot-system-log.png` before the asteroid preview, then lets it go; `ux-state.json`
records what it found as `shipLog` (`shown`, `open`, `sessions`, `rows`, `planetLines`, `picked`,
the rows and planet lines pressed, and each filter chip with its `aria-pressed`).

Also: `app/boot.js` must catch and `console.error` any async boot failure — renderer
console is forwarded to stdout in shots mode and scanned by the grader.

A frame that throws is dropped and logged with its error's name (`frame failed: TypeError: …`). The
log is a bounded sample to find the fault by, not a record of every error: a scene's first error,
then each whose text differs from the last one logged, five per scene at most. Its text is cut
where the message starts to name an absolute path or a URL, and at 200 characters. A test mode
counts each renderer line its error scan matches (`RENDERER_ERRORS` in `src/main/window.js`, which names `TypeError` and `ReferenceError` among others) as a renderer
error, so a frame that throws such an error fails that mode, on purpose.

Every test mode starts only after the driver's `prepare` step (`src/main/harness/driver.js`) has
called `AUR.app.holdTravel()`, so its navigations cut as they did before camera travel, for the
page's lifetime, whatever the Camera travel setting says, and without storing anything. A hold
that fails is logged, and the mode runs anyway.

Item-02 adds a second test-only main-process mode:
`electron . --polish-test --polish-output=<dir>`. It reads renderer state only
to locate projected pick targets, then uses real Electron pointer input for
sun → system, Open Folder, planet → planet view, and both Back transitions.
Open Folder is recorded instead of launching Explorer in this mode. It writes
seven screenshots plus `result.json`; normal launch and `--shots` behavior stay
unchanged.

Item-06 adds `electron . --history-test --history-output=<dir>`. It owns
isolated Claude/Codex fixtures, drives the real history DOM controls at
1200×720, proves epoch isolation and background live catch-up, and writes four
screenshots plus bounded `result.json`. It never reads the real profile.

Item-07 adds `electron . --control-test --control-output=<dir>`. It owns an
isolated live/history fixture and an injected recording launcher, drives the
real project/history controls at 1200×720, proves LIVE-only behavior, exact session
targeting and safe Windows Terminal fallback arguments, and writes two screenshots plus a bounded
`result.json`. It never reads the real profile or opens a real terminal.

## 9. Performance guardrails

- Target 60fps idle on integrated graphics: ≤3000 starfield points (the universe map; the
  system and planet views draw one baked sky cube instead, about 34, 75 or 134 MB of GPU memory
  with mipmaps at 1024, 1536 or 2048, and two of them while a new look or size replaces the
  one shown), belt via
  thin instances only, one GlowLayer per scene max, no per-frame allocations in
  observables (reuse Vector3s), dispose scenes fully on view switch
  (`scene.dispose()` and drop references).
- A camera travel keeps two scenes alive, each with its meshes, textures, GUI layer and glow
  layer (a system's sky cube beside the universe's galaxy volumes), from the moment the next view
  is built until the task after the travel ends, or only until it ends when a route or agent focus
  ends it to build a view of its own (§2). Planet-map requests are not doubled: the universe makes
  none, a system and its planet's view share one job for the same map, and each view's epoch closes
  with its scene. On the synthetic profile (Balanced and High, two runs each) the overlap lasted
  1.07–1.28 s out of a system and 1.63–1.96 s into one, and the camera started moving 0.18–0.35 s
  after the click out of a system and 0.42–0.64 s into one; 1.08–1.12 s and 0.17–0.20 s out of a
  planet, and 1.33–1.48 s and 0.09–0.20 s into one. The new view's build, first draws and
  readiness come before the camera moves (§2): until it is ready to draw, the new scene is drawn
  first in each frame and the view left over it, so its texture loads and shader compiles are paid
  while the picture is still, and those of a mesh added once the camera moves are paid before the
  swap, not at it. A travel's clock advances at
  most 0.1 s a frame, so a slow frame stretches a travel rather than jump it; its timings are in
  that clock. The swap waits for the new scene to be ready to draw (its sky loaded, its meshes
  compiled) at most 1 s past the swap point, then swaps anyway. A travel whose clock has not
  started 1.2 s after the click ends where it stands, and one whose clock has started ends once none
  of its frames has run for 1.2 s (§2). A travel adds one camera and one
  post-process to the scene it flies in; its radial streak samples less below High. From the
  first travel on, the engine keeps one streak for the graphics tier that is never drawn
  (`AUR.keepTravelStreak`), so the streak's shader stays compiled: Babylon frees a shader once the
  last pass using it goes, and compiling it again took 4–15 ms each travel on the development machine.
  It is disposed when Settings picks a new graphics tier or a Camera travel choice that turns
  travel off, and at a test run's hold; the next travel keeps a new one.
- Graphics tiers trade frame rate for detail: each sets the share of the display's
  pixels the engine renders (`setHardwareScalingLevel`), the galaxy volume's raymarch
  steps (a `STEPS` define), the share of resolved stars and the face size of the system and
  planet views' sky. GUI labels keep their size and
  layout at every tier (`AUR.guiLayer` sets `renderScale`) and soften with the scene below
  High; star points stay capped at 12 display pixels. Test-mode runs keep their
  storage in an in-memory partition, so they render the default tier and default panels
  whatever the viewer saved.
- Textures are 1–5MB PNGs; load per scene, never re-fetch in a loop.
- The event stream can burst (a batch per second per active session). `update()`
  must be O(batch) for ordinary ship/activity events and never rebuild the
  scene. A project add or galaxy-changing project update may trigger one
  coalesced pure layout/region reflow after the whole batch while reusing every
  existing glyph root. Overlay DOM re-renders only affected sections.
- Dense-universe label layout is dirty-driven. Do not allocate/reflow label
  candidates on idle frames; camera movement, resize, hover, and relevant
  store updates are the only invalidators.
- History indexing uses at most 256 KiB each from a candidate's head and tail,
  retains at most 50,000 newest effective sources, and captures immutable byte
  lengths. Replay streams only to the selected cursor, caps lines at 1 MiB,
  yields after bounded I/O, emits batches of at most 256, and never writes a
  transcript or persistent universe state. Generic Signal content is never
  read and is therefore not replayable.

## 10. Assets manifest

- `assets/planets/planet-001.png` … `planet-031.png` and `planet-031-bump.png` —
  the authored planet library. It no longer feeds the renderer: since kit 15
  every planet and moon is generated by `src/renderer/worlds/` (equirectangular
  surface, emission, cloud and ring maps for the rocky, gas, ice, volcanic and
  oceanic classes, in a 160 MB LRU that outlives scenes), and no renderer source
  names `assets/planets`.
- `assets/asteroids/asteroid-001.png` … `asteroid-003.png` with matching
  grayscale `-bump.png` source heights and Babylon-ready `-normal.png` maps —
  dedicated 512×512 cratered rock surfaces for the three deformed asteroid
  archetypes. Babylon materials consume the RGB normal maps, not raw grayscale.
- `assets/skyboxes/skybox-001.png` … `skybox-012.png` — 2048×1024 true
  equirectangular, for PhotoDome. Only skybox-001 is drawn, by the universe map.
- `assets/skies/<look>/<size>/<face>.webp` — the system and planet views' sky: six cube faces
  (px py pz nx ny nz) per look (vivid · soft · distant · faint) and tier size
  (1024 · 1536 · 2048), WebP at quality 0.95, baked by `npx electron scripts/bake-sky.js`.
  `assets/skies/manifest.json` records the bake settings and every face's bytes and SHA-256;
  `test/scene-sky.test.js` holds the folder to it and to a 20 MB budget.
- `assets/palettes/palette-001.json` … `palette-012.json` — named color trios:
  `{ name, descriptor, colors: [hex, hex, hex], loreSentence, kind }` with
  `kind` one of `ship | station | system` (4 of each). OPTIONAL, not graded:
  you may pick one by `fnv1a(id) % 12` to tint suns/ships or flavor tooltips;
  the §4 palettes remain the default.
- `assets/manifest.json` — index of the library (id/file/type/tags per asset);
  use it if you want to enumerate assets instead of hardcoding counts.
- Paths from `index.html` are `../../assets/...`.
- Missing something (ship sprite, icon, texture variant)? Do NOT generate,
  download, or inline large data-URI art — use a procedural/geometric fallback
  and log the want in `kit/ASSET-REQUESTS.md`.
