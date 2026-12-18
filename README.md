# Agent Orrery

A desktop app that turns your Claude Code and Codex sessions into a living universe you can fly around.

Every project you work on becomes a solar system, grouped into galaxies. Live agent sessions appear as starships orbiting the system; subagents launch as drones; and every verified file edit grows a planet. The app is purely an observer — it tails the providers' transcript files and visualizes what your agents are doing, without owning or interfering with them.

https://github.com/user-attachments/assets/b0b15d0d-97cf-4d06-8581-4f843ed11940

| Universe | Solar system | Planet |
| --- | --- | --- |
| ![Universe map](docs/screenshots/universe.png) | ![Solar system view](docs/screenshots/system.png) | ![Planet view](docs/screenshots/planet.png) |

The video and screenshots show the app running against a synthetic demo universe (fictional projects and sessions); see `docs/DEMO-MEDIA.md`.

## How it works

- **Projects are solar systems.** Each project directory found in your agent transcripts gets its own system, and related projects cluster into galaxies on the universe map.
- **Sessions are starships.** When a Claude Code or Codex session is active, a ship appears in that project's system. Subagents spawn as drones alongside it.
- **Edits grow planets.** Verified file edits accrete into planets, so a system's look reflects the real history of work done there.
- **Time travel.** A replay source indexes past transcripts, so you can scrub back through history and watch sessions play out, while live tracking keeps running in the background.
- **Passive by design.** The main process only reads provider JSONL transcripts and, when Ollama is running, asks it on loopback which models are loaded, so a model chatting in Ollama is a red ship too. The two deliberate exceptions: opening a terminal at a project, and kicking off an agent on an item from the global IDEAS queue. Those transcripts are the providers' own files, not a published interface, so the app reads them defensively and the event feed warns when a provider's records stop being recognised (see [docs/MULTI-PROVIDER.md](docs/MULTI-PROVIDER.md)).

Built with Electron and Babylon.js. The renderer is fully offline — no network requests, local UMD bundles only.

## Getting started

Requirements: Node.js 22.12 or newer and npm, and git 2.38 or newer on `PATH` for the project card's git status. Windows and macOS are first-class, including the terminal-launch integration (see `docs/WINDOWS-LAUNCH.md` and `docs/MACOS-LAUNCH.md`); Linux runs the viewer without terminal control. On macOS and Linux, projects under the network automounts `/net` and `/Network` do not appear with their folders (see `docs/MACOS-LAUNCH.md`).

```sh
git clone https://github.com/MatthewNorton/agent-orrery.git
cd agent-orrery
npm run setup
```

`npm run setup` installs the dependencies, adds an **Agent Orrery** shortcut (Desktop and Start menu on Windows, `~/Applications` on macOS, none on Linux), and opens the app. Run it again after moving the folder.

In a clone, double-clicking `Install Agent Orrery.cmd` (Windows) or `Install Agent Orrery.command` (macOS) does the same. Use the terminal if you downloaded a ZIP instead: Windows and macOS mark downloaded files and may block them.

To run it without shortcuts:

```sh
npm install
npm start
```

`npm install` also downloads the Electron runtime through a `postinstall` step. If it was skipped or removed, `npx install-electron` restores it.

The app discovers projects and sessions by tailing your local Claude Code / Codex transcript directories. Click a system on the universe map to enter it, click a planet to get close, and use the timeline to replay history.

A project stays on the map after Claude Code or Codex prune its transcripts. Settings (⚙) can export the whole universe to one file and merge it back in on a new machine or a fresh install. Settings can also put folders on the map before any agent has worked there, and forget a project you no longer want, as can the project card in its system view; it comes back only if an agent works there again. Projects whose folders have gone missing can be forgotten together: tick them, or Select all, then Forget selected.

## Development

```sh
npm test                 # all tests (Node's built-in runner)
npm run typecheck        # check the JSDoc types (files that start with // @ts-check)
node kit/grade.mjs       # renderer regression gate — must stay green after any renderer change
npm run shots            # headless screenshots into .shots/ for visual comparison
npm run ships:generate   # regenerate procedural ship GLB assets
node scripts/demo-shots.mjs   # README screenshots from a synthetic universe (docs/DEMO-MEDIA.md)
```

Plain JavaScript throughout — no `.ts` files (types are JSDoc, checked by `npm run typecheck`), no bundler, no lint tooling. The renderer uses classic `<script>` tags attached to a single `window.AUR` namespace (no ES modules, since it runs from `file://`).

### Layout

- `src/main/` — Electron main process: transcript tailing (`tracker.js`), replay/history (`replay-source.js`), IPC, git/GitHub status, and the IDEAS queue.
- `src/renderer/` — three Babylon.js views (`scene/universe/view.js`, `scene/system/view.js`, `scene/planet/view.js`) orchestrated by `app/boot.js`, one engine for the app lifetime with a scene per view.
- `kit/` — the contract-driven development workflow this repo is built with: `kit/SPEC.md` is the live renderer contract, `kit/RUBRIC.md` the visual acceptance reference, and completed kits under `kit/done/` keep their grading gates passing.
- `docs/` — design direction, roadmap, playback, multi-provider support, agent control, and Windows launch notes.

### The kit workflow

Features here are developed as self-contained "kits": a contract, a rubric, and a mechanical grading script, executed end-to-end by agents. That keeps hard decisions (what to build, how it's judged) separate from volume work (building it), and every finished kit leaves behind a regression gate that must stay green.

## Contributing

Bug reports, ideas and pull requests are welcome. See [CONTRIBUTING.md](CONTRIBUTING.md).

## License

Apache-2.0 © Matt Norton. See [LICENSE](LICENSE) and [NOTICE](NOTICE).

If you redistribute Agent Orrery, or something built on it, the license requires you to pass on a copy of the license, keep the copyright notices and the attribution in `NOTICE`, and mark the files you changed. It does not grant use of the Agent Orrery name, beyond saying where your work came from. A link back to [github.com/MatthewNorton/agent-orrery](https://github.com/MatthewNorton/agent-orrery) is appreciated.

Some files keep their own license: the fonts are under the SIL Open Font License 1.1 (`src/renderer/fonts/`, `design/tricolor/fonts/`), and the ship models under `assets/ships/` are CC0, as their manifests say.
