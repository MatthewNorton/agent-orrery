# Security policy

## Reporting a vulnerability

Please do not open a public issue for security problems.

Report vulnerabilities privately through GitHub: open the **Security** tab of this
repository and choose **Report a vulnerability**. That creates a private advisory
that only the maintainer can see.

You can expect an acknowledgement within 7 days.

## Scope

Agent Orrery is a local desktop app. It tails Claude Code and Codex
transcript files on the user's own machine, asks the local Ollama server on
loopback which models are loaded (one `GET /api/ps`, refusable in
`providers.json`; the loopback check is `ollamaEndpoint` in
`src/main/live/ollama-source.js`, and the answer is read under a byte cap),
and never contacts the network from the renderer. The security boundary that matters most is **transcript content**:
anything an observed agent writes into a transcript (working directories, file
paths, tool output) is treated as untrusted input. Those files are also not a
published interface: a record the app does not recognise is skipped, never
guessed at, and a transcript that stops being recognised raises a visible
warning (see `docs/MULTI-PROVIDER.md`). Reports in these areas are
especially welcome:

- Path handling for transcript-supplied working directories (UNC, device, or
  traversal paths). A POSIX path spelled through `/net` or `/Network`, where macOS (and
  often Linux) mounts a network share on lookup, is no local path on any host: the app never
  stats, lists or opens it, and a Claude session there shows a project with no folder.
- The `window.AU` preload bridge and the IPC handlers behind it.
- The two host actions the app can take (opening a terminal, launching Codex on
  a tagged `GOALS.md` item).
- Electron web-contents hardening (CSP, navigation, permissions).
- Reads of a project folder by the main process. It turns Electron's asar handling off
  (`process.noAsar`, first thing in `src/main/main.js` and in each file under `scripts/` that
  Electron is started with), so every read sees plain files and a file named `*.asar` is never
  opened as an archive. The planet read (`src/main/live/system-view.js`) goes by what each
  folder's listing calls a folder and never goes into a link. It accepts that a folder swapped
  for a link between its parent's listing and its own read is read through: that takes a process
  already writing inside the project, on a local, single-user machine. Open Folder checks the
  path just before it hands it to the shell, and accepts on the same grounds that a folder
  swapped for something else in between is opened as it then is.

## Supported versions

Only the latest commit on `main` is supported.
