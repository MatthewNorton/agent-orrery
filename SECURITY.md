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
  traversal paths). A working folder, a remembered or imported project path and a Locate choice
  are held to one local-path rule (`src/main/path-rule.js`), by the spelling alone and alike on
  every host, once the whitespace around the whole path is dropped. It refuses a UNC or device
  path; a `.` or `..` name; a lone surrogate, which Node's file calls write as U+FFFD while the
  shell keeps it; on a drive path, a name ending in a dot or a space, a `:` past the
  drive, and a DOS device name (`NUL`, `CON`, `COM1`, with an extension too); on a POSIX path,
  one through `/net` or `/Network`, where macOS (and often Linux) mounts a network share on
  lookup, their `/System/Volumes/Data/…` forms, `/proc`, or a top-level folder whose name starts
  with a dot (`/.vol`). The app never stats, lists or opens a path so spelled, but for one lstat
  of `/.git`, which follows no link, when it looks for the repository a project is in: with none
  there the project is in no repository, and one that exists is refused. History, Codex and
  Signal drop the records under it; a live Claude session there makes a project with no path,
  and a remembered project so spelled is restored with none, its path kept unused in the state
  file. So a project under a network automount (`/net`, `/Network`) does not appear as a
  project with its folder, by provider: a Codex session there is not shown, nor is a Signal
  folder there, and replay leaves out every record under it, Claude's too; a live Claude session
  there is shown in a system with no folder (no Open Folder, Open Terminal, git status or planets
  of its own); an Ollama `home` set there in `providers.json` is not used, and the Ollama system
  keeps the default one. A network mount on macOS or Linux that is no link (SMB, NFS or FUSE under
  `/Volumes` or `/mnt`, a bind mount, an autofs map other than `/net`) is local by this rule.
  Windows Terminal gets no folder whose path holds a `;`, which it would read as the start of
  another command.
- Universe backups (Settings), a file that may come from anywhere. An import never moves a
  project that already has a folder. A folder it gives a project is shown and not used: the
  project stays missing, and the app neither looks at the folder on disk nor opens a terminal
  there, starts an agent or git in it, reads its `GOALS.md` or shows it with Open Folder, until
  something on this machine names that folder for the project: a transcript, the `projectPath`
  of a Signal watch entry in `providers.json`, or Ollama's home folder; or the user picks it with
  Locate (whose dialog does not start along it) or applies a scan match to it. Which folders are
  unconfirmed is kept in the state file and never read from a backup.
- The `window.AU` preload bridge and the IPC handlers behind it. Open Folder (`au:open`) hands
  the file manager a local folder to show (`shell.showItemInFolder`). The project folder itself
  is never opened, so one macOS takes as a package (`.app` and the like) is shown, not run. On
  Linux, when neither a file manager nor the desktop portal answers, Electron falls back to
  xdg-open on a folder above the project folder: in Electron 45 the folder two levels up
  (`OpenParentFolderFallback` in its `platform_util_linux.cc`). That fallback is taken from
  Electron's source, not its documentation.
- The two host actions the app can take (opening a terminal, launching Codex on
  a tagged `GOALS.md` item).
- Electron web-contents hardening (CSP, navigation, permissions). The page is granted no web
  permission, notifications included: the main process raises the desktop notification for an
  agent that comes to need you (`src/main/attention-notifier.js`), and a click on it brings the
  app's own window forward and, in live, tells the page that agent's ID on the event stream.
- Reads of a project folder by the main process. Before it stats, lists, realpaths or opens a
  project root, or lists a Signal folder `providers.json` watches, or starts a terminal, an agent
  or git in a project root, it walks the root's own path
  (`followRoot` in `src/main/path-safety.js`): each folder on the way with lstat, and each link's
  target with readlink, which do not follow a link they can read (on Windows each opens the link
  itself), and it holds every target to the same local-path rule. On Windows, libuv's lstat
  stats a reparse point it cannot read as a link (a junction to a volume, among others) again,
  following it, so it reports what the point leads to, a folder for a volume, and the walk goes
  through it as one: where such a point leads rests on the kernel, not on the rule. Past a mount
  point (a folder on another volume than its parent's), no name of a relative link's target may
  take it above the mount folder, even on its way back below it, since Windows reads its `..` on
  the mounted volume. The terminal, an agent and git start only in a folder whose real path is
  local too, so a project on a mapped network drive gets none of them,
  and the folder is walked again just before each starts.
  A drive-letter path counts as local by its spelling: a mapped network drive or a `subst` drive
  is read as a local one. The walk holds the root's own path only; a terminal or an agent started
  there reads what it reads, and git status gets the checks in the next item. The main process
  turns Electron's asar handling off (`process.noAsar`, first thing in `src/main/main.js` and in each file under
  `scripts/` that Electron is started with), so every read sees plain files and a file named
  `*.asar` is never opened as an archive. The planet read (`src/main/live/system-view.js`) goes
  by what each folder's listing calls a folder, by the name the disk holds (an entry whose name is
  no text is skipped), and never goes into a link. It accepts that a
  folder swapped for a link, or for anything else, between a check and the read after it (the
  root walk and the read, a parent's listing and a planet folder's own read, the last walk and
  the start of a terminal, an agent or git, or Open Folder's check and the file manager showing
  the folder) is read, shown, opened or started in. That takes a process that can write to the
  folder holding the one swapped: inside the project for a planet folder, the project's parent or
  a folder above it for the root. On a local, single-user machine that is one of the user's own
  processes, the observed agents among them.
