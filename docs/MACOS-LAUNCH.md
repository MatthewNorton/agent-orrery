# Launch on macOS

Agent Orrery runs on macOS from a checkout with no platform-specific
setup. Transcript discovery, the universe state, and all three views work the
same as on Windows; only the two LIVE-only controls need host support, and both
have macOS implementations.

## Run from a terminal

```sh
npm install
npm start
```

Node.js 22.12 or newer is expected. Electron and Babylon.js install from npm; the app
itself makes no network requests.

## Install a Launchpad / Spotlight / Dock shortcut

From the repository root, run:

```sh
npm run setup
```

It installs the dependencies when Electron is missing, runs the install
command below, and opens the app. In a `git clone`, double-clicking
`Install Agent Orrery.command` in Finder does the same. A folder extracted
from a downloaded ZIP is quarantined and macOS blocks the file; use
`npm run setup` there instead.

To do it by hand, after `npm install`, from the repository root:

```sh
bash scripts/macos-shortcuts.sh install
```

This creates `~/Applications/Agent Orrery.app`, a thin launcher bundle
that runs the Electron binary already inside `node_modules` with this
repository as its argument. It records the absolute repository path at install
time, so re-run Install after moving the checkout or reinstalling Electron.

```sh
bash scripts/macos-shortcuts.sh uninstall
```

Uninstall removes only that bundle, and only if this script created it. It never
deletes the repository, user data, or anything else in `~/Applications`.

The bundle is unsigned, but the script builds it on your Mac, so it carries no
download quarantine and macOS normally opens it without asking. If macOS does
block it, open System Settings → Privacy & Security and choose **Open Anyway**;
since macOS 15, right-click → Open no longer gets past the block.

## Platform behavior

| Feature | Windows | macOS | Linux |
|---|---|---|---|
| Transcript tailing, universe, replay | yes | yes | yes |
| Open Terminal | focus the agent's Windows Terminal pane or classic console; dormant projects use `wt.exe` | focus the agent's Terminal.app tab by TTY; dormant projects use `/usr/bin/open -a Terminal` | unavailable |
| Open Folder | shows the project folder in File Explorer, selected in the folder that holds it | shows it in Finder, selected; a folder macOS takes as a package (`.app` and the like) is shown, not run | shows it in the desktop's file manager, selected where the file manager can |
| Start Codex on an IDEAS task | native `codex.exe` on `PATH` or the npm package | native `codex` on `PATH` (Homebrew or npm global) | native `codex` on `PATH` (npm global) |
| Desktop shortcut | `scripts/windows-shortcuts.ps1` | `scripts/macos-shortcuts.sh` | none |

Open Terminal and Start Codex resolve fixed executables and never accept a command from the
renderer. Session focusing uses bounded helpers and never launches another agent.
Dormant-project shells and IDEAS agents detach immediately. A host without a
supported terminal reports the control as unavailable inside the project card.

## Portability notes

- The persisted universe state under Electron's user-data directory keys
  projects by canonical path (`win:c:/...` or `posix:/Users/...`). Copying a
  state file between operating systems re-creates every project as new.
- The `--control-test` harness and the archived kit gates under `kit/done/`
  build Windows fixture paths and are expected to run on Windows only. The unit
  tests under `test/` are host-independent.
