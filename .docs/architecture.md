# Architecture — Agent Orrery

How the codebase is structured **today**, written for someone who finds it confusing.

- Snapshot: `main` after the 2026-10-07 cleanup (PRs #14–#22) and the fleet-v2 ships (2026-10-10).
  PR #11 had already split the old 2,217-line `src/main/main.js` into small files. Older
  notes and commit messages still quote line numbers in the old `main.js`; §5.3 maps those to
  where the code lives now.
  The October 2026 file split then turned `tracker.js` and `replay-source.js` into façades over
  `src/main/live/`, `src/main/history/` and the shared `src/main/universe/`, and split the large
  renderer files; every source file is now 400 lines or fewer.
- Visual map: open [`architecture.html`](architecture.html) in a browser (works offline from disk).
  Deep links: `#trace=live|replay|ideas|terminal|git`, `#node=<id>` (e.g. `#node=tracker`), `#hot`, `#theme=light|dark`.

---

## 1. The one-minute version

Agent Orrery is an Electron desktop app that **watches** Claude Code and Codex work and
draws it as a universe. It never controls the agents (two narrow exceptions in §3).

- The **main process** (Node, `src/main/`) polls the transcript files that Claude Code and Codex
  already write to disk, turns them into a model (projects, ships, planets), and pushes small
  **event batches** to the window.
- The **preload** (`src/preload.js`) is the only door between the two halves: it exposes
  33 methods on `window.AU`, each a named IPC channel `au:*`.
- The **renderer** (browser, `src/renderer/`) keeps a copy of the model in one shared state
  object and draws it with Babylon.js in one of three views: universe → solar system → planet.

| Thing on screen | Comes from |
|---|---|
| Solar system (sun) | A project folder (one per working directory) |
| Galaxy | A group of projects that share a parent folder |
| Starship | A live Claude (neon purple) / Codex (blue) session, red on a local model; its hull class rises with the edits it has made |
| Drone | A Claude subagent (`Task`/`Agent` tool call) |
| Planet | A top-level folder inside the project; it grows as the agent edits files in it |
| Halo / "needs you" | A ship waiting on a question or permission |

```mermaid
flowchart LR
  subgraph Disk["Your machine — inputs"]
    CL["~/.claude/projects/*/*.jsonl<br/>+ */subagents/agent-#lt;hex#gt;.jsonl (live, edits only)"]
    CX["~/.codex/sessions/**/*.jsonl"]
    SG["Signal folders (providers.json)<br/>metadata only"]
    PD["Project folders<br/>dirs → planets · GOALS.md · .git"]
  end
  subgraph Main["Main process — src/main (Node)"]
    TR["tracker.js + live/<br/>live model, polls every 1–3 s"]
    RS["replay-source.js + history/<br/>history index for playback"]
    SV["services<br/>IDEAS queue · GOALS.md · git/GitHub · launchers"]
    WR["wiring<br/>app-context · replay-control · ipc/* · window"]
  end
  BR["preload.js<br/>window.AU — 33 methods"]
  subgraph Ren["Renderer — src/renderer (browser)"]
    APP["app/boot.js + app/*.js<br/>shared state · panels · routing"]
    VW["scene/universe / system / planet<br/>Babylon.js views"]
  end
  UD[("userData JSON<br/>universe-state · root-tasks · task-runs")]
  EXT["External programs<br/>git · gh · wt.exe / Terminal · codex"]
  CL --> TR
  CL --> RS
  CX --> TR
  CX --> RS
  SG -->|stat only| TR
  PD --> TR
  TR -->|events| WR
  RS -->|events| WR
  SV --> WR
  SV <-->|read / write| PD
  SV -->|spawn| EXT
  TR <-->|every 60 s| UD
  SV <--> UD
  WR <-->|"IPC au:*"| BR
  BR <--> APP
  APP -->|"update(batch)"| VW
```

---

## 2. App versus scaffolding

Most files in this repo are **not** the app. Only `src/` ships; everything else is art, tests,
or the record of how the app was built.

| Folder | Files (tracked) | Size | What it is | Part of the running app? |
|---|---|---|---|---|
| `src/main/` + `src/preload.js` | 134 | 21,660 lines JS (1,634 of it test harness) | Main process | **Yes** (harness runs only with test flags) |
| `src/renderer/` | 140 | 19,515 lines JS + 3,551 HTML/CSS | Renderer (UI + 3D) | **Yes** |
| `assets/` | 553 | ~370 MB | Planet / skybox / asteroid textures, ship GLBs | Partly — see §8 |
| `test/` | 255 | 46,347 lines JS | Unit tests (`npm test`, Node's runner, no Electron) | No |
| `kit/` | 26 | — | Kit tooling, three pending kits **and** 15 regression gate scripts | No (gates matter, see §9) |
| `scripts/` | 23 | — | One-step setup (run by the root `Install Agent Orrery.cmd` / `.command`), ship generators, the fleet-v2 LOD build, launcher shortcuts, demo screenshots and their synthetic profile, a VCS UI lab, the browser demo's build and its feed's capture | No |
| `docs/` | 15 | — | Feature notes and plans; four of them are also gate fixtures | No |
| root | 18 | — | README, AGENTS.md (CLAUDE.md imports it), CONTRIBUTING, SECURITY, LICENSE, NOTICE, CITATION.cff, `package.json` + lockfile, `tsconfig.json`, the two `Install Agent Orrery` launchers, git config, 3 mockup PNGs | Mockups are the visual "gold samples" |
| `.github/` | 9 | — | CI (Ubuntu + Windows), the outside-PR check, the browser demo's Pages deploy (started by hand only), Dependabot, CODEOWNERS, PR and issue templates | No |
| `web-demo/` | 3 | — | The browser demo's own files: the `window.AU` stand-in, its stylesheet and the recorded feed (`scripts/build-web-demo.mjs` puts them beside a copy of the renderer) | No |

Generated and ignored: `.shots/` (gate screenshots), `kit/done/*/output/` (old gate evidence),
`node_modules/`.

---

## 3. Where does feature X live?

Start here when you want to change something. Paths under "Main process" are relative to
`src/main/`, paths under "Renderer" to `src/renderer/`.

| Feature | Main process | IPC (`au:*`) | Renderer | Persisted in | Checked by |
|---|---|---|---|---|---|
| **Universe / system / planet views** | `tracker.js` façade over `live/` (`live/system-view.js` `getSystem`, `getPlanet`); `ipc/register.js` | `snapshot`, `system`, `planet`, push `events` | `app/route.js` (routes), `app/boot.js` (event routing), `app/store.js` (`applyEvent`), `scene/universe/*.js`, `scene/system/*.js`, `scene/planet/view.js`, `scene/common.js` | `universe-state.json` (build counts) | `kit/grade.mjs`, polish + galaxy gates |
| **Galaxy grouping** | `universe/galaxy.js`: `deriveGalaxy` (live), `historyGalaxy` (history) | in project payload | `galaxy-layout.js`, `scene/universe/galaxies.js` | — | `grade-galaxies.mjs` |
| **Claude / Codex / Signal / local providers** | `provider-adapters.js`, `live/claude-source.js`, `live/codex-source.js`, `live/codex-startup.js` (what the Codex startup scan could not see), `live/signal-source.js`, `live/ollama-source.js` (models loaded in the loopback Ollama server), `live/claude-records.js`, `live/provider-records.js`, `live/drift.js` (format canary) | push `events`, `snapshot.warnings` | `util.js` (`PROVIDERS`, colours), `app/panels/feed.js` (pinned warnings), `ship-assets*.js` (hulls) | `providers.json` (Signal config, read-only) | `grade-providers.mjs` |
| **Needs-attention + desktop notifications** | `live/attention.js` `classifyAttention`; `attention-notifier.js` raises the notification and answers its click (`tracker.js` `answerAttention`) | `ship-updated` events, `attention-answer` | `app/boot.js` (passes `attention-answer` on), `app/chrome.js` agent list, `app/chrome-hud.js` Needs you panel and `answerNeedsYouNotification`, halos in scenes | — | `grade-attention.mjs`, `attention-notifier.test.js` |
| **Ship's log** (each live session's trail of crumbs) | `trail/log.js` (`tracker.trail`): `trail/recorder.js` follows the Tracker's event batches into `trail/store.js`, every crumb through `trail/crumbs.js`; `trail/disk.js` (`trail/format.js`, `trail/watched.js`, `trail/cutoffs.js`, `trail/versioned.js`, `trail/folder.js`, `trail/lock.js`) saves it; `trail/words.js` words it for the window (`tracker.trailView`, attached in `replay-control.js`), what each session did by `trail/did.js`, both with `trail/plain.js`'s small words; `ipc/trail.js` saves a project's whole log as Markdown (`trail/markdown.js`) and reads or changes its recording level, which `trail/settings.js` keeps (1, signals only; 2, a session's title too: `transcripts/claude.js` `claudeTitle` reads Claude Code's title records, `live/claude-records.js` keeps the newest on the tail, a tail begun past its file's start through `seekTitles`, and sets it on the ship as `title`); `app/panels/log/level.js` is its Settings pane; shapes in `types/trail.d.ts` | `system` (`trail`), push `events` (`trail`, LIVE only), `trail-export`, `trail-settings` | `app/panels/log/panel.js` (SHIP'S LOG, Export .md), with `did.js` (what a session did), `timeline.js` (its rows) and `route.js` (its route button); `app/panels/log/level.js` (Settings > Ship's log); `scene/system/view.js` `markPlanet` and `showRoute` (`scene/system/route.js`) | `trail/YYYY-MM-DD.json`, `trail/forgotten.json`, `trail/trail.lock`, and `trail-settings.json` beside `universe-state.json` (the app only; test modes keep them in memory); an export writes a `.md` file the owner picks | `trail-store.test.js`, `trail-settings.test.js`, `trail-log-level.test.js`, `trail-recorder.test.js`, `trail-disk*.test.js`, `trail-cutoffs.test.js`, `trail-lock.test.js`, `trail-format.test.js`, `trail-versioned.test.js`, `trail-watched.test.js`, `trail-words.test.js`, `trail-did.test.js`, `trail-log.test.js`, `trail-view.test.js`, `trail-markdown.test.js`, `ipc-trail.test.js`, `app-panels-log-*.test.js`, `scene-system-route.test.js` |
| **History playback (scrubber)** | `replay-source.js` façade over `history/`, `replay-control.js` | `replay`, push `replay-state` | `app/playback.js` (history bar), `app/replay.js` (epochs, `issueReplay`), `app/history-metrics.js` (test metrics) | nothing (index in memory) | `grade-history.mjs`, `replay-source.test.js` |
| **Open Terminal** (LIVE only) | `ipc/terminal.js` → `terminal/` (target, focus, launcher), `path-safety.js` | `open-terminal` | `app/project/control.js`, `app/agent-focus.js`, `app/chrome-hud.js` (Needs you rows, Shift N, notification clicks) | — | `grade-control.mjs`, `terminal-*.test.js`, `ipc-terminal.test.js` |
| **Open folder / GitHub link** | `ipc/register.js` (inline handlers) | `open`, `open-external` | `app/project/control.js` | — | `ipc-register.test.js` |
| **Per-project TASKS panel** (`GOALS.md`) | `ipc/tasks.js` → `goals.js` | `tasks-get`, `task-add`, `task-set-done`, `task-remove`, push `tasks-changed` | `app/project/tasks.js` | `<project>/GOALS.md` | `grade-tasks.mjs`, `task-runs.test.js` |
| **IDEAS queue → start Codex** (LIVE only) | `ipc/root-tasks.js` → `root-task-coordinator.js`, `root-tasks.js`, `task-runs.js`, `agent-launcher.js`, `goals.js` | `root-tasks-get`, `root-task-create/remove/assign/retry`, push `root-tasks-changed` | `app/ideas.js`, `app/ideas-list.js` | `root-tasks.json`, `task-runs.json`, `GOALS.md` | 4 unit test files |
| **Project search + ALL PROJECTS list** | — (renderer only) | — | `search-core.js`, `app/project/search.js`, `app/project/search-rows.js`, `app/project/directory.js` | — | `grade-search.mjs` |
| **Git / GitHub status markers** | `vcs-status/`: `collector.js` (git, with `runner.js`, `config-list.js`, `repository.js`, `walk.js`, `gitlinks.js`, `tracked-folders.js`), `github-metadata-provider.js` (`gh`), `service.js` (cache), `controller.js` (wiring) | push `project-vcs-status-changed` (from `replay-control.js`), `vcs` field in snapshot | `components/project-vcs-status.js` + `.css` | memory only | `vcs-status-*` tests |
| **Find a moved project** (settings dialog) | `ipc/project-paths.js` → `project-paths.js`, `live/project-edits.js` | `project-paths-scan`, `project-path-locate`, `project-path-apply` | `app/project/settings.js`, `app/project/missing.js` | `universe-state.json` `pathOverrides`, `pathIds` | `project-paths.test.js`, `ipc-project-paths.test.js`, `live-project-edits.test.js` |
| **Add folders, forget projects** (settings dialog, project card) | `ipc/project-roster.js` (built by `ipc/project-paths.js`) → `tracker.js` → `live/project-edits.js` (`live/forgotten.js` reads the record a forget saves) | `project-add`, `project-forget`, `project-forget-many` | `app/project/settings.js` (Add folders…), `app/project/missing.js` (ticks, Forget selected…), `app/project/forget.js` | `universe-state.json` `projects`, `pathIds`, `forgotten` (a forgotten record keeps a project away) | `ipc-project-roster.test.js`, `live-project-edits.test.js`, `live-forgotten.test.js`, `app-project-missing.test.js`, `app-project-forget.test.js` |
| **Universe export / import** (settings dialog) | `ipc/backup.js` → `live/backup.js` (the format; the merge through `tracker.js`) | `universe-export`, `universe-import` | `app/project/backup.js` | a JSON file the owner picks; an import merges into `universe-state.json` and the IDEAS queue | `ipc-backup.test.js`, `live-backup.test.js` |
| **First-person ship cockpit** | — | — | `app/agent-focus.js`, `scene/system/view.js` `focusShip`, `scene/system/focus.js`, `assets/*.png` | `localStorage` | `agent-focus-hologram.test.js` (source text) |
| **Ship 3D models** | `live/ships.js` + `live/builds.js`, `history/apply-record.js` (each ship's `builds` count); `universe/ships.js` `createShipRecord` | `builds` on every ship | `ship-assets.js` (manifest, rank → hull, far / near file per view, triangle budget), `ships/livery.js` (livery), `ship-assets-hulls.js` (instanced hull templates), `ship-assets-api.js` (`AUR.ships`: in-place `refresh`, focus mode's `fade`), `ships/` (models built in code: Petrel flies the Scout rank, and with its survey ring the Workhorse and Capital ranks; the Breakwater drydock flies the Flagship rank) + `assets/ships/manifest.json` + GLBs; `app/store.js` `refreshShipHulls` | — | ship tests, `grade-ships.mjs` |
| **Headless test modes** (`--shots`, `--polish-test`, …) | `flags.js`, `harness/fixtures.js`, `harness/driver.js`, `harness/metrics.js`, `harness/modes/*.js` | `debug-view`, `debug-ready` | `app/route.js` `handleDebugView` | `.shots/`, `result.json` | every dynamic gate |

