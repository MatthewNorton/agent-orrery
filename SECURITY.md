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
warning (see `docs/MULTI-PROVIDER.md`). Beside a Claude Code session's own
transcript, the live view reads its helpers' (`<session>/subagents/agent-<hex>.jsonl`,
no other file there, looked for once at startup beside each session the scan
reaches (not one of a forgotten project), then only beside a session written in
the last 15 minutes, one with a helper it began tailing or read from in the last
4 hours, or one whose folder the startup look could not resolve or list, or
lstat a helper's transcript in, just then), and takes
only their file edits inside the project's folder from them (a helper's `cwd` is
never adopted). A session whose name is empty, `.` or `..` has none. The scan
takes a helper's transcript, and each poll (once a second) reads it, only while
the real path of its `subagents` folder is the projects folder's own real path
with `<slug>/<session>/subagents` after it (compared without case on Windows),
so no symbolic link or junction on the way, one spelled by volume id included,
which lstat takes for a folder, leads a read out of `~/.claude/projects`; when
a poll finds the folder elsewhere or cannot resolve it just then, the helper is
not read again until a scan finds the folder in place, and then reads on from
where it stopped; when a poll finds the folder gone, or in place with the
transcript gone or not a plain file, or a scan finds the session's own
transcript gone, it forgets the helper and reads it no more, and a transcript
there again, the same one moved back included, is taken for a helper not seen
before: read from its start with its edits counting again, as for a session's
own transcript, or, beside a session whose helpers the startup look could not
note, from its end. The transcript
must also be a plain file by lstat, not a symbolic link. A hard link is not detected, as for a
session's own transcript. A folder or transcript swapped for a link between a
poll's check and its read is read through for that poll, which takes a process
that can write there. Reports in these areas are especially welcome:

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
  unconfirmed is kept in the state file and never read from a backup. Adding folders (Settings,
  `projectAdd`) confirms only the folders the user picks; one that an unconfirmed project holds,
  by its spelling in any letter case, is refused as IN_USE. A project id in a backup must be
  well formed (no lone surrogate), as every id the app makes is; one that is not is skipped.
