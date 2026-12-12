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
- Reads of a project folder by the main process. Before it stats, lists, realpaths or opens a
  project root, or starts a terminal, an agent or git in it, it walks the root's own path
  (`followRoot` in `src/main/path-safety.js`): each folder on the way with lstat, and each link's
  target with readlink, which never follow the last link (on Windows each opens the link itself,
  and lstat calls a junction to a volume a folder, which the walk goes through as one), and it
  holds every target to the same local-path rule. The terminal, an agent and git start only in a
  folder whose real path is local too, so a project on a mapped network drive gets none of them,
  and the folder is walked again just before each starts.
  A drive-letter path counts as local by its spelling: a mapped network drive or a `subst` drive
  is read as a local one. The walk holds the root's own path only; a program started there reads
  what it reads. Git, for one, follows a `.git` file's `gitdir:`, a `commondir`, object
  alternates and configuration includes, looks for `.git` in the folders above the root, and
  runs the filters a repository's configuration names. The main process turns Electron's asar
  handling off (`process.noAsar`, first thing in `src/main/main.js` and in each file under
  `scripts/` that Electron is started with), so every read sees plain files and a file named
  `*.asar` is never opened as an archive. The planet read (`src/main/live/system-view.js`) goes
  by what each folder's listing calls a folder, by the name the disk holds (an entry whose name is
  no text is skipped), and never goes into a link. It accepts that a
  folder swapped for a link, or for anything else, between a check and the read after it (the
  root walk and the read, a parent's listing and a planet folder's own read, the last walk and
  the start of a terminal, an agent or git, or Open Folder's check and the shell's open) is read,
  opened or started in. That takes a process that can write to the folder holding the one
  swapped: inside the project for a planet folder, the project's parent or a folder above it for
  the root. On a local, single-user machine that is one of the user's own processes, the
  observed agents among them.

## Supported versions

Only the latest commit on `main` is supported.