---

## 4. The process boundary

```
 main process (Node, full OS access)          preload            renderer (sandboxed browser)
 ─────────────────────────────────────        ───────            ────────────────────────────
 ipcMain.handle('au:snapshot', …)   ◄── invoke ── AU.snapshot()    ◄── app/boot.js boot
 webContents.send('au:events', …)   ── push  ──► AU.onEvents(cb)   ──► app/boot.js routeEvents
```

- Window (`window.js`): `contextIsolation`, no Node integration, `sandbox: true`.
- `window-security.js` blocks navigation and pop-ups and denies every web permission,
  `notifications` included: main raises the desktop notifications (`attention-notifier.js`).
- Every `ipcMain.handle` (all registered in `ipc/register.js`) checks `trustedMainFrame` from
  `ipc/guards.js` first. Exception: `au:debug-ready` (renderer → main `send`, used only by
  `harness/modes/shots.js`) has no frame check.
- Transcript content is **untrusted input**: the parsers in `transcripts/` reduce records to
  structural signals (a Claude tool call still carries its file path and up to 60 characters of
  pattern or description, which live shows as `detail`), `isLocalProjectPath` rejects UNC /
  device paths before any `stat`, and every spawn uses `shell: false`.

### IPC contract (all 33 bridge methods)

| `window.AU` method | Channel | Kind | Main-process handler | Used by (renderer) |
|---|---|---|---|---|
| `snapshot` | `au:snapshot` | invoke | `ipc/register.js` → `replay-control.js` | `app/boot.js` |
| `getSystem` / `getPlanet` | `au:system` / `au:planet` | invoke | `ipc/register.js` | `util.js` (`AUR.fetchSystem`, for the routes, the planet card and the system view's refetch), `app/route.js` (`getPlanet`) |
| `openProject` / `openExternal` | `au:open` / `au:open-external` | invoke | `ipc/register.js` | `app/project/control.js`, `app/agent-focus.js` |
| `openTerminal` | `au:open-terminal` | invoke | `ipc/terminal.js` | `app/project/control.js` (for the card, the cockpit and the Needs you rows) |
| `tasksGet`, `taskAdd`, `taskSetDone`, `taskRemove` | `au:tasks-get`, `au:task-*` | invoke | `ipc/tasks.js` | `app/project/tasks.js` |
| `rootTasksGet`, `rootTaskCreate/Remove/Assign/Retry` | `au:root-task*` | invoke | `ipc/root-tasks.js` | `app/ideas.js` |
| `projectPathsScan/Locate/Apply` | `au:project-path*` | invoke | `ipc/project-paths.js` | `app/project/settings.js`, `app/project/missing.js` |
| `projectForget`, `projectForgetMany`, `projectAdd` | `au:project-forget`, `au:project-forget-many`, `au:project-add` | invoke | `ipc/project-roster.js` | `app/project/forget.js`, `app/project/settings.js` |
| `universeExport` / `universeImport` | `au:universe-export` / `au:universe-import` | invoke | `ipc/backup.js` | `app/project/backup.js` |
| `trailExport` | `au:trail-export` | invoke | `ipc/trail.js` | `app/panels/log/panel.js` |
| `trailSettings` | `au:trail-settings` | invoke | `ipc/trail.js` | `app/panels/log/level.js` |
| `replay` | `au:replay` | invoke | `replay-control.js` | `app/playback.js` |
| `onEvents` | `au:events` | push | `app-context.js` | `app/boot.js` |
| `onReplayState` | `au:replay-state` | push | `replay-control.js` | `app/boot.js` |
| `onTasksChanged` / `onRootTasksChanged` | `au:tasks-changed` / `au:root-tasks-changed` | push | `app-context.js` / `ipc/root-tasks.js` | `app/boot.js` |
| `onProjectVcsStatusChanged` | `au:project-vcs-status-changed` | push | `replay-control.js` | `app/boot.js` |
| `onDebugView` / `debugReady` | `au:debug-view` / `au:debug-ready` | push / send | `harness/modes/*.js` | `app/boot.js` subscribes, `app/route.js` answers (test modes only) |

The `on*` wrappers return nothing, so listeners cannot be removed.

---

## 5. Main process (`src/main/`)

### 5.1 How it starts

`main.js` is 70 lines. Everything shared lives on one plain object, `ctx`:

```js
const flags = readFlags(process.argv);                 // flags.js
launch(flags, app, startApp);                          // single-instance.js: a second copy quits; a test mode never takes the lock
// startApp():
const ctx = createAppContext({ flags, fixtures });     // app-context.js: ctx = { win, tracker, replaySource,
                                                       //   activeSource, streamEpoch, services…, harness, start, cleanup }
ctx.replay = createReplayControl(ctx);                 // replay-control.js
ctx.ipc = { terminal, tasks, rootTasks, projectPaths, backup, trail } // ipc/*.js factories, each given ctx
registerIpc(ctx, { replay: ctx.replay, ...ctx.ipc });  // ipc/register.js: the 26 ipcMain.handle calls
app.whenReady() → installAppMenu(); ctx.win = createWindow(ctx);                // menu.js, window.js
                  attachWindowLife(ctx, { app });        // window.js: quitting, close-to-hide, second-instance, macOS activate
                  ctx.start();                           // build every service
                  ctx.tray = createTrayController(ctx, { testMode }); // tray/controller.js: null in a test mode
app.on('before-quit', ctx.cleanup);
```

`ctx.start()` builds the Tracker, ReplaySource, git / GitHub status, IDEAS queue and launchers,
then subscribes to Tracker and ReplaySource `events` and forwards the active one as `au:events`
(the Tracker's `trail` batches too, while LIVE).
No file under `src/main` keeps mutable state at file scope; each factory keeps its own state
in a closure, and anything shared is a field of `ctx`.

### 5.2 Module map

**Services** — what the app actually does:

| File | Lines | Shape | Job | Requires |
|---|---|---|---|---|
| `tracker.js` | 372 | `class Tracker extends EventEmitter` | Façade over `live/`: creates the one live model, runs its timers (five, and the Ollama poll), exposes `snapshot` / `getSystem` / `getPlanet`, and sends a notification's click at once (`answerAttention`). `tracker.projects`, `.ships`, `.files` are the model's Maps; `tracker.model` is the model itself; `tracker.trail` is the ship's log, read at `start()` before the first scan and fed every event batch before it goes out; `trailView` is a project's log in words for a system answer (LIVE by the project's id, from history by its path, the id `trailProjectId` finds; the export words the whole log through `trail.view`), and while the window shows LIVE (`trailShown`, which `app-context.js` gives it) a `trail` event follows each batch that changed the log, with the sessions it changed or let go; `trailLevel` reads the log's recording level, or saves and applies a new one (kept in `trail-settings.json` beside the state file for the app's own Tracker only) and sends what that changed | `live/*`, `trail/log`, `trail/settings`, `provider-adapters`, `universe/galaxy`, `universe/public-shape` |
| `live/model.js` | 116 | factory | `createLiveModel`: the LiveModel object every live module takes as its first argument (maps, counters, time windows, read limits); `TITLE_SEEK_BYTES`, the 256 KB before a startup tail in which a session's title is looked for | `live/state-file`, `live/forgotten`, `shared/build-histogram`, `shared/values` |
| `live/events.js` | 74 | functions | Event queue (`seq` assigned on queue), feed, one flush per scan / poll / sweep; `warnOnce`, a `warning` feed entry once a run, kept in `snapshot.warnings` (the drift canary's, the providers' and the ship's log's, each tagged for the console) | `shared/ids` |
| `live/attention.js` | 82 | functions | `classifyAttention` | `live/events`, `universe/public-shape` |
| `live/state-file.js` | 142 | functions | Load / save `universe-state.json` | `provider-adapters`, `shared/atomic-write`, `shared/values`, `transcripts/fields`, `path-safety`, `path-rule`, `live/saved-project` |
| `live/saved-project.js` | 73 | functions | `savedProject`, the one reader of a saved project (an entry of `universe-state.json` or of a backup): each field checked once, a plain-text name, whole counts (a total at least the largest bucket), buckets a build could start (`isBucketName`) and whether they were counted under a path (`bucketsCounted`); `validKey` for a key or name from a file | `build-buckets`, `shared/ids`, `shared/values`, `transcripts/fields` |
| `live/backup.js` | 162 | functions | Universe backups: `createBackup` (`universe-state.json` as the model stands, plus the IDEAS queue's ideas), `parseBackup` (the parts the import uses, a project's fields read as the state file's are; Security: a project id, and a `pathIds` value, only well formed, as every id the app makes is), `importProjects` (adds the projects the model lacks; one it has keeps its folder and the larger count of each folder through `mergeBuckets`; a folder it gives a project is marked unconfirmed; removes nothing) | `provider-adapters`, `path-safety`, `build-buckets`, `shared/ids`, `shared/values`, `transcripts/fields`, `live/forgotten`, `live/projects`, `live/saved-project`, `live/state-file` |
| `live/system-view.js` | 296 | functions | `getSystem`, `getPlanet` from the project folder on disk | `universe/planets`, `universe/public-shape`, `build-buckets`, `shared/hash`, `shared/values`, `path-safety` |
| `live/projects.js` | 334 | functions | Project registry: path → id (`projectIdForPath`, which agent discovery and Add folders share), display path, folder still exists; `takeProjectPath`, the one way a project takes a path; `leadPathKey`, a path's entry in the index; restores the projects a state file or a backup keeps; a folder a backup gave is not looked at until a transcript, a Signal watch entry's `projectPath` in `providers.json` or Ollama's home folder names it for the project, or the user picks it with Locate or applies a scan match to it (`unconfirmedPath`, `confirmProjectPath`) | `provider-adapters`, `path-rule`, `path-safety`, `build-buckets`, `shared/hash`, `universe/public-shape`, `live/events`, `live/forgotten`, `live/saved-project` |
| `live/project-edits.js` | 326 | functions | What the owner does to projects by hand: `remapProjectPath` points a missing project at the folder it moved to, `addProjectFolders` puts folders on the map, `forgetProjects` forgets one or many; each is saved to the state file before it shows. Locate and Add check a folder by one rule (`chosenFolder`, `assertFolderFree`), and either confirms a folder a backup gave. A folder chosen through a link is kept by its real path, and the path it was chosen through leads to the project too | `provider-adapters`, `path-rule`, `universe/public-shape`, `live/events`, `live/forgotten`, `live/state-file`, `live/ships`, `live/projects`, `path-safety` |
| `live/ships.js` | 221 | functions | Ships and drones: spawn, pending tool calls, departure | `provider-adapters`, `universe/ships`, `universe/public-shape`, `shared/needs-you`, `live/events`, `live/model` |
| `live/builds.js` | 55 | functions | One verified edit → one build in its top-level folder (an edit in a worktree of the project counts as the same path in the project: `projectFileOf`); one that no bucket holds carries no planet key; a Codex build counts the files its session has yet to count (`universe/builds`) | `build-buckets`, `shared/build-histogram`, `shared/values`, `universe/builds`, `live/events` |
| `live/claude-source.js` | 310 | functions | Finds Claude projects and which transcripts to tail; a tail begun past its file's start (`titleSeek`: startup, or cold then and resumed) looks back once for its session's title as it is first tailed (`seekTitles`), and a startup ship is given it (`titleShip`); looks for helpers (subagents) beside sessions and keeps their tails (`tailHelpers`), only in a `subagents` folder where its name says (`helperFolders`) | `provider-adapters`, `path-rule`, `path-safety`, `live/events`, `live/model`, `live/projects`, `live/ships`, `live/forgotten`, `live/claude-records`, `history/jsonl` |
| `live/claude-records.js` | 323 | functions | Reads new Claude text, applies each record; counts a startup tail's head for the canary on a poll; keeps the newest title of each kind on the tail (`claudeTitle`) and sets it on the ship as `title`, which the ship's log reads (`titleShip`: the name the person gave beats Claude's own); `seekTitles` reads the titles a tail began past, from the `TITLE_SEEK_BYTES` before it through the shared line reader, once, and the canary counts none of them; a title record names the ship in view at once (`claudeShipId`) | `transcripts/claude`, `transcripts/fields`, `shared/ids`, `path-rule`, `path-safety`, `build-buckets`, `universe/public-shape`, `live/events`, `live/model`, `live/projects`, `live/ships`, `live/builds`, `live/drift`, `history/jsonl` |
| `live/codex-source.js` | 283 | functions | Finds Codex rollouts, one tail per rollout (also across `archived_sessions/`); a thread's rollouts share its ship and its counted builds; at startup every rollout whose session it reads gets a tail at its end (one the startup scan could not see, at the first scan that reads it: `live/codex-startup`), kept while its file exists or a folder it lies under cannot be listed, so live keeps a record of counted builds for each such session on disk, within `universe/builds`' bounds (32,768 builds, the names of 2,048 files; about 400 bytes empty) | `provider-adapters`, `transcripts/codex`, `shared/hash`, `universe/builds`, `live/model`, `live/codex-startup`, `live/projects`, `live/ships`, `live/drift`, `history/jsonl` |
| `live/codex-startup.js` | 135 | functions | What the startup scan of Codex rollouts could not see: rollouts it could not read (whether it listed them, and their size then when the stat said; kept by file name when the name carries an id, so a mark follows a rollout that moves between session folders, else by path) and folders it could not list. Such a rollout gets, at the first scan that reads it, the tail startup would have given it, with the ship startup gives an active one: one startup listed, from where it ended then when that is known, else at its end; one under a folder startup could not list, at its end, unless it was made after the startup scan (the time in its UUIDv7 id, else its own `session_meta` time), so it was not there then and is read from its start | `path-safety`, `transcripts/fields`, `transcripts/codex` |
| `live/signal-source.js` | 65 | functions | Signal ships from file stats only | `signal-sources`, `provider-adapters`, `live/projects`, `live/ships` |
| `live/provider-records.js` | 209 | functions | Codex / Signal bytes → `adaptLine` signals → ships, pending calls, builds | `provider-adapters`, `shared/hash`, `universe/public-shape`, `universe/builds`, `live/events`, `live/model`, `live/projects`, `live/ships`, `live/builds`, `live/drift` |
| `live/drift.js` | 95 | functions | Format canary: lines read vs records the adapter recognises (`claudeRecordFacts`, `codexRecordFacts`) per tail, a tail begun at a file's end counting its head first; one `warning` feed entry per provider, named as `PROVIDER_NAMES` names it, through `warnOnce` (`live/events`) | `provider-adapters`, `live/events` |
| `live/ollama-source.js` | 315 | functions | Local model ships, Ollama adapter: one `GET /api/ps` on the loopback server every 5 s (body read under a byte cap); a red ship per loaded model in the `Ollama` system, activity when `expires_at` changes, kept alive while listed past its expiry, "unloaded" and server offline/online in the feed | `provider-adapters`, `path-safety`, `shared/hash`, `shared/ids`, `transcripts/fields`, `transcripts/model`, `universe/public-shape`, `live/events`, `live/projects`, `live/ships` |
| `trail/store.js` | 399 | factory | `createTrailStore`: each Claude Code and Codex session's crumbs in time order; a title set or cleared changes every day its session has a crumb on (`titleChanged`); repeated edits of one file merge, tool calls count per status; `retain` keeps the newest 180 days that have crumbs and at most 40,000 crumbs (the oldest day goes whole; the newest only loses its oldest crumbs, down to 39,900) and 2,000 a session; `onChange` hears every change with its session (a crumb added, merged or cut, a session dropped, a new title); a session's title is kept only while `keepsTitles` says the log records words, and only on a session that has a crumb; `restore` answers, for a session with a crumb left in its day file, whether the file's title is not the one the log keeps for the session now (none, at level 1), and a title it sets changes the days read before; `clearTitles` drops every title; `keyOf`, the key a session is kept by | `transcripts/model`, `shared/values`, `trail/crumbs` |
| `trail/recorder.js` | 227 | factory | `createTrailRecorder`: the live event batches as crumbs (enter, build, work, drone, wait, end), each in the trail of the project its event names (a ship that moves ends its visit in the old one); a session's title from its ship's record, which the store keeps only while the log records words; `retitle` titles the trails of the ships in view; reads no tool name, ship detail or event detail | — |
| `trail/crumbs.js` | 154 | functions | Security: the one gate for a crumb and a session header (whole times within bounds, known kinds, short plain-text fields, a project-relative file of 512 characters at most, a title only as one plain line of at most `TITLE_CHARS`, `titleOf`) | `shared/ids`, `shared/values`, `transcripts/claude`, `transcripts/fields`, `transcripts/model` |
| `trail/log.js` | 367 | factory | `createTrailLog`: the store, recorder, the recording level (`trail/settings`) and, when the Tracker gives it a folder (the app's own Tracker only, `trail: true`), the day files as the Tracker holds them, which wait, unread and unwritten, while the saved level is not known (`levelKnown`; `level` answers null then; a forget does not wait, and the log goes on at level 1 from it); each hook catches and logs its own failure once; once stopped, it writes nothing; a project at or above the home folder keeps nothing of where its edits are; what the viewer should see goes to `notice` (the Tracker's `warnOnce`); the log's revision (one per change); the panel's worded sessions kept (at most 1,000), each worded again only when its crumbs, its title, its ship in view, its parent's name or its project's path changed; `level`, and `setLevel`, which saves the level, then at 2 titles the sessions in view and at 1 drops every title, from memory and at once from the day files, each such session counted as changed so it goes out with the next updates (a save that fails throws: a move to 2 has then changed nothing, and a move to 1 holds all the same); `view` (a project's log in words: the panel's from what was kept, the export's every session afresh), `holds` (whether a project's log has a session), `atHome` (the home-folder rule, for the export's name) and `updates` (a `trail` event for each session changed since the last call, worded, or let go: none worded while the window does not show LIVE, and nothing built when nothing changed) | `path-safety`, `trail/store`, `trail/recorder`, `trail/disk`, `trail/settings`, `trail/words` |
| `trail/settings.js` | 78 | factory | `createTrailSettings`: how much the ship's log records, kept in `trail-settings.json` beside the state file (not in `trail/`, where nothing is read before the lock), a versioned file read through `readVersionedJson`: level 1, signals only; level 2, a session's title too; anything but a level 2 saved by this app (a missing file, one that is not a plain file, not this format, from a later version, an unknown level) reads as 1, with a warning unless the file is missing; a file that could not be read now is level 1 with the level `pending`, read again by `retry`; `set` writes the level synced (temp file + rename): a move to 2 holds only once written, a move to 1 holds at once, and a failed write throws either way; no file keeps it in memory from 1; `isTrailLevel` | `trail/versioned`, `shared/atomic-write` |
| `trail/words.js` | 333 | functions | The ship's log in words, the one wording for the SHIP'S LOG panel and the export, from a session's crumbs as `trail/reread.js` reads them by its project's path: a session's rows (a run of tool calls and edits is one row for the calls and one per planet, with its files; every other crumb a row), its route (`route`: the planets it edited, in order, a run on one planet one stop, the newest 30; `cut`: whether the log let go of some of the session it once held), how it ended, where one that did not finish left off, its stats line and span in local time, and what it did (`did`, `trail/did.js`); `projectSessions`, a project's sessions newest first with their parents' names; `projectLog`, a project's newest 20 sessions with their newest 30 rows and a row's first 6 files, and 12 planets in what each did (`EXPORT`: every session, row and planet and 50 files, for the export), with the total, each worded by `sessionView` or the log's kept wording; `panelId`, the hash a session is named by; Security: no project or session id, every outside name one plain line with a cap | `shared/values`, `trail/did`, `trail/plain`, `trail/reread`, `trail/store` |
| `trail/reread.js` | 62 | function | `readToday`: a session's crumbs as today's rule reads them, for its wording: a build crumb stored before an edit in one of the project's Claude Code worktrees counted as the same path in the project (`projectFileOf`) is worded with the file and folder a live build of that file gets now and the folder's planet key (the project's cap on buckets not applied), its file's separator kept (under a Windows path `/` tried first, then `\`; under a POSIX path only `/`), and no planet formed (the one it formed was `.claude`); a crumb with no file, one outside a worktree, and every crumb of a project with no path stay as stored; the store and its day files are never changed | `build-buckets` |
| `trail/did.js` | 126 | function | `didOf`: what a session did, from all its crumbs, the one shape the panel and the export draw: its edits by planet in the order first edited (a planet's distinct files newest first), then the edits no planet holds (those naming a file "off the map", those the home-folder rule kept no file for only counted), then its lines, only those with something to say: its other tool calls (counted by kind, worded as the Timeline's rows: a work crumb holds a count per status only; delegations past its drones only), its waits (on the user, closed ones timed, and stalls apart; an open one "now" only while its ending says so) and its drones (sent, came back, timed out); Security: an outside name stays in a field of its own, never in a sentence | `trail/plain` |
| `trail/plain.js` | 69 | functions | The log's small words, shared by `trail/words`, `trail/did`, `trail/markdown` and `ipc/trail`: a time of day and a day, a count, a capital, a duration, a file and a planet name as one plain line with a cap (`unnamed file`, `unnamed folder` when nothing is left), and what a tool call that is not an edit did (`callWords`, one wording for a Timeline row and the summary) with the counts of work crumbs merged (`addCounts`, `commonest`) | `shared/values` |
| `trail/markdown.js` | 113 | functions | `projectMarkdown`: a project's log in words as the Markdown file Export .md writes (a title, a section per day oldest first, a sub-section per session, what it did, then its rows as a list with times and files); Security: every outside name one plain line with a cap in a code span (`code`) whose fence outruns its backticks, so it makes no heading, list, link, image or HTML | `provider-adapters`, `shared/values`, `trail/plain` |
| `trail/disk.js` | 399 | factory | `createTrailDisk`: Security: the day files in `trail/` beside the state file, named only by day; reads them newest first (each through `trail/versioned`, at most 16 MB in all), writes a day again only once its crumbs or a title in it changed, after a forget, when a watched span ended and at the stop (temp file + rename), so a save with nothing changed writes no day file; a day over 4 MB loses its oldest crumbs; deletes the days the store drops and every older day file, and a day with only spans past the 180 days kept, each only when lstat finds a plain file under a name it makes; reads no day before the forget record (`trail/cutoffs`); sets an unreadable file aside, never writes over a newer version's, a link's or an oversized one; a day file dated after tomorrow at the load is read and merged once its day comes; reads, writes and deletes nothing in the folder until it is the log's own (`trail/folder`) and the lock holds this run's token at that load or save (`trail/lock`), and `notice` says when it does not; a run that takes over a killed run's lock ends that run's span where the lock last moved on; a forget before the load reads the day files first; it records a cutoff only for a project that can have crumbs on disk (one with crumbs in the store or that read, or any while a day file the store lacks is left, none could be read yet, or the forget's save could not write a day); a day file dated ahead needs none, its crumbs being later than the forget; the save that finds the record would pass 4 MB sets aside as `.unreadable` each day it could not read, left past the load's budget, or a forget's save could not write, and `notice` says how many (one that cannot be goes at the stop, but for one past the budget); a forget whose load throws still drops its projects from the store and keeps a cutoff for each; an unreadable forget record starts the log over (`trail/folder`); a delete that fails is tried again at the next save, the forget record keeping its cutoffs till then | `shared/atomic-write`, `shared/values`, `trail/crumbs`, `trail/format`, `trail/versioned`, `trail/watched`, `trail/cutoffs`, `trail/folder`, `trail/lock` |
| `trail/cutoffs.js` | 130 | factory | `createCutoffs`: Security: `trail/forgotten.json`, each forgotten project that can have crumbs on disk and when, never lifted (the state file's record is, once the project returns), so a day file a forget could not rewrite reads none of it back; read like a day file (`trail/versioned`): an unreadable one is set aside with the day files (`trail/disk`), and one that is a link, over 4 MB or from a later version, whatever its shape, keeps the log in memory; written synced to the disk before its rename, and never over the 4 MB it is read under: past it, only the cutoffs it is sure of (projects found with crumbs, and those the file held) are written, none when those alone are over it, the unsure ones stay unsaved as when the write fails, EFBIG is thrown, and the record is not tried again until it changes; keeps only an id and a time it reads back (a clock before 2000 forgets from 2000); a cutoff goes once no day file kept is as old as it | `shared/atomic-write`, `shared/ids`, `shared/values`, `transcripts/fields`, `trail/crumbs`, `trail/versioned` |
| `trail/folder.js` | 158 | factory | `createTrailFolder`: Security: whether `trail/` is the log's own plain folder now (lstat, and a real path that is the state folder's own `trail`, against a Windows junction lstat takes for a folder); deletes only a plain file, sets one aside under the first free `.unreadable` name (the forget record over its one copy) and says why not, a day file too (`setAsideDay`, silent on one already gone), and the days the forget record's cap sets aside, `notice` saying how many at each save that sets one aside (`setAsideCapped`); `startOver`, for a forget record the log cannot read: every day file set aside oldest first, then the record, and `notice` says so, or how many it set aside when one could not be; `dayName`, the names of day files and their copies | `path-safety`, `shared/values`, `trail/crumbs`, `trail/cutoffs`, `trail/versioned` |
| `trail/lock.js` | 182 | factory | `createTrailLock`: Security: `trail/trail.lock`, the process id, a token and the span start of the run that uses the folder, made exclusively (a write that fails deletes it), its change time moved on at least every 5 minutes; each load and save reads the token back, and a run that held it and finds another's keeps its log in memory; a run that finds it held before it ever held one looks again at each save and takes it over only if it is still as first found once it counts as left behind; one whose process is gone or is this process's own id, that last changed before the system started or over 15 minutes ago, or with no owner in it a minute after it was made, is taken over, and its span handed to the run that took it; given up at the stop while it is still the run's own | `shared/plain-file`, `shared/values` |
| `trail/versioned.js` | 48 | function | `readVersionedJson`: Security: a file of the log (a day file, the forget record, the recording level) read through `readPlainFile` under 4 MB, parsed, of the log's format and a version of 1 or more; one of a later version is answered as such before any shape check | `shared/plain-file`, `transcripts/fields` |
| `trail/format.js` | 120 | functions | A day file: `readDay` (through the gate in `trail/crumbs`; a session listed more than once is read as one), `dayText`, `fitDay` (a day over 4 MB drops its oldest crumbs), `sessionsByDay` | `transcripts/fields`, `trail/crumbs`, `trail/versioned` |
| `trail/watched.js` | 163 | factory | `createWatched`: when the app watched, per day; this run's span ends at a save more than 2 minutes after the last (the computer slept) or before it (the clock was set back); its days are written when it ends and at the stop, not as it goes; `close` ends a killed run's span where its lock last moved on | `trail/crumbs` |
| `replay-source.js` | 359 | `class ReplaySource extends EventEmitter` | Façade over `history/`: indexes all history once at startup; rebuilds the universe at any timestamp, from the nearest seek checkpoint | `history/*` |
| `history/options.js` | 107 | functions | Source roots and limits | — |
| `history/index-builder.js` | 295 | functions | Finds every transcript and records its time range from bounded head / tail reads | `provider-adapters`, `transcripts/*`, `shared/hash`, `history/jsonl`, `history/order` |
| `history/record-reader.js` | 265 | functions | Per-source cursors over the indexed byte ranges; 256 KB chunks, a read index into the cursor buffer, a shared pool of open handles; a record is ordered by its source's running time, and its signal keeps its own | `provider-adapters`, `history/jsonl`, `history/historical-line` |
| `history/jsonl.js` | 106 | functions | Line helpers, the bounded head read, and `HEAD_BLOCK_BYTES`, the head in which both models look for a Codex rollout's own `session_meta`; shared by the index, the reader and the live sources | `shared/values` |
| `history/historical-line.js` | 138 | functions | One line → history signals (Codex through `adaptLine`, parsed once; Claude read by history's own rules); a Codex record dropped for its timestamp still moves the adapter state | `provider-adapters`, `transcripts/*`, `shared/hash`, `history/jsonl` |
| `history/order.js` | 74 | functions | Deterministic record order: compare function and heap | — |
| `history/merge.js` | 78 | functions | k-way merge of the cursors | `history/order`, `history/record-reader` |
| `history/apply-record.js` | 167 | functions | Reduces one merged record into the historical model; a Codex build counts the files its session has yet to count (`universe/builds`), a Claude build once per tool call | `provider-adapters`, `transcripts/fields`, `shared/hash`, `universe/public-shape`, `universe/ships`, `universe/builds` |
| `history/model.js` | 318 | factory | The historical universe, its event batches, `getSystem` / `getPlanet` | `history/apply-record`, `universe/*`, `transcripts/fields`, `provider-adapters`, `build-buckets`, `path-safety`, `shared/hash`, `shared/ids`, `shared/values` |
| `history/checkpoint-plan.js` | 82 | function | Up to 32 checkpoint times that split the indexed bytes evenly | — |
| `history/checkpoints.js` | 292 | factory | In-memory seek checkpoints: capture, restore, a 64 MB budget, and a guard that redoes a seek cold when a checkpoint is stale | `history/checkpoint-plan`, `shared/values`, `universe/builds`, `path-safety` |
| `universe/galaxy.js` | 157 | functions | `deriveGalaxy` (live), `historyGalaxy` (history) | `provider-adapters`, `shared/hash` |
| `universe/planets.js` | 49 | functions | `systemData`, a system's public shape in live and history alike: its eight biggest planets, each with its key (`planetKey`), and `planetTotal` when it has more; `proceduralSystem`, the stand-ins of a project with no folders, and `isStandInName` | `build-buckets`, `shared/hash` |
| `universe/ships.js` | 55 | functions | `createShipRecord`; `assignModel`, a ship's model facts from any carrier of them | — |
| `universe/builds.js` | 122 | functions | `buildFilePath`: the string a value in a build's files names, for every Codex build in both models and every Claude build in history; `uncountedBuildFiles`: which files of a Codex build a session's record has yet to count, returned as project-relative paths, the rule live and history share (each file once per build id, or per time with no id; known by its project-relative path; up to `MAX_BUILD_FILES` per record; a failed build counts none); the record, a `CountedBuilds`, keeps the names of 2,048 files and 32,768 builds: past the first, the builds named longest ago forget their files' names and count no further file in it; past the second, the build named longest ago is dropped; `buildFeedLine`: the feed's line for a build in both models, the file's path cut to its last 120 characters | `path-safety`, `build-buckets`, `transcripts/fields`, `transcripts/codex`, `shared/values` |
| `universe/public-shape.js` | 83 | functions | `liveProject` / `liveShip`, `historyProject` / `historyShip`: the shapes the renderer receives | `universe/galaxy`, `provider-adapters`, `shared/hash` |
| `build-buckets.js` | 338 | functions | Build counts per top-level folder; one bucket and one planet key (`planetKey`) per folder where the project's names ignore case (`namesIgnoreCase`, the one rule for it: a path in Windows syntax, as containment has it), found through an index of lower-cased keys kept on each buckets object (`setBucket` is the only write); a planet's name is one plain path segment (`isPlanetSegment`) and a bucket's one a build can start (`isBucketName`), 10,000 buckets at most; `countBuild` answers the planet key a build is counted under (none when no bucket holds it) and whether it is new; `setProjectPath` is the only write of a project's path and folds its buckets by it (`foldBuckets`: casings added up when they were counted under a path, `bucketsCounted`, never past the project's builds); `mergeBuckets` joins a backup's buckets into a project's; `projectFileOf`: the file a build counts as, live and in history (a path inside `.claude/worktrees/<name>/` is the same path in the project) | `path-safety`, `shared/ids`, `shared/values` |
| `signal-sources.js` | 83 | functions | Which files a `providers.json` watch entry covers (listings and stats only) | `provider-adapters`, `shared/hash` |
| `provider-adapters.js` | 334 | pure functions | Provider names (and `PROVIDER_NAMES`, the names a person knows them by, for the warnings and the export), the cross-provider tool vocabulary (`classifyTool`), Signal config, `adaptLine`; re-exports the local-path rule (`path-rule.js`) | `transcripts/codex`, `transcripts/fields`, `path-rule` |
| `transcripts/codex.js` | 378 | pure functions | One Codex record → structural signals; the session a rollout's name gives and the key both models tell a rollout file apart by (`codexRolloutName`: from a name that gives an id alone, else from the leaf and the session the file's own session_meta names) and a rollout's own UUIDv7 id; rollout ownership and which session_meta is a rollout's own (`codexOwnMeta`, both models' head read); parent thread id; a UUID session id in lower case; `MAX_BUILD_FILES`, the most files one record of a build gives and live and history count | `transcripts/fields`, `transcripts/model`, `transcripts/codex-fork` |
| `transcripts/codex-fork.js` | 52 | pure functions | A forked Codex rollout's copied prefix: which CLI versions close it with an event naming the fork (`codexMarksForks`), and whether one is open after a record (`copiedPrefixAfter`), which the adapter in `transcripts/codex.js` asks | `transcripts/fields` |
| `transcripts/claude.js` | 213 | pure functions | One Claude Code record → structural facts for both models, a tool's file path checked there once (`safePath`); Claude's own tool vocabulary (`claudeTool`); a session's title from an `ai-title` or `custom-title` record, one plain line of at most 120 characters (`claudeTitle`, and `mayBeClaudeTitle`, the cheap test of a line before it is parsed) | `shared/ids`, `transcripts/fields`, `transcripts/model` |
| `transcripts/model.js` | 49 | pure functions | Is a session on a local model: Codex `model_provider`, Claude `message.model` | `shared/ids` |
| `transcripts/fields.js` | 74 | functions | `safeId`, `safePath`, `plainObject`, `firstTrimmed`, `fileLeaf`, `safeToken`, `sameId` for transcript fields | — |
| `task-runs.js` | 397 | `class TaskRunTracker` | Matches a launched Codex run to its ship; ticks the `GOALS.md` box when done | `goals` |
| `root-task-coordinator.js` | 398 | `class RootTaskCoordinator` | Assign / retry flow: write goal → start run → launch Codex | `goals` |
| `goals.js` | 371 | functions | Line-preserving `GOALS.md` parse / write (temp file + rename, refuses symlinks) | — |
| `root-tasks.js` | 364 | `class RootTaskStore` | IDEAS queue records and phase transitions → `root-tasks.json` | — |
| `agent-launcher.js` | 398 | factory → `{launch}` | Finds the native `codex` binary on PATH, spawns `codex exec` detached | `path-safety`, `shared/ids` |
| `vcs-status/github-metadata-provider.js` | 301 | factory | Open-PR counts via `gh api graphql` (batches of 25, 5 min cache) | — |
| `vcs-status/collector.js` | 278 | factories | One read: the repository looked at and its git folders walked, `git config --list` (remotes, filters and hooks to switch off), `git ls-files --stage` when the index changed (gitlinks, tracked folders), those checked, `git status --porcelain=v2 --untracked-files=no --ignore-submodules=dirty`; parses porcelain v2 | `path-safety`, `shared/values`, `vcs-status/runner`, `config-list`, `repository`, `walk`, `tracked-folders`, `gitlinks` |
| `vcs-status/runner.js` | 335 | factory | Runs git by the absolute path found on `PATH` (a quoted Windows entry too), once `git version`, asked in git's own folder, answers 2.38 or newer (and says whether it is 2.54 or newer; asked again when the program file changes), and a read runs that git or none, with no pager, hooks, file monitor, transport or lazy fetch, the attributes, excludes and order files pinned to the null device, the work tree and ceiling set, settings through `GIT_CONFIG_COUNT` (4 s timeout) | `path-rule`, `shared/values`, `shared/bounded-process` |
| `vcs-status/repository.js` | 400 | functions | The look before each git run: `.git`, gitdir file, `commondir`, alternates, includes, refs stores, links at the top of the git folders, the bare-repository probe (`findRepository`), and each gitlink's `.git` (one git surely takes for a repository; before git 2.54, with no extensions) and submodule git folder below `modules` (`checkGitlinks`), every path held to the local-path rule | `path-safety`, `path-rule`, `shared/byte-names` |
| `vcs-status/walk.js` | 133 | factory | Every link below the git folders, the alternates and the gitlinks' and submodules' git folders, held to the local-path rule (a linked folder's real path too) once a read, through promises, within caps (4,096 folders, 100,000 entries, 64 links) | `path-safety`, `path-rule`, `shared/byte-names` |
| `vcs-status/tracked-folders.js` | 61 | functions | Each folder the index tracks a path in, looked at through promises, parents first: a link must lead to a local path, one to a folder by its real path too (64 links at most) | `path-safety`, `path-rule`, `vcs-status/walk` |
| `vcs-status/config-list.js` | 124 | functions | Parses `git config --list --null --show-scope`: remotes, the filter and hook overrides, local values spelled as a share, starting with `%(prefix)` or climbing with `..` (the files the runner pins aside), and a submodule git folder named in the configuration | `shared/values`, `path-safety`, `path-rule` |
| `vcs-status/gitlinks.js` | 105 | functions | Streams `ls-files --stage -z` down to the gitlink paths and the tracked folders (at most 10,000); the index file's stamp | `path-safety`, `path-rule` |
| `vcs-status/service.js` | 313 | factory | 15 s cache, ≤4 concurrent reads, merges GitHub data | `shared/values` |
| `terminal/launcher.js` | 220 | factory → `{open}` | dormant-project shell: `wt.exe -d <cwd>` or `open -a Terminal` | `path-safety` |
| `terminal/target.js`, `focus.js` | <400 each | live target resolver; factory → `{focus}` | exact session (a Codex thread's newest rollout) → owning process → Windows console/tab/pane or macOS Terminal TTY; Linux unsupported | target: `provider-adapters`, `transcripts/codex`; focus: `provider-adapters`, `path-rule`, `terminal/process` (bounded runs of fixed native helpers), `terminal/macos` |
| `project-paths.js` | 167 | functions | Bounded folder search for a moved project (depth 6, 12k dirs, 8 s) | `path-safety`, `shared/byte-names`, `shared/values` |
| `vcs-status/controller.js` | 127 | factory | Tracker events → debounced (400 ms) per-project git refresh | — |
| `path-safety.js` | 395 | functions | Shared "is this a canonical local path / inside that path" checks, `relativeInside` (a root and a file in one path syntax); the disk walk: a root's links read and their targets checked before the root is (`followRoot`, `isRefused`, `isLocalDirectory`), and a root's real path through the same walk (`realLocalFolder`, `lookUpRealFolder`, `realLocalFolderAsync`), walked again with no link allowed before a process starts in it (`isRealLocalFolder`); a name read from disk is taken only as bytes that decode to the same text (`exactName`) | `path-rule` |
| `path-rule.js` | 213 | pure functions | The local-path rule, by the spelling only: `isLocalProjectPath` (refuses UNC / device paths, a `.` or `..` name, a drive path Windows reads as another one or as a DOS device, a POSIX path through a network automount, `/proc` or a top-level dot folder), `isLocalSpelling` (the same, `.` and `..` names aside, for a link target), `canonicalProjectPath` (project path keys), `keyedProjectPath` (the path a project takes), `pathFromKey`, `rootSpelling` (a root spelled for this host's disk), `isShareSpelling` (a share or device prefix), `platformPath` (the platform's path syntax) | `transcripts/fields` |
| `attention-notifier.js` | 162 | factory | Desktop notifications from the live batches: an agent whose attention goes from none to one that needs you, at most one per agent per 30 s and one per 10 s, live only, never in a test mode, no timeout; closed when that agent no longer needs you or departs; the latest 20 kept referenced; none while the tray's "Notify me when an agent needs you" is off (`enabled`); a click restores, shows and focuses the window (`showWindow`) and, in live, sends `attention-answer` | `shared/needs-you`, `shared/values`, `window` |
| `tray/controller.js` | 116 | factory | The notification-area / menu-bar icon, null in a test mode (no Tray, no settings read): tooltip and menu carry the live counts, rebuilt at most once a second from the batches `app-context.js` hands it (`observe`), a failed rebuild logged once per cause and tried again within the second, batch or no batch; a click (not on macOS) or Open shows the window; it adds no listener to the window, the app or the Tracker. It offers two choices except on Linux, and answers them: `keepRunning` ("Keep running when the window is closed", off by default; `attachWindowLife` asks it) and `notify` ("Notify me when an agent needs you", on); with no tray, or on Linux, they are off and on whatever was saved | `tray/settings`, `tray/status`, `tray/icon`, `shared/values`, `shared/throttle`, `window` |
| `tray/status.js` | 68 | functions | The tray's words: `countAgents` (every live ship runs; needs you by `needsYou`, the notification's rule), the status line, tooltip and menu template (no choices when the controller offers none) | `shared/needs-you`, `shared/app-name` |
| `tray/settings.js` | 76 | functions | `tray.json` in userData: `keepRunning` (off) and `notify` (on), each field read on its own, anything but a plain file within the cap (a link, a folder, a device, a file too large at the check, bad JSON) gives the defaults and is not opened or read when its kind or size says so, with a warning unless the file is missing; written atomically | `shared/atomic-write`, `shared/values`, `transcripts/fields` |
| `tray/icon.js` | 112 | functions | The tray image drawn in code: the shortcuts' orbit glyph at 1x, 1.5x and 2x, a black template image on macOS | — |
| `window-security.js` | 46 | functions | Navigation / pop-up / permission lockdown (every web permission denied), trusted-frame check | — |
| `shared/bounded-process.js` | 100 | function | One child-process runner with a timeout and output cap (git and gh) | `shared/values` |
| `shared/atomic-write.js` | 48 | functions | Temp file + rename write (`GOALS.md`, IDEAS and run stores, `universe-state.json`); `tempTarget` names the file a leftover temp file was for; `sync` (the ship's log's forget record) puts the text on the disk before the rename; the ship's log's Export .md writes through it too | — |
| `shared/plain-file.js` | 50 | function | Security: `readPlainFile`, a file of the app's own read only when it is a plain file under a size cap, through the descriptor it checked (opened without following a link or waiting on a FIFO), refused from the size that descriptor gives before any byte is read; the text comes back with its size on disk, or why not (absent, not a file, too big, or the error code) | `shared/values` |
| `shared/build-histogram.js` | 55 | functions | Builds per half hour of the current local day: 48 bins that start over at midnight, counted by the live model and drawn under the timeline | — |
| `shared/hash.js` | 47 | functions | `fnv1a`, `hex8`, `mulberry32` (the renderer keeps its own copies) | — |
| `shared/throttle.js` | 33 | function | `createThrottle`: at most one run per interval, trailing, never held longer than an interval by a clock set back (the tray's refresh) | — |
| `shared/app-name.js` | 8 | constant | `APP_NAME`, the name people read: window title, Help > About, the tray, a second launch's line | — |
| `shared/needs-you.js` | 19 | functions | `needsYou` (also `live/ships.js`, `tray/status.js`) and the notification's words for what an agent waits on (the renderer keeps its own copy in `util.js`) | — |
| `shared/values.js` | 86 | functions | `MIN_TIMESTAMP_MS` and `MAX_CLOCK_SKEW_MS` (the bounds of a time taken from a transcript or a file), `ACTIVE_WINDOW_MS` (how long a ship stays in view after its last write), `boundedInteger`, `ownString`, `bufferValue`, `errorText` (an error as a log line names it), `plainLine` (Security: outside text as one plain, capped line, cut at its end or, with `keepEnd`, at its start so a path keeps its file name; never inside a surrogate pair: a notification's names, the ship's log's words), `wholeCount` (the one rule for a count from a file and a sum of counts), `bareCopy` (a prototype-less copy for maps keyed by outside names), `codeOf` (an error's code, for messages) | `shared/ids` |
| `shared/ids.js` | 48 | functions | `validProjectId`, `validGoalId`, control-character check, `oneLine` (outside text as one plain line: tabs and line breaks become a space, no control, format or separator characters), `plainCut` (that, cut in characters) | — |
| `shared/byte-names.js` | 39 | functions | `opendirBytes`, `opendirBytesSync`: a folder opened with its entries named in bytes, typed `fs.Dirent<Buffer>` (the walks of the git folders, the moved-project search) | — |

**Wiring** — connects the services to the window:

| File | Lines | Job |
|---|---|---|
| `main.js` | 70 | Bootstrap (§5.1) |
| `single-instance.js` | 30 | `launch`: one app per user-data folder (Electron's lock is scoped to it); a test mode never asks; a copy that is refused prints why and how to run another (`--user-data-dir`), and quits |
| `flags.js` | 45 | Parses `argv` into a frozen flags object |
| `app-context.js` | 290 | Creates `ctx`; `start()` builds and wires every service, the attention notifier among them (asking the tray whether to notify), and forwards each source's batches to the window while it is the active one (the Tracker's `events` and `trail`, the replay's `events`), and tells the Tracker whether LIVE is shown; every live batch also goes to the tray (`observe`); `cleanup()` tears down on quit, the tray first |
| `user-data.js` | 52 | First run under the Agent Orrery name: copies the state files from the old `agent-universe-lite` folder |
| `replay-control.js` | 241 | LIVE ↔ REPLAY switching, `au:replay` commands, `streamEpoch`, replay-state and git-status pushes, visible snapshot; the visible system, with the live Tracker's ship's log (`trail`) added to a copy |
| `window.js` | 122 | Creates and hardens the `BrowserWindow`, loads `index.html`; `showWindow` brings it back (the tray, a second launch, a notification's click); `attachWindowLife` is the one place the window's life is decided: before-quit and the Windows session end mark `ctx.quitting`, a close hides instead while the tray's `keepRunning` holds and no quit is under way (on macOS leaving fullscreen first), `second-instance` and macOS `activate` show it |
| `menu.js` | 53 | The hidden application menu: its accelerators, zoom in on the keys people press, Help > About |
| `ipc/register.js` | 97 | The one table of `ipcMain.handle` registrations; small handlers inline |
| `ipc/guards.js` | 17 | `validProjectId`, `trustedMainFrame` |
| `ipc/terminal.js` | 79 | Open Terminal checks, `liveProjectCwd` (also used by tasks and IDEAS) |
| `ipc/tasks.js` | 87 | `GOALS.md` handlers |
| `ipc/root-tasks.js` | 110 | IDEAS handlers, `root-tasks-changed` push |
| `ipc/project-paths.js` | 267 | Moved-project scan / locate / apply, one-time tokens, folder dialog; the one dialog at a time it shares with `ipc/project-roster.js` |
| `ipc/project-roster.js` | 188 | Add folders (main's own multi-select picker), forget one project or many missing ones (one native confirmation, one save) |
| `ipc/backup.js` | 110 | Universe export / import: the file dialogs, one at a time (`ipc/dialog-flight.js`), and the IDEAS queue's ideas; the format and the merge are `live/backup.js` |
| `ipc/trail.js` | 147 | The SHIP'S LOG's Export .md: Security: the app's own page only, one export at a time (`ipc/dialog-flight.js`), a project the window shows (`validProjectId`, the active source; history by the live log at its path) whose log holds a session, a save dialog in Documents with a name of plain characters (`ships-log-<name>-<day>.md`), the project named only when it has a folder and its name is not its id (else `a project`, the home folder `Home folder`); after the dialog, the same source and project still, the log worded once, the file written by main (`writeFileAtomic`) and only its name answered. Also the log's recording level (`au:trail-settings`): Security: the app's own page only, no argument answers the level held, exactly `{ level: 1 }` or `{ level: 2 }` saves and applies it (`tracker.trailLevel`), anything else is refused |
| `ipc/dialog-flight.js` | 29 | One file dialog at a time for a handler factory (`ipc/backup.js`, `ipc/trail.js`), each with its own and its own busy answer |
| `preload.js` | 48 | `window.AU` bridge |

**Test harness** — only runs with a test flag (1,634 lines): `harness/fixtures.js` (207),
`harness/driver.js` (316), `harness/metrics.js` (195), `harness/asar-check.js` (107, what the main
process's fs makes of a file named `*.asar`, for gate M7), `harness/modes/{shots,control,history,provider,polish}.js`
(194 / 157 / 207 / 106 / 145; shots also opens the SHIP'S LOG and picks a planet line for `shot-system-log.png`).

**Types** — `src/types/contract.d.ts` declares the shapes that cross the bridge (`AUBridge`, `Project`,
`Ship`, the event union) and exports again the ones in `calls.d.ts` (every result, tasks, the IDEAS
queue, recovery, backup); `preload.js`, the IPC handlers and the renderer's `AU`
callers are checked against it by `npm run typecheck` (§9).

### 5.3 Where the old `main.js` went

Older notes and commit messages quote line numbers in the pre-split `main.js`. Use this table
to find that code today.

| Old `main.js` lines | What | Now in |
|---|---|---|
| 28–51 | CLI flags, output paths | `flags.js` |
| 52–82 | File-scope state (`win`, `tracker`, `activeSource`, `streamEpoch`, …) | fields of `ctx` (`app-context.js`) |
| 84–242 | Test fixtures | `harness/fixtures.js` |
| 244–286 | Quit cleanup | `app-context.js` `ctx.cleanup()` |
| 288–461 | Playback plumbing, `au:replay` handler | `replay-control.js` |
| 463–480 | `validProjectId`, `trustedMainFrame` | `ipc/guards.js` |
| 481–533 | Open Terminal, `liveProjectCwd` | `ipc/terminal.js` |
| 535–651 | `GOALS.md` task handlers | `ipc/tasks.js` |
| 653–731 | IDEAS handlers | `ipc/root-tasks.js` |
| 733–930 | Moved-project recovery | `ipc/project-paths.js` |
| 932–984 | `createWindow` — the window | `window.js` |
| 985–1107 | `createWindow` — building every service | `app-context.js` `ctx.start()` |
| 1109–1162 | `ipcMain.handle` registrations | `ipc/register.js` |
| 1164–1270 | `--shots` mode | `harness/modes/shots.js` |
| 1272–1668 | Harness helpers | `harness/driver.js`, `harness/metrics.js` |
| 1670–2213 | Control / history / provider / polish modes | `harness/modes/*.js` |
| 2215–2217 | `app.whenReady` / quit hooks | `main.js` |

### 5.4 The live pipeline: from a transcript line to pixels

Everything is **polling**; nothing uses `fs.watch`.

| Timer (`tracker.js` `start`) | Interval | Does |
|---|---|---|
| `scan` | 3 s | Find project folders and session files; stat everything; list the `subagents` folder of every Claude session the scan reaches (not one of a forgotten project) at startup, then of each hot one, each one with a helper tailed or read in the last 4 hours, and each one whose folder the startup look could not resolve or list just then (its helpers' `agent-<hex>.jsonl` transcripts, tailed for their edits) |
| `pollFiles` | 1 s | Read new bytes from "hot" files (modified in the last **15 min**), ≤ 8 MiB per poll |
| `sweepShips` | 5 s | Re-evaluate attention, depart idle ships |
| `saveState` | 60 s | Write `universe-state.json` (temp file + rename) |
| `trail.save` | 30 s | Apply the ship's log limits; write its days that changed (temp file + rename) |

At startup a Claude file is read from its **end** — history is never replayed into the live
view; that is what playback is for.

```mermaid
sequenceDiagram
  participant F as transcript .jsonl
  participant T as tracker.js + live/
  participant C as app-context.js
  participant P as preload
  participant A as app/boot.js
  participant V as active view
  T->>F: pollFiles every 1 s reads new bytes
  T->>T: transcripts/claude.js or adaptLine turns lines into signals, live/*-records.js apply them to the LiveModel
  T-->>C: emit events batch
  C->>P: send au:events with streamEpoch and mode, only while LIVE
  P->>A: onEvents callback
  A->>A: drop stale epoch or seq, applyEvent (app/store.js) into AUR.app.state.store
  A->>V: view.update(batch), once per batch
  A->>A: scheduleChrome (app/chrome-queue.js) redraws panels next frame
```

**Project identity.** Claude: the project id is the `~/.claude/projects/<slug>` folder name
(unless the canonical cwd is already known). Codex / Signal: canonical path key → known id, or
`project:<fnv1a(key)>`. The renderer seeds all randomness from `fnv1a(project.id)` — the main
process has it in `shared/hash.js`; `util.js` and `galaxy-layout.js` keep their own copies.

**Event vocabulary** (`au:events` batch; every event but `trail` has `seq`):

| Type | Payload |
|---|---|
| `project-added`, `project-updated` | `project` = `{id, path, name, exists, firstSeen, lastActivity, totalBytes, totalBuilds, seed, galaxy{key,label}}` |
| `ship-spawned`, `ship-updated` | `ship` = `{id, name, project, kind, provider, status, detail, lastEvent, attention, attentionSince, taskId, turnOutcome}` |
| `ship-departed` | `shipId, ts` |
| `activity` | `project, shipId, tool, status, detail, ts` |
| `build` | `project, bucket, file, shipId, isNew, ts` — a file edit inside a top-level folder |
| `feed` | `entry{kind, text, project, ts}` |
| `trail` | `project, rev, total, id, session` — LIVE only, in a batch of its own after the one that changed the ship's log: a session it changed, in words (`trail/words.js`), under `id` (a hash); `session` is null for one the log let go; ordered by `rev`, no `seq` |

The renderer also injects one type of its own, `project-vcs-status`, which is not in `kit/SPEC.md`.

**Attention** (`live/attention.js` `classifyAttention`): `question` (pending `AskUserQuestion` /
`ExitPlanMode` > 2 s), `permission` (any other pending tool > 10 s), `stalled` (> 180 s),
`done` (turn finished, quiet 10 s). Desktop notifications are raised by the **main process** (`attention-notifier.js`), not the page.

### 5.5 Live versus replay

Two event sources run side by side; `app-context.js` forwards only the active one.

- `ctx.activeSource` is either the Tracker or the ReplaySource. `replay-control.js` switches it
  and increments `ctx.streamEpoch`; the renderer drops batches from retired epochs.
- Seek: forward seeks advance in place; other seeks restore the latest seek checkpoint at or
  before the target and replay from there (k-way merge over all files in `history/merge.js`).
  Play ticks every 100 ms at 1×–1000×.
  Reading uses 256 KB chunks, a read index into the cursor buffer instead of a copy per line,
  and one JSON parse per Codex line; on ~3.8 GB of real transcripts (480 sources) a seek to the
  end went from 18.7 s to 4.9 s and a seek to the middle from 6.1 s to 2.6 s.
- **Seek checkpoints** (`history/checkpoints.js`): at index time up to 32 times are planned that
  split the indexed bytes evenly; a seek that passes one saves a copy of the model and every
  source cursor there (8 MB for all 32 on that data; 64 MB budget). After the first seek to the
  end, a seek to the middle takes ~40 ms instead of ~1.6 s; seeks before the first checkpoint
  stay cold. Continuing from a checkpoint equals a cold seek only while every record applied is
  later than it; a record that is not marks the checkpoint stale for that target and the seek
  is redone cold. Checkpoints are dropped on re-index and on stop.
- The **Tracker never stops** during playback. Only the `au:events` send is gated, so IDEAS
  runs, git refreshes and `GOALS.md` ticks keep happening while you scrub.
- Live and history share `universe/` (galaxy, procedural planets, ship records, public shapes),
  but each keeps its own named variant where they differ (`deriveGalaxy` / `historyGalaxy`,
  `liveShip` / `historyShip`).
- Replay is not a faithful copy of live: different galaxy keys, different drone ids, no
  attention, no `vcs`, `files: 0` in systems. Ship `builds` can differ too: live reads a session
  that was already running at launch from the end of its transcript, so it restarts at 0 (an
  interceptor) while replay counts from the session's first edit. The index is built once at
  launch, so the scrubber's end time does not advance until restart.

### 5.6 IDEAS queue: from an idea to a Codex run

```mermaid
stateDiagram-v2
  state "goal-written" as goalWritten
  state "launch-requested" as launchRequested
  state "launch-failed" as launchFailed
  state "ready-for-review" as readyForReview
  state "completion-failed" as completionFailed
  state "agent-aborted / agent-departed / agent-not-found" as agentLost
  [*] --> idea: create
  idea --> prepared: assign to a LIVE project
  prepared --> goalWritten: line appended to GOALS.md
  goalWritten --> launchRequested: intent saved, codex spawned
  goalWritten --> launchFailed: spawn failed
  launchRequested --> readyForReview: ship done, box ticked
  launchRequested --> completionFailed: GOALS.md changed mid-write
  launchRequested --> agentLost: abort, ship left, or no ship in 5 min
  readyForReview --> reopened: box unticked by hand
  launchFailed --> goalWritten: retry
  agentLost --> goalWritten: retry
  reopened --> goalWritten: retry
```

The link between a launched process and a ship is a marker: the prompt contains
`agent-universe:<uuid>`, the Codex transcript echoes it, `provider-adapters.js` turns it into a
`task-claim` signal and `task-runs.js` binds the run to that ship. `completion-failed` has no
retry path.

### 5.7 Git / GitHub status

`tracker events → controller (400 ms debounce) → service (15 s cache, ≤4 parallel) → collector (git) + github provider (gh)`,
and back out through `replay-control.js`, which pushes only while LIVE. Refreshes run at start,
on window focus, and on every `project-added`, `project-updated` and **`build`** event — so
every file edit triggers a `git status` for that project.

---

## 6. Renderer (`src/renderer/`)

### 6.1 Layers and load order

No modules, no bundler: `index.html` loads classic `<script>` tags in a fixed order and every
file attaches to the global `window.AUR`. A file may only use what loaded above it.

```mermaid
flowchart TB
  V["1 · Vendor — babylon.js, babylon.gui, babylonjs.loaders (UMD from node_modules)"]
  L["2 · Shared libraries — util.js creates window.AUR · util-scene · procedural-worlds · ship-assets · ships/livery · ship-assets-hulls · ship-assets-api · polish-math · travel-math · galaxy-layout · search-core · components/project-vcs-status"]
  S["3 · Views — scene/common creates AUR.sceneParts · scene/travel · scene/universe/* parts · scene/universe · scene/system/* parts · scene/system · scene/planet → AUR.views.*"]
  ST["4 · app/state.js — the only file that creates AUR.app.state and AUR.app.const"]
  M["5 · Feature modules — app/agent-focus · app/chrome · app/chrome-queue · app/history-metrics · app/ideas · app/ideas-list · app/playback · app/project/control · app/project/directory · app/project/search-rows · app/project/search · app/project/settings · app/project/missing · app/project/forget · app/project/tasks · app/replay · app/route · app/store · app/travel · app/travel-controls"]
  A["6 · app/boot.js — boot, event routing, view switching"]
  V --> L --> S --> ST --> M --> A
```

Exceptions to "everything on `AUR`": `polish-math.js` publishes `window.AUR_POLISH`,
`travel-math.js` `window.AUR_TRAVEL`, `galaxy-layout.js` `window.AUR_GALAXY`, `panel-layout.js`
`window.AUR_PANEL_LAYOUT` and `shortcuts.js` `window.AUR_SHORTCUTS`. These five are pure helpers that
stay dependency-free; they, `search-core.js` (on `AUR`, from an IIFE) and the VCS component are UMD
so Node can load them.
The split views follow one pattern: `scene/common.js` creates `AUR.sceneParts` (and the
helpers every view shares: `viewCamera`, `shipMesh`, `disposeView`, `disposeMeshAndMaterial`),
each part in `scene/<view>/` registers its builders on `AUR.sceneParts.<view>` and loads
before its view, and the view builds one explicit `view` object and merges its parts into it.

For the type check, `src/types/renderer-globals.d.ts` declares the globals `AU` (typed by the
contract), `AUR_SHORTCUTS` and `AUR_TRAVEL` (typed from their files), and `AUR`, `AUR_POLISH`,
`AUR_GALAXY` and `AUR_PANEL_LAYOUT` (`any` for now).

### 6.2 File map

| File | Lines | Job |
|---|---|---|
| `util.js` | 396 | Creates `AUR`; hashes, colours, provider metadata, motion tuning, asset paths, DOM helpers; bridge calls that fail soft (`AUR.settle`, `AUR.settleBusy` with a busy flag up meanwhile, `AUR.fetchSystem`) |
| `util-scene.js` | 389 | Babylon helpers on `AUR`: skybox (PhotoDome), starfield, orbit rings, ship and signal markers, GUI labels |
| `procedural-worlds.js` | 130 | Planet and asteroid surfaces (authored textures + generated normal maps) |
| `ships/modules.js` | 33 | The registry the converted ship models load into: a module registers a factory with `AUR.shipModule` and runs the first time `AUR.useShipModule` asks for it, so loading the page builds no ship and the modules' script order does not matter; an adapter may read a module's constants as it loads, so its tag comes after them |
| `ships/recipe.js` | 169 | `AUR.shipRecipe`, a built ship model kept as data so only the first scene that flies it pays for its build: `keep` takes the merged hull's vertices, each finish as Babylon serializes it and the maps the model painted, as canvases (it refuses a hull it cannot keep whole); `make` builds the hull from that in another scene, with materials of its own and maps drawn from the kept canvases; `remember` and `remade` hold one recipe per model, dropped for good when it cannot be kept or made |
| `ships/models.js` | 390 | `AUR.shipModels`, the ship models built in code: a model flies the ranks of the manifest hulls it replaces (`inPlaceOf`), at a size per rank, as a hull entry per rank on one container; its container is the ship as one merged mesh with a sub-mesh per finish (a part the build instances becomes a mesh of its own first), built once and made for each later scene from its recipe, and owns its materials and textures; the reflections its finishes were tuned under are made once per scene and are the scene's; its trim is copied once per palette in the ship color (a lamp map painted in other colors as well is worn as one grey copy per model); the three model lights a view adds reach model hulls only; `nozzles` for the plumes (a model that names none trails nothing) |
| `ships/petrel/` | 1,638 | Petrel, the Scout, and with its survey ring the Workhorse and the Capital: `model.js` (84) registers the bare ship in the Scout rank, in place of the manifest's interceptor, and the ringed one in the two ranks above it; `source/` (13 files, 1,554 lines, and `source.json`) builds both, written by `scripts/import-ship.mjs` from the ship's own modules and never edited by hand |
| `ships/breakwater/` | 1,121 | Breakwater, the Flagship: a drydock with four Petrels parked on its berths. `model.js` (38) registers it in the Flagship rank, in place of the manifest's carrier, its work lights, rails, conduit and windows in the ship color and no nozzle named; `source/` (7 files, 1,083 lines, and `source.json`) builds it on the Petrel's modules, which it borrows instead of carrying copies, written by `scripts/import-ship.mjs` and never edited by hand |
| `ship-assets.js` | 336 | Manifest, per-scene state, hull choice by rank (`builds` against the manifest ladder; a rank a ship model has taken flies the model), container loading (a scene's models are built one at a time, each in a task of its own), and the triangle budget a view's hulls stay under: 2.7M in a system or planet view (13 Breakwater yards, 66 ringed Petrels or 153 Scouts), 3.72M on the universe map (18, 91 or 212; in a near view a hull with levels of detail steps down to its far file first; a ship that does not fit keeps its dart or current hull) |
| `ships/livery.js` | 195 | What a hull wears, on `AUR.shipAssets`: the procedural studio sky its reflections show, a hull file's materials in the livery of a palette (a ship model keeps its own finishes and wears the ship color on its trim), and the root's provider evidence; loads between `ship-assets.js` and `ship-assets-hulls.js` |
| `ship-assets-hulls.js` | 294 | Builds a hull from a loaded container, in its livery: instances of a hidden template per hull file and palette in every view, a template of its own for the ship focus mode shows apart, and in-place swaps on promotion or a fade |
| `ship-assets-api.js` | 186 | `AUR.ships`: `instantiate`, `upgrade` a fallback dart, `refresh` in place on promotion or new colors, `fade` the fleet on its templates while focus mode follows a ship, `dispose` a scene's hull state |
| `galaxy-layout.js` | 299 | Pure: galaxy grouping, spiral placement, Graveyard |
| `polish-math.js` | 67 | Pure: label overlap, sun pulse |
| `travel-math.js` | 126 | Pure: a camera travel's timing, the eased distance that carries the size of what it flies at through the swap, the streak's strength, how near a sun or a world its veil closes, and the heading a lit world is seen at from its light |
| `search-core.js` | 225 | Pure: ranks projects, agents and folders (prefix, substring, path or other text, then fuzzy) |
| `components/project-vcs-status.js` | 288 | Pure presentation for git / GitHub markers and details |
| `scene/common.js` | 317 | Creates `AUR.sceneParts`; whether a travel's camera draws a scene (`AUR.travelDraws`); the shared camera, ship mesh, the box a hull fills in its ship's own frame, teardown and mesh disposal; the mark a Fleet row puts on a ship (`AUR.shipMark`: brackets and a name pill in the ship's tint, sized in CSS pixels) and the one `markShip` both maps use (`AUR.shipMarker`, with `AUR.meshInView` / `AUR.meshUnderChrome`); `AUR.stillCamera` stops an orbit camera's drift |
| `scene/travel.js` | 139 | `AUR.travelRig`: what a camera travel adds to a scene for its length, a camera standing in for the view's own and on it a radial streak that rises with speed |
| `scene/universe/view.js` | 297 | Galaxy map: builds the `view` object and merges its parts |
| `scene/universe/galaxies.js` | 240 | Galaxy discs, outlines, labels, glyph placement, camera framing (`frameCameraIf`: the whole map, kept only if it shows a ship a Fleet row asks for) |
| `scene/universe/glyphs.js` | 145 | A project glyph's live state: dimming, search focus, attention halo, VCS markers, sun pulse |
| `scene/universe/labels.js` | 271 | Dirty-driven label layout (`updateLabelLayout`) |
| `scene/universe/ships.js` | 56 | Ships orbiting their project's glyph, on their orbit from their build; `markShip` (a Fleet row's ship, the repository markers out of the way while its mark is up) |
| `scene/universe/stats.js` | 165 | Measured metrics for the harness and gates |
| `scene/system/view.js` | 256 | Solar system + first-person focus camera (`focusShip`); `markPlanet`, the planet a SHIP'S LOG row lights; `showRoute`, a SHIP'S LOG session's route (`scene/system/route.js`) |
| `scene/system/planets.js` | 67 | `buildPlanet`: a planet's ring, world and label, built whole or not at all |
| `scene/system/belt.js` | 43 | Asteroid belt (thin instances) |
| `scene/system/exhaust.js` | 102 | Engine plumes: one ribbon per stern nozzle of a ship's hull (a model's named nozzles, else the glow discs at a hull file's stern, else the end of its hull on its axis), in the ship's tint and trailing its motion; a dart trails from its tail until its hull arrives, and so does a hull that shows no geometry |
| `scene/system/focus.js` | 283 | Fades the other ships and hides the ship labels while one is followed; the chase and first-person cameras and their orbit input |
| `scene/system/ships.js` | 222 | Ships: build / remove, patrols, fly-to-planet builds, `refetchPlanets`, the view's `update`, `markShip` (a Fleet row's ship, its own label hidden while its mark is up) |
| `scene/system/route.js` | 276 | A ship's log session's route on the map (`showRoute` / `clearRoute`): the planets it edited, in order, as one camera-facing strip 2 CSS px wide that follows the orbiting planets (one buffer, written in place each frame), legs curved clear of the sun, and a numbered badge with the planet's name beside each stop, sized in CSS pixels; planned again when the view draws a new planet; fades with a travel |
| `scene/system/worlds.js` | 100 | The planets' generated worlds, lit from the sun: maps placeholder, then system size, and the hovered planet's detail map fetched ahead for the planet view; the sun's photosphere and billboards |
| `scene/planet/view.js` | 213 | Planet close-up |
| `app/state.js` | 289 | Shared state and constants (including the chrome dirty bits, `AUR.app.const.CHROME`) |
| `app/store.js` | 109 | `seedStore`, `applyEvent` (a `trail` event to the SHIP'S LOG), `refreshShipHulls`, `workedShipIds` |
| `app/chrome-queue.js` | 82 | `chromeMaskFor` (a `trail` event only when it changed the SHIP'S LOG shown), `scheduleChrome`, `renderChrome`, `renderChromeNow`: one panel redraw per frame, or now |
| `app/playback.js` | 237 | History bar |
| `app/replay.js` | 211 | Stream epochs, playback state, `issueReplay`; a rebuild of the view shown runs what was asked meanwhile once it lands, wherever its own fallbacks take it (`S.rebuild`, `A.rebuildOnItsWay`, `A.fallBack`) and through a seek that replaces it, and a rebuild that fails still rejects unhandled |
| `app/history-metrics.js` | 94 | `AUR.historyTestMetrics` for the history harness |
| `app/project/search.js` | 229 | Go to palette (search button, `/` or Ctrl K), GitHub filter, universe match highlighting |
| `app/project/search-rows.js` | 161 | A Go to row: the name's matched characters, the path's telling tail, the kind; a project's line in the IDEAS picker |
| `app/project/listbox.js` | 181 | The listbox the Go to palette and ALL PROJECTS share: debounce, keys, clicks by pressed entry, selection, rows kept across a refresh |
| `app/project/directory.js` | 195 | ALL PROJECTS dialog, its rows on the shared listbox |
| `app/route.js` | 185 | Routes: `showUniverse`, `openSystem` (which tells the SHIP'S LOG the system it opens), `openPlanet`, `jumpToProject`, `showShipOnMap` (a Fleet row's body: marks the ship in the map shown or travels to the universe, waits for a rebuild on its way, and says in a toast when it cannot), the back button's click and the debug views (`handleDebugView`); each builds its view through `A.setView` |
| `app/travel.js` | 351 | Camera travel between the views (`A.goUniverse`, `A.goSystem`, `A.goPlanet`): the next view is built, drawn and made ready while the picture stays still, then the camera flies and the new scene goes on at the swap; an error or its time limit ends it at rest |
| `app/travel-controls.js` | 65 | What turns camera travel on or off or ends one from outside the views: the Settings choice (`A.wireTravel`, `A.travelOn`), Esc, a lost graphics context, the test runs' hold (`A.holdTravel`) |
| `app/boot.js` | 338 | Boot, event routing (a project that comes back rebuilds its view and takes along what waited on a rebuild on its way; an `attention-answer` goes to `answerNeedsYouNotification` once its batch is applied), view switching (`A.setView`) |
| `app/panels/log/panel.js` | 376 | SHIP'S LOG panel (system view): the log a getSystem answer carries, the LIVE `trail` events that word its sessions again or take them away (each redraws its own section; those for a system being opened are kept until it shows), filter chips and which Timelines they open, a picked row's or planet line's planet and a row's files (marked in place, let go when no longer shown, a row in a closed Timeline among them); focus kept on a row, planet line, route or Timeline button through a redraw; the list built only while the panel is open; Export .md (`AU.trailExport`) and its toast; a session's `Asked:` line, its title, when main sends one |
| `app/panels/log/did.js` | 72 | What a SHIP'S LOG session did, under its header (TrailSessionView `did`): a planet line per planet, picked as a row is to light its planet, with its files; the planets past those listed before the edits no planet holds; then main's lines in main's order; the one file list a planet line and a picked row share (`A.shipLogFiles`) |
| `app/panels/log/timeline.js` | 71 | A SHIP'S LOG session's Timeline: the disclosure that holds its rows, each a button picked as a planet line is, open as the panel says (closed by default, open under a filter other than All, as the viewer left it); a row's key (`A.shipLogRowKey`, JSON so no two run together) |
| `app/panels/log/level.js` | 88 | Settings > Ship's log: the two recording levels as radios, the level main holds (`AU.trailSettings`), asked each time Settings opens (`A.syncLogLevel`) and no choice shown while main has not said, the choices held still while a save is out (`AUR.settleBusy`, `aria-disabled`); a choice main could not save says so and shows the level main holds then; the message goes when Settings closes; the pane keeps no titles, main sends them, and in history, where it sends none, the pane has the log read again (`A.reloadShipLog`) |
| `app/panels/log/route.js` | 139 | The route button in a SHIP'S LOG session's header and its line under it (which says plainly when the map draws none of the stops): one route at a time, drawn by the system view (`showRoute`), kept through a redraw of the log, drawn again only when what it draws from changes (its stops, the stops left out, the tint; `cut` changes only its line) (`A.syncShipLogRoute`), gone with its session or the system view |
| `app/ideas.js` | 155 | IDEAS panel |
| `app/ideas-list.js` | 266 | IDEAS list rendering |
| `app/chrome.js` | 282 | Command rail, project-name helpers, agent list (a Fleet row is two buttons: the glyph enters the ship view, the body shows the ship on the map, described by what the row shows; `A.fleetRowButton`), feed, summary, back button |
| `app/agent-focus.js` | 330 | Cockpit overlay, hologram mini-map |
| `app/project/settings.js` | 308 | Settings dialog, Projects tab: Add folders…, Scan folder…, the status line, focus after a request |
| `app/project/missing.js` | 259 | The Projects tab's missing-project rows: Locate, Forget, scan matches, a checkbox each, Select all and Forget selected… |
| `app/project/forget.js` | 98 | Forgetting projects from the settings dialog (one, or the ticked ones) or the project card: main confirms and answers with a fresh LIVE snapshot; a reseed from it that fails is logged, and main's answer stands |
| `app/project/tasks.js` | 279 | TASKS panel |
| `app/project/control.js` | 387 | Project card (its status said in one lasting live region), the Open Terminal request every terminal control shares (busy through `AUR.settleBusy`), planet card |
| `index.html` | 715 | All panels exist in the HTML up front; modules show / hide them |
| `styles/*.css` | 2,259 | All styles, in 14 files; `focus.css` and `focus-rooms.css` (489) are the cockpit |

### 6.3 Shared state and routing

- `AUR.app.state` (`S`) is one mutable object that every `app/*` module reads and writes:
  the model copy (`S.store` = projects, ships, feed), the active view, epoch / sequence
  cursors, replay flags, and one sub-object per panel.
- **Boot** (`app/boot.js` `boot`, from line 15): create the Babylon engine → wire every panel → subscribe to
  pushes → `AU.snapshot()` → seed the store → drain anything queued during boot →
  show the universe.
- **Routing**: `routeEvents` (`app/boot.js`) → epoch / `seq` checks → `applyEvent` (`app/store.js`)
  per event → `activeView.update(batch)` once → `scheduleChrome` (`app/chrome-queue.js`) sets
  `AUR.app.const.CHROME` bits, and one `requestAnimationFrame` re-renders only those panels.
- **View switch** (`A.setView`, `app/boot.js`): build the new scene first, swap, then dispose the old one —
  after polling up to 4 s for Babylon's BRDF texture, because disposing too early throws. The route
  (`S.current`) becomes the new view's at the swap. A system or planet view that cannot be built
  falls back to the universe; a universe that cannot be built leaves the view shown and its route;
  what a failed view had made, scene and page elements alike, goes with its scene.
- **Routes** (`app/route.js`): `openSystem` and `openPlanet` ask main, then build their view
  through `A.setView`, unless a route (`showUniverse` included) or a new stream came before the
  answer; `showUniverse` builds the universe at once. A system read goes through
  `AUR.fetchSystem`, and with none `openSystem` shows the universe.
- **Views** are `AUR.views.<name>(engine, data, ctx) → {scene, update, dispose, …}`. The app
  layer fills in no-op defaults for the optional methods (`VIEW_DEFAULTS` in `app/boot.js`:
  `resize`, `setQuality`, `setSkyLook`, `setOrbitRings`, `setSearchMatches`, `setShipFocus`,
  `focusShip`, `shipFocusState`). Three optional members have no default: `planetData`, read through
  `A.activePlanetData()`, and `systemData` and `clearShipFocus()`, which `app/agent-focus.js`
  checks for first. `ctx` carries `store`, `galaxyFields`, `quality`, `openSystem` and `openPlanet`
  (the system view hands `openPlanet` its own system for the planet card, held in `S.planetSystem`).

### 6.4 Who owns which part of the screen

| Region | Element | Owner |
|---|---|---|
| 3D canvas | `#renderCanvas` | `app/boot.js` + active view |
| Top bar: Go to / GitHub filter / ALL PROJECTS / settings | `#search-button` (opens `#search-dialog`), `#project-vcs-filter`, `#project-directory-button`, `#settings-button` | search / search / directory / settings |
| Command rail: IDEAS, AGENTS, FEED | `#sidebar` (`#ideas-panel`, `#agents-panel`, `#feed-panel`) | chrome + ideas |
| Project card, planet card | `#project-card`, `#planet-card` | project-control |
| TASKS panel | `#tasks-panel` | project-tasks |
| Cockpit overlay | `#agent-focus` | agent-focus |
| History bar | `#history-bar` | playback (+ replay) |
| Settings / directory dialogs | `#settings-dialog`, `#project-directory` | settings / project-directory |

---

## 7. What is stored where

| Location | File | Written by | Holds |
|---|---|---|---|
| userData (`%APPDATA%\agent-orrery`) | `universe-state.json` | `live/state-file.js` (Tracker timer) every 60 s | Build counts per folder, path → id map, path overrides |
| userData | `root-tasks.json` | `root-tasks.js` | IDEAS queue (cap 1,000 records) |
| userData | `task-runs.json` | `task-runs.js` | Codex run ↔ ship bindings |
| userData | `providers.json` | you (read-only to the app) | Signal folders to watch |
| userData | `trail/YYYY-MM-DD.json` | `trail/disk.js` (Tracker timer every 30 s, a forget, the stop) | The ship's log for one UTC day: each session's crumbs (times, kinds, project-relative files, counts per status, ship names, models) and when the app watched; the newest 180 days with crumbs, 40,000 crumbs at most |
| userData | `trail/forgotten.json` | `trail/cutoffs.js` (a forget, before its days are rewritten) | The projects forgotten that can have crumbs on disk, and when, so no older crumb of theirs is read back; never over 4 MB |
| userData | `trail/trail.lock` | `trail/lock.js` (the load, which makes `trail/` when there is none; removed at the stop) | The process id of the run that uses the log's folder, a token of its own and when its watched span began; its change time is when the run last went to the folder |
| userData | `tray.json` | `tray/settings.js`, when a tray choice is ticked | Keep running when the window is closed; notify when an agent needs you |
| each project | `GOALS.md` | `goals.js` | Task checkboxes (TASKS panel and IDEAS) |
| where you choose (Documents first) | `ships-log-<name>-<YYYY-MM-DD>.md` | `ipc/trail.js` (the SHIP'S LOG's Export .md) | A project's whole ship's log in words, as Markdown |
| browser | `localStorage` | renderer | Rail collapsed, cockpit environment / vantage |
| repo | `.shots/` | test modes | Screenshots, `state.json`, gate run folders |

Nothing is stored on disk for history playback; it re-reads the transcripts. Seek checkpoints live in memory only.

Until October 2026 the app was Agent Universe Lite, and userData was `%APPDATA%\agent-universe-lite`.
The first normal run under the new name copies the four userData files from there (`user-data.js`),
never writes to the old folder, and skips the copy in every test mode.

---

## 8. Assets

| Folder | Size | Loaded by | Notes |
|---|---|---|---|
| `assets/planets/` | 81 MB | `util.js` (paths), `procedural-worlds.js` | 31 textures, picked by hash |
| `assets/skyboxes/` | 59 MB | `util-scene.js` (PhotoDome) | 12 equirectangular images |
| `assets/asteroids/` | 4 MB | `procedural-worlds.js` | `-bump` files unused |
| `assets/ships/fleet-v2/` | 5.9 MB | `ship-assets*.js` | The Claude and Codex fleet: a far and a near GLB for each of 8 hulls, a 7-rank ladder (interceptor at 0 builds → carrier at 200) plus the wisp drone, which is reserved |
| `assets/ships/*.glb`, `manifest.json`, `textures/` | ~9 MB | `ship-assets.js` (manifest only) | The 6-hull shared fleet and `aur-aster-kite` are still in the manifest but no provider maps to them |
| `assets/ships/fleet-scale-v2/` | **123 MB** | **nothing** | Blender sources, FBX, build scripts, QA renders; the source the `fleet-v2/` files are built from |
| `assets/palettes/`, `assets/manifest.json` | 48 KB | **nothing** (one test reads the manifest) | Colours are hard-coded in `util.js` |
| `src/renderer/assets/*.png` | 6 MB | `app/agent-focus.js` | Cockpit backdrops; no provenance file |
| root `1.planet-view.png`, `2.…`, `3.…` | 5 MB | nobody at runtime | Mockups the renderer is graded against |

The older ship GLBs are regenerated by `npm run ships:generate` (`scripts/generate-*.mjs`); the
`fleet-v2/` files by `node scripts/build-fleet-v2-runtime.mjs`, which runs `@gltf-transform/cli`
through `npx` (fetched on first run, not a dependency).

---

## 9. Tests, gates and CI

There are four layers of checking, and only the first three run in CI.

| Layer | Command | Runs Electron? | In CI? |
|---|---|---|---|
| Unit tests (58 files, 435 tests) | `npm test` | No | **Yes** (Ubuntu + Windows) |
| Type check (JSDoc, files starting `// @ts-check`) | `npm run typecheck` | No | **Yes** |
| Renderer regression gate | `node kit/grade.mjs` | Yes (`--shots`, on a synthetic profile; `--real` for your own data) | No |
| 12 archived kit gates | `node kit/done/<kit>/grade-*.mjs` | Most do | No |
| Everything at once | `node kit/done/main-split/grade-main-split.mjs --full` | Yes | No |

| Gate | Checks | Static or launches the app |
|---|---|---|
| `kit/grade.mjs` | 3 screenshots render, ≥1 project, no renderer errors | `--shots` |
| `attention/grade-attention.mjs` | `classifyAttention` cases, then `grade.mjs` | fixtures + `--shots` |
| `polish-pass/grade-polish.mjs` | label layout, real pointer flow | `--polish-test` |
| `packaging/grade-packaging.mjs` | Windows shortcuts; **fails if the working tree has changes outside its own files, untracked ones included** | PowerShell, Windows only |
| `galaxy-grouping/grade-galaxies.mjs` | galaxy derivation and layout metrics | `--polish-test` |
| `multi-provider/grade-providers.mjs` | adapters, privacy sentinel, provider rendering | `--provider-test` |
| `history-playback/grade-history.mjs` | replay fixtures, scrubber, no new dependencies | `--history-test` |
| `agent-control/grade-control.mjs` | terminal spec, LIVE-only gating, no new dependencies | `--control-test` |
| `project-tasks/grade-tasks.mjs` | `GOALS.md` parse / write, then `grade.mjs` | fixtures + `--shots` |
| `project-search/grade-search.mjs` | ranking, then `grade.mjs` | fixtures + `--shots` |
| `ship-assets-pack/grade-ships.mjs` | manifest schema, loader pin, then `grade.mjs` | static + `--shots` |
| `structural-cleanup/grade-structure.mjs` | every renderer file ≤ 400 lines (T1), script order, `AUR.app` ownership, runs tests | static (`--full` runs all) |
| `main-split/grade-main-split.mjs` | `main.js` is a bootstrap, every other `src/main` module ≤ 400 lines (T6), no module-level state in `src/main` | static (`--full` runs all) |

Six of the older gates grep "the main process" by concatenating every `.js` file under `src/main`,
so they keep passing wherever code moves inside that folder. The galaxy and provider gates read
`tracker.js` together with `live/` and `universe/`. The galaxy, provider, polish and history
gates read a view's source as its `scene/<view>/` files plus the shared `scene/` files and
`ship-assets*.js`, and util source as `util.js` plus `util-*.js`.

**How "frozen" is enforced.** By review, not by the gates: the **Frozen files** bullet in
`AGENTS.md` lists what changes only on the owner's request. Until October 2026 two gates also
stored SHA-256 fingerprints of 7 renderer files; they were retired because every edit needed a
re-pin step and the fingerprints caught nothing the PR diff doesn't show. The control and
history gates still fail if a dependency is added. Every source file is held to 400 lines
(`grade-main-split.mjs` T6 for `src/main`, `grade-structure.mjs` T1 for the renderer). The
owner's rule is about 300 lines as the target and 400 as the maximum; going over needs a written
reason.

---

## 10. Where the mess is

Facts only, grouped by why they hurt. Items marked *(by reading)* were found in the source but
not reproduced.

### Too much in one place
1. *(resolved)* `tracker.js` (220) and `replay-source.js` (359) are façades over `live/` and
   `history/`; the public shapes, galaxies, planets and ship records are shared in `universe/`.
2. *(resolved)* `scene/universe/view.js` is split into five parts (§6.2). `updateLabelLayout`
   (`scene/universe/labels.js`) is still one 158-line function.
3. *(resolved)* The styles are split into 13 files under `styles/` (2,041 lines).
4. `ctx` is a service locator: `app-context.js` `start()` calls into `ctx.ipc.*` and
   `ctx.replay.*`, which `main.js` must attach first, and test-fixture branches are mixed into
   service construction.

### The same logic written more than once
5. **One Claude parser, two readings**: `transcripts/claude.js` feeds both models, but live
   (`resumesTurn`, `claudeTool`) and history (`historicalClaudeSignals`, `classifyTool`) still
   read its facts differently; the `differs:` tests in `tracker-replay-parity.test.js` name each
   difference (§5.5).
6. `fnv1a` / `mulberry32`: one main-process copy (`shared/hash.js`) plus copies in the classic
   renderer scripts `util.js` and `galaxy-layout.js`.
7. "Is path inside folder": 4 variants that really do answer differently (`isInsidePath`,
   `isPathInside` — which accepts UNC roots and long paths — `isInside`, which treats an equal
   path as outside, and `relativeInside`, whose callers choose the separator).
8. *(resolved)* `tracker.js` now uses `shared/atomic-write.js`.
9. Ship building / removal in all three scenes (3 copies that already differ: `scene/universe/ships.js`,
   `scene/system/ships.js`, `scene/planet/view.js`); camera,
   skybox, starfield and dispose setup also ×3.
10. "Question or permission" attention check hard-coded in 6 places.

### Hidden contracts (break these and a gate fails, not the app)
11. Tests and gates regex-match **source text**: DOM ids, CSS strings, literal code lines
    (`agent-focus-hologram.test.js`, most gates).
12. The test harness drives the renderer through DOM ids, mesh metadata keys and camera
    names (`ucam` / `scam` / `pcam`).
13. Four `docs/*.md` files and a section of `kit/ASSET-REQUESTS.md` are gate fixtures —
    editing their wording can fail a gate.
14. *(resolved)* The file fingerprints are retired; the frozen list in `AGENTS.md` is the only one.
15. *(resolved)* The scene caps no longer equal the current sizes; every source file shares the
    400-line cap.
16. *(resolved)* `kit/grade.mjs` replaces only its own files in `.shots/`.

### Live and replay drift apart
17. Different galaxy keys (`deriveGalaxy` / `historyGalaxy`) (projects regroup while scrubbing), different drone ids, no attention,
    no git status in replay; a session running before launch has fewer live `builds` (a smaller
    hull) than replay gives it.
18. IDEAS runs can tick `GOALS.md` while you are in playback; `tasks-changed` pushes are not
    gated on mode while `vcs` pushes are.
19. The replay index is built once at launch; the scrubber's end time is frozen until restart.

### Dead weight
20. `assets/ships/fleet-scale-v2/` (123 MB, now only the source of `fleet-v2/`),
    `assets/palettes/`, `assets/manifest.json`, the `aur-aster-kite` hull and the 6-hull shared
    fleet — not loaded at runtime.
21. *(resolved)* `edge-validation.mjs` was folded into `test/tracker.test.js` and the provider tests beside it (`test/live-claude-source.test.js`, `live-claude-records`, `live-codex-source`, `live-signal-source`).
22. Unused by the app: `providerToolStatus` (only `grade-providers.mjs` calls it),
    `AUR.attentionLabel`. *(resolved)* The unread `focusStats`, `searchStats` and `vcsStats` scene hooks are gone.

### Stale documentation
23. Older notes and commit messages quote line numbers in the pre-split `main.js` (§5.3 maps them).
24. *(resolved)* Every archived gate prints its `kit/done/` usage path.
25. No single backlog: `ROADMAP`, `UX-IMPROVEMENTS`, `DESIGN-DIRECTION`, `TIMELINE-SLIDER`
    and `kit/todo/` overlap.
26. *(resolved)* One name: Agent Orrery for the repo, package, userData folder, window and docs.
    The `agent-universe:<uuid>` task marker keeps its spelling: it is already written into `GOALS.md` files.

### Test gaps
27. *(mostly resolved)* The wiring has unit tests (`app-context`, `replay-control`, `ipc-*`), and
    `tracker.js` / `replay-source.js` have characterization tests, plus unit tests for the `live/`
    and `history/` modules. Still open: `goals.js` is tested
    only indirectly, and every `app/*.js` file is checked by source-text grep only.
28. *(resolved)* `kit/grade.mjs` runs against a synthetic profile (`scripts/lib/synthetic-profile.mjs`);
    `--real` uses your own transcripts and userData.

### Possible bugs *(by reading)*
29. *(resolved)* A Claude session that resumes after 15 quiet minutes no longer re-counts its
    old edits.
30. *(resolved)* Signal ships for files 5–15 min old no longer depart and respawn every scan.
31. *(resolved)* `scene/system/ships.js` `refetchPlanets` builds nothing into a scene disposed
    after a quick view switch, and always ends not fetching.
32. Every scan stats every Claude transcript and lists all Codex history (all years) every
    3 s — cost grows with history size.

---

## 11. Glossary

| Term | Means |
|---|---|
| Kit | A contract + grading script handed to an agent to build one feature. Finished ones keep only their gate, in `kit/done/`. |
| Gate | A `grade-*.mjs` script that exits 0 / 1. |
| Frozen | A file that changes only on the owner's request (`AGENTS.md`, Frozen files). |
| `ctx` | The one shared object in the main process (`app-context.js`); holds the window, sources and services. |
| LIVE / REPLAY | Whether the window shows the Tracker or the history ReplaySource. |
| Epoch | Counter that increments on every LIVE ↔ REPLAY switch; stale batches are dropped. |
| Signal | A third provider type: a folder you list in `providers.json`; only file sizes and times are read. |
| IDEAS / root task | A global to-do you can assign to a project, which starts Codex on it. |
| TASKS / goal | A checkbox line in a project's `GOALS.md`. |
| Build | A file edit inside a project; grows the planet for its top-level folder. |
| Bucket | The top-level folder a build counts toward (`(root)` for files at the top). |