- Git status in a project folder (`src/main/vcs-status/`). The app runs git by the absolute
  path it finds on `PATH` (folders spelled local only, never the working folder), only once
  `git version`, asked in git's own folder before the first run, answers 2.38 or newer (the oldest git that reads `GIT_CONFIG_COUNT` and
  `safe.bareRepository`; an older one, or an answer that does not read as a version, gets no
  run and the card reads `Status unavailable`), with no pager, hooks folder (it points at a
  name below the runner's own file, which no folder can be),
  file monitor, untracked cache, transport (`protocol.allow=never`) or lazy fetch from a promisor
  remote, no optional locks, no implicit bare repository (`safe.bareRepository=explicit`), the
  attributes, excludes and order files pinned to the null device (so the user's own global
  attributes and excludes files do not apply here either), and none of the inherited variables
  that point git at another repository, index, object store, work tree, ceiling, configuration
  file (`GIT_CONFIG`), refs store, graft or shallow file, or, on Windows, redirect its standard
  streams. A read is `git config --list`, then `git ls-files --stage` when the index file
  changed, then `git status` with `--untracked-files=no` (git opens no `.git` in an untracked
  folder) and `--ignore-submodules=dirty` (no git runs inside a submodule). Every filter and hook
  the listing names, in any scope, is switched off by name for the later runs, through
  `GIT_CONFIG_COUNT`, so git starts none of the filters, hooks, file monitors or transports the
  repository's configuration names as the listing read it; a process that writes `.git/config`
  between the listing and a later run can name one the listing did not see. Before any run the
  app walks the repository git would find above the project's real path: the `.git` entry, a
  `.git` file's `gitdir:`, `commondir`, object alternates to git's own depth of five, the root
  git would read as a bare repository, and every link below the git folder, the common folder
  and each alternate object folder (all but `lfs` and `annex` at the top, which git does not
  read, and `modules`, which is checked before status). Before status, when the index holds a
  gitlink: `.gitmodules` (refused when it is a link, which git does not track),
  each submodule git folder below `modules` in the git folder and the common folder, checked as
  a gitlink's `.git` is (status reads a gitlink from there when its `.git` fails git's own
  check), every link below each gitlink's and submodule's git folders (but their objects), and
  each folder the index tracks a path in. Each path is read as git reads it and
  held to the local-path rule, and a link to a local folder is walked in turn. It refuses, as
  status unavailable with the code `PROJECT_UNAVAILABLE`, a repository whose `config` or `config.worktree`, or a gitlink's or
  submodule's, has an include of any form or a `refStorage` line that sets more than `files`
  or `reftable` (a refs store at a path, where status reads the refs from); whose listing holds
  a local or worktree value spelled as a share or a `\\.\` or `\??\`
  device path (URL keys aside), starting with `%(prefix)`, or with a `..` part (aliases,
  `core.worktree` and the four files the app pins on git's command line aside), or a refs store at a path (`extensions.refStorage`), or that names a
  submodule git folder (`submodule.<name>.gitdir`, or `extensions.submodulePathConfig`, with
  which git reads one), whatever the value; whose files name
  a path that is not a plain drive or relative path on Windows; whose `.git` folder is reached
  through a link and names a relative `commondir`; whose git folders hold more than 4,096
  folders, 100,000 entries (1,024 at the top of one) or 64 links, or a folder the app may not
  list; or whose index holds more than 32 gitlinks, a gitlink that leaves the repository, lies
  behind a link, or whose `.git` fails the same checks, more than 10,000 tracked folders or 64
  that are links, or a
  tracked folder whose name is no text or that the app may not look at; or, with a gitlink,
  more than 64 submodule git folders, one that fails the same checks or that git would not take
  for a git folder, a file or link among the folders that lead to them, or more than 4,096
  entries in those folders. A gitlink's `.git` must also be one git surely takes for a
  repository (`HEAD` a file, not a link, naming a ref or an object; `objects` and `refs`
  folders), and, with a git older than 2.54, which does not refuse a submodule git folder named
  inside another's, its configuration must set no repository format past 1 and no extension, so
  such a git never falls back to a submodule git folder for it: there, a project with a
  submodule that uses a repository extension reads `Status unavailable`. Git runs at the
  repository's root with `GIT_WORK_TREE` set to it and `GIT_CEILING_DIRECTORIES` at its parent,
  so it reads no other repository, and the repository is looked at again just before each run;
  the links below the top of the git folders, and the tracked folders, are walked once a read.
  The project card then reads `Status unavailable`, never `Clean`. As everywhere, a mapped or
  mounted network drive is local by the rule, though a link below the git folders, or a tracked
  folder that is a link, whose real path is a share is refused, as a project whose real path is
  one is; and a change between the
  last look or walk and git's own read is read, which takes a process that can write to the
  repository.

## Supported versions

Only the latest commit on `main` is supported.