- The `window.AU` preload bridge and the IPC handlers behind it. Open Folder (`au:open`) hands
  the file manager a local folder to show (`shell.showItemInFolder`). The project folder itself
  is never opened, so one macOS takes as a package (`.app` and the like) is shown, not run. On
  Linux, when neither a file manager nor the desktop portal answers, Electron falls back to
  xdg-open on a folder above the project folder: in Electron 45 the folder two levels up
  (`OpenParentFolderFallback` in its `platform_util_linux.cc`). That fallback is taken from
  Electron's source, not its documentation. The SHIP'S LOG's Export .md (`au:trail-export`,
  `src/main/ipc/trail.js`) takes a project id and nothing else, from the app's own page only, one
  export at a time: main finds the project among those the window shows, writes the file itself
  where the user chose in the save dialog, and answers with the file's name, never its folder.
  The log's recording level (`au:trail-settings`, the same file), from the app's own page only,
  takes nothing, which answers the level, or exactly `{ level: 1 }` or `{ level: 2 }`, which main
  saves in `trail-settings.json` and applies; anything else is refused and changes nothing.
  Adding folders and forgetting several projects (`projectAdd`, `projectForgetMany`,
  `src/main/ipc/project-roster.js`) act in LIVE only and from the app's own page only. Add takes
  nothing: main opens the folder picker, so the page names no path, and refuses more than 256
  folders. Forget takes at most 10,000 project ids, each checked; main asks in a native
  confirmation that names up to ten of the projects, each as one plain line, and counts the
  rest, and after it looks again at only the projects it asked about, so it forgets none it did
  not ask about.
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
- The ship's log on disk (`src/main/trail/`), written by the app only (`npm start`; a test mode,
  shots or polish run keeps it in memory): one JSON file per UTC day, `trail/YYYY-MM-DD.json` in
  the app's userData folder beside `universe-state.json`, and `trail/forgotten.json`, the
  projects forgotten and when. It holds times, provider, model and ship names, session and project
  ids, the files a session edited as paths relative to the project, with their top-level folders
  and planet keys (a root, a drive or share, or a `..` name is not kept; a project whose folder is
  the home folder or one above it, or is not known in canonical form, keeps none of the three,
  which would spell the home folder's name, and no project keeps them while the home folder itself
  is not in canonical form), counts of tool calls by kind (`Exploring`,
  `Building` and the like), waits and how a session ended; never prompt or reply text, a shell
  command or its output, file contents, a full path of a file or a tool's detail. At recording
  level 2, which the user turns on in Settings (level 1, signals only, is the default and keeps
  none), it also holds each Claude Code session's title: the newest `custom-title` record of its
  transcript (the name the user gave the session) or else `ai-title` (Claude's own words for it),
  words the user may have typed, kept as one plain line of at most 120 characters, in the file of
  every day the session has a crumb on, each written again when the title changes or when it is
  read back holding another, or none
  (`transcripts/claude.js`, `trail/crumbs.js`). The level is kept in `trail-settings.json` beside
  `universe-state.json`, outside the log's folder, read as the log's own files are
  (`trail/versioned.js`: a plain file, never a link); a file that is missing, unreadable, from a
  later version or holds anything but level 2 is level 1, and a test mode keeps the level in
  memory. A file that could not be read when the app started (held by another program) is level 1
  as well, and until it can be read, or a level is chosen, the day files are neither read nor
  written, so a level 2 out of reach costs no saved title; a forget does not wait for that: the days are
  read at level 1 for it, and the log goes on at level 1 for the rest of the run. A move to level 1 takes hold even when the file cannot be written; a move to level 2
  waits for the file. Going back to level 1 takes every title from memory and
  writes the days that held one at once, and a day file read at level 1 that holds a title is
  written again without it at the next save, as is one at either level that holds a title the read did not keep (one the gate refuses, one
  on an entry that is not read or that lists a session again); a day file the log does not read (the kinds a forget
  does not reach, below) keeps any title it holds. A project id is
  the one `universe-state.json` already keeps: for Claude Code, Claude's own folder name for the
  project, which spells its path. Every crumb, recorded or read back, passes one gate
  (`trail/crumbs.js`). Session history can request recorded builds from one session through
  `au:system`. Main checks the trusted frame, the exact project and session fields, the visible
  project, and the session hash against that project's newest 20 logged sessions. It reapplies
  the home-folder rule. Only builds from the newest 2,000 retained records can contribute times,
  counts, folder keys and labels, and plain project-relative file names. A name that would be
  shortened is withheld. This reads the in-memory log and grants no file access. The renderer
  inserts names as text and releases the snapshot on close.
  The window also gets the log in words (`trail/words.js`), in a getSystem
  answer and in LIVE `trail` events (what a session did, `trail/did.js`, in the same words): a `trail` event names its project by the id the window already
  holds for every project, and no session id crosses (a session is named by a hash), nor a file's
  absolute path (a file is relative to its project, and under the home-folder rule not named);
  each ship, model, drone, file or folder name and a session's title as one plain line with a
  cap, its tabs and line breaks turned to spaces and its other control characters, its format
  characters (bidi marks among them) and its line and paragraph separators taken out
  (`plainLine`, `shared/values.js`); the SHIP'S LOG panel
  (`app/panels/log/panel.js`, `did.js`, `timeline.js`, `route.js`) sets every word of it as text, never as markup
  (the only markup there is `route.js`'s route glyph, a constant); a
  name made only of characters a plain line takes out is `unnamed folder` or `unnamed file`. Export .md writes a
  project's log as Markdown in the same words (`trail/markdown.js`), so the file holds what the
  panel shows, and no id or absolute path: each ship, model, drone, file, folder and project name,
  and a session's title, sits in a code span whose fence is longer than any run of backticks in
  it, so a name makes no heading, list, link, image or HTML in a Markdown reader. The file and its offered name call the
  project by its name only when it has a folder in canonical form and its name is not its id (a
  Claude Code id spells a path, and the home-folder rule cannot place a folder spelled any other
  way); else `a project`, and the home folder or one above it `Home folder`, so the
  account's name is not written either (`ipc/trail.js`). File names are days the
  app makes; no id or path names a file. The folder is
  checked before the load and before each save that reads or writes it: lstat must find a plain
  folder, and its real path must be the state folder's own `trail` (on Windows lstat takes a
  junction spelled by volume id for a folder); anything else in its place keeps the log in memory
  for the run. One run uses the folder at a time: `trail/trail.lock`, made exclusively (never
  through a link) at the load, before anything in the folder is read (the load makes the folder when
  there is none), holds its process id and a token of its own, and is removed at its stop. Each load
  and save reads the token back before it reads, writes or deletes anything in the folder; a run
  that held the lock and finds another's token in it keeps its log in memory for the rest of the
  run. A run that finds the lock held before it ever held one reads, writes and deletes nothing
  there, temp files included, says so above its feed, and looks again at each save: a lock that
  moved on, was given up or was replaced meanwhile is a running copy's, and the run's log stays in
  memory; one still exactly as first found once it counts as left behind is taken over, and the
  log is read and saved from then. A lock is taken over when its process is gone, when its process id is this
  process's own (an id the system gave again), when it last changed before the system started or
  over 15 minutes ago (a running copy moves it on every 5), or when it has no owner in it a minute
  after it was made. Whoever can write in the userData folder
  can so keep a run's log in memory, by a lock or anything else in its place. A day file and
  `forgotten.json` are read through `shared/plain-file.js` (a plain file under 4 MB, opened without
  following a link where the platform can, read through the descriptor it checked) and written by
  temp file and rename, the forget record synced to the disk before its rename. A day file it cannot
  parse is renamed `.unreadable`; a link, a file over 4 MB or one from a later version is left as it
  is, the link for good and the others until the log's retention passes their day; one dated after
  tomorrow at the load is not written over before its day, when it is read and merged. A
  `forgotten.json` it cannot parse, or one holding a value it refuses, can no longer say which
  crumbs a forget took: every day file beside it is set aside as `.unreadable`, where the copies
  stay until the log's retention passes their day, then the record, as `forgotten.json.unreadable`
  over the copy set aside before; a new one starts, and the app says so above its feed. When one
  cannot be set aside, the record and the day files not yet set aside stay as they are, the log
  stays in memory for the run, and the app says how many it set aside. A `forgotten.json` that is a
  link, over 4 MB or from a later version is left as it is and keeps the log in memory for the run;
  one it cannot read yet holds the log back until it can. The log keeps the newest 180 days with
  crumbs and 40,000 crumbs at most; a day it drops goes from disk at the next save, with every older
  day file, and so does a day with only the app's watched times once it is older than 180 days; a
  delete that fails is tried again at the next save, and the forget record keeps what it holds for a
  dropped day until the day's files are gone. Only plain files under names the app makes are
  deleted. Forgetting a project records it in `forgotten.json` before its days are rewritten, so no
  crumb of it from before the forget is read back, even once the project returns. Only a project
  that can have crumbs on disk is recorded: one with crumbs in the log, or every one while a day
  file the log has not read in is left (one it could not read, one it leaves as it is below, a
  dropped day not yet deleted), while the log could not read its folder yet (a forget before the
  first load reads it first, and records each project it finds there), or when the forget's save
  could not write a day, which may still hold crumbs the log dropped; so projects a backup added,
  which have no crumbs, leave none while every day file is read in and written. The record is
  never written over the 4 MB it is read under. Past it, only the cutoffs the log is sure of (the
  projects found with crumbs, and those the record already held) are written, and none when those
  alone are over 4 MB; the others stay unsaved. The save that finds the record past it sets aside as
  `.unreadable`, at once, each day the log could not read, each day left past the load's budget and
  each day a forget's save could not write, and the app says how many above its feed; each is never
  read again and kept until the log's retention passes its day (a day a forget's save could not
  write is written again from the log in memory); one that cannot be set aside is deleted at the
  stop where it can be, but for a day left past the budget. The record is not tried again until
  another forget or a prune changes it. When the record cannot be written, the stop sets aside
  (or, failing that, deletes) each day file the forget's save could not write, and deletes each
  day the log could not read; a
  forget whose record was never written (`forgotten.json` could not be read, the app was killed
  first, or the forget was made in a run that does not hold the lock), or whose cutoff the cap
  left out while a day file the log has not read in stays on disk (one from a later version; one
  it had neither set aside nor deleted by the stop; or one it could not set aside before the app
  was killed), holds only while `universe-state.json` keeps its own record of it. A forget does
  not reach the files the app refuses to read: `.unreadable` copies, a file from a later version,
  one over 4 MB, a link in a day's place, and, until they are read, days past the 16 MB the load
  reads. Nor does it reach a day file dated after tomorrow: its crumbs are later than the forget,
  so they are read once its day comes, whether or not the project is still forgotten. And nothing
  is written while the folder is not used (anything but the log's own plain
  folder, a folder that cannot be checked, or one another run holds). A folder swapped for a link
  between that check and a write is written, renamed or deleted through: that takes a process
  already writing in the app's state folder.

## Supported versions

Only the latest commit on `main` is supported.
