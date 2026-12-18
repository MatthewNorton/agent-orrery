# Passive multi-provider tracking

Agent Orrery's passive discovery layer observes Claude Code and Codex session
files, and the local Ollama server, without owning the agents that create them. It never launches or spawns
provider processes, sends commands to a discovered session, or writes to its
transcript. The separate, user-initiated global task workflow may start a new
Codex process for an assigned tagged goal; see [TASK-IDEAS.md](TASK-IDEAS.md).

Claude Code is discovered under `~/.claude/projects`. Codex is discovered
recursively under `~/.codex/sessions` and `~/.codex/archived_sessions`.
Sessions from either provider that report the same working directory share one
project system.

## Generic signal sources

An unrecognized local tool can appear as a metadata-only Signal ship. Create
`providers.json` beside `universe-state.json` and restart the app:

```json
{
  "watch": [
    {
      "directory": "C:\\absolute\\agent-logs",
      "projectPath": "C:\\absolute\\repo",
      "label": "Local Builder"
    }
  ]
}
```

`directory` must be absolute. `projectPath` defaults to that directory, and
`label` is optional. Configuration changes take effect after an app restart.
Agent Orrery recursively stats regular `.json`, `.jsonl`, `.log`, and `.txt`
files but never reads their contents. An optional `extensions` array, such as
`[".log"]`, narrows that list; one that names none of the four is ignored with a
warning. A fresh or changed file produces a
content-free activity signal; generic sources never infer builds, prompts,
subagents, or attention state.

## Local model servers

A model loaded in a local server is tracked by the server itself, whatever
client is driving it: the Ollama desktop app, a script, an editor plugin. The
`local` provider is server-agnostic; Ollama is its first adapter
(`src/main/live/ollama-source.js`). Every five seconds the main process asks
`GET /api/ps` on the loopback Ollama server (`http://127.0.0.1:11434` by
default) which models are loaded. The answer names each model, its memory
split and the time it will be unloaded, which Ollama sets again, from the
request's own keep-alive, each time the model completes a request. Agent
Orrery never reads a chat, a prompt or a response: `/api/ps` is the only
request, and it carries none.

Each loaded model is a red ship named for the server (`Ollama-1`,
`Ollama-2`) with the model name as its tag, in the `Ollama` system, which is
the server's home folder (`~/.ollama`). A served request is an activity on
that ship; a model unloaded from the server departs as "unloaded"; a ship
idle for five minutes warps out like any other and docks again on the next
request. Ollama stops the unload timer while a request runs and sets the
expiry again only when it completes, so a model still listed past its expiry
is mid-request: its ship stays docked, or docks again if it had warped out.
Until a model completes its first request the server reports a fresh expiry
on every poll, so that first request shows as an activity on every poll
rather than one. What `/api/ps` cannot show is a request that began inside
the keep-alive window and is still running: it reads as idle until the
window passes, so a generation longer than five minutes may warp out and
dock again moments later. A model that is loaded but serving nothing is no
activity: the system goes idle with its ships. When the server stops
answering, the feed says "Ollama server offline" and every Ollama ship
departs; "Ollama server online" marks its return.

`providers.json` can turn the adapter off or point it elsewhere:

```json
{ "ollama": false }
{ "ollama": { "host": "127.0.0.1:11500", "home": "D:\\ollama" } }
```

`OLLAMA_HOST` is honoured too, in Ollama's own syntax (`host`, `host:port`,
`http://host[:port]`). Only `http` on a loopback host (`127.0.0.1`,
`localhost`, `0.0.0.0`, `::1`) is accepted; anything else, a LAN address
included, is refused with one warning and no request. A `watch` array is not
required beside an `ollama` entry.

A second local server (LM Studio on `127.0.0.1:1234`, llama.cpp, vLLM) is one
more adapter beside the Ollama one in the main process: the same `local`
provider, its own label and home folder, and its own "in use" signal (LM
Studio lists `state: "loaded"` on `/api/v0/models`). The renderer and the
harness need nothing for it.

## Transcript formats

The transcripts are the providers' own working files, not a published
interface, and either provider may change them without notice. Agent Orrery
reads them defensively: every line is parsed on its own, every field is
checked, and a record it does not recognise is skipped. A format change
therefore never crashes the app; it empties it. To make that visible, each
tailed transcript counts the lines it reads and the records of a kind its
adapter recognises (`claudeRecordFacts`: a `user` or `assistant` message, a
system record or a bookkeeping kind it knows; `codexRecordFacts`: a
`session_meta`, `turn_context`, `response_item` or `event_msg`). One that
reaches 40 lines with none of that kind raises a warning
for its provider, quoting the provider's version when its records name one, in
the console, the event feed and `snapshot.warnings`; the feed panel keeps it
pinned for the rest of the run. A transcript already on disk when the app
starts is tailed from its end, where a long run of bookkeeping records would
look like drift, so its head, where a session opens with its first message, is
counted first, on its first poll: at startup if it is fresh, or when a
session that was cold at startup resumes. A Codex rollout tailed from its
end starts from what its head showed, its own `session_meta`; a fresh rollout
whose metadata cannot be read is never tailed, so the 40-line count runs over
its head at discovery. The bookkeeping records Claude Code writes beside the
messages (`attachment`, `queue-operation`, `file-history-snapshot` and the
rest of the list in `claudeRecordFacts`) count as recognised; about half of a
transcript is such records. `providers.json` errors show the same way.

In both models a Claude record read from a transcript is applied only when
history's timestamp test (`safeTimestamp` in `history/jsonl.js`) accepts it:
a time from 2000 to a day past the clock (live's clock, history's index time).
So the undated bookkeeping Claude Code writes after a turn ends, sometimes days
later, moves no ship's `lastEvent` when live reads it. A line that is not a
JSON object is skipped. Of the records so dated, each model applies only those
that show work (`claudeRecordToSignals` in `transcripts/claude.js`): a turn
end, an assistant message, a prompt or text from the user, or a tool result
with an id. Only such a record makes a ship or moves its `lastEvent` and the
project's `lastActivity`, and history announces a session with the first of
them. A tool call's id is its text as written; any other value is no id, and a call
with none opens no call a result could close and launches no drone, in either
model. History carries an id it does not carry exactly as written under a hash
of it, so a call and its result meet in both models by the same text. History's index gives no place to a Claude
transcript it reads whole (up to 256 KB) that holds no such record; a larger
one is indexed by its dated records and yields nothing. So the records Claude Code writes of its own, dated too (attachments,
queue operations, other `system` records, links), put off no ship's done after
a turn ends and bring back no ship that has gone. A message is read only from
a `user` or `assistant` record: an `api-request-blob` repeats a message of an
API request, tool calls included. Live also dates things by file times, which
these rules do not cover: at startup a Claude transcript modified in the last
five minutes gets a ship at its file's time, whatever its records say, and
each scan dates a project's activity by its transcripts' file times. Live
Codex dates a record with no timestamp by its file's time.

What each adapter depends on, last confirmed against Claude Code 2.1 and
Codex CLI 0.167 (November 2026), and Codex's `FileChange` edit record and the
name of a thread's later rollout against the pre-release Codex CLI
0.174.0-alpha.17 (December 2026):

| Provider | Files | Fields read |
|---|---|---|
| Claude Code | `~/.claude/projects/<slug>/<session>.jsonl`; live only, a session's helpers (subagents) in `<session>/subagents/agent-<hex>.jsonl` (no other file there), whose edits count as the session's own and nothing else of them is applied (playback reads session files only) | `type` (`user`, `assistant`, `system` with `subtype: turn_duration`), `cwd`, `isSidechain`, `timestamp`, `version`; `message.model`, and in `message.content[]` the block `type` (`text`, `tool_use`, `tool_result`), `id`, `name`, `input.file_path` / `pattern` / `description`, `tool_use_id`; the session's title, `aiTitle` of an `ai-title` record and `customTitle` of a `custom-title` one (`claudeTitle`), kept only while the ship's log records words; recognised and skipped: the other bookkeeping kinds listed in `claudeRecordFacts` |
| Codex | `~/.codex/sessions/**/rollout-<time>-<thread>.jsonl`, and `rollout-<time>-<thread>_<rollout>.jsonl` for a later rollout of a thread (`thread/revert` writes one), plus `~/.codex/archived_sessions/**`; the thread id in the name is the session | `type` (`session_meta`, `turn_context`, `response_item`, `event_msg`), `timestamp`; in `payload`: `id`, `session_id`, `cwd`, `thread_source`, `source`, `parent_thread_id`, `forked_from_id`, `agent_path`, `model`, `model_provider`, `cli_version`, `type` (`message`, `function_call`, `custom_tool_call`, their `_output` forms, `patch_apply_end`, `item_completed`, `task_started`, `task_complete`, `turn_aborted`, `thread_settings_applied`), `thread_id`, `call_id`, `name`, `role`, `content[].text`, `changes`, `success`; in an `item_completed` payload's `item`: `type` (`FileChange`), `status` (`completed`), `id`, `changes`. An applied patch is a `patch_apply_end` with `success: true` (a rollout in Codex's legacy history mode) or a completed `FileChange` item (one in its paginated history mode); either counts the paths its `changes` name |

A Codex rollout is read from its own `session_meta`, a line that both models
look for within the file's first 256 KiB: the first whose `id` is the thread its
name gives (in either case; the session keeps the name's lower-case id), or the
first in a file whose name gives none, which Codex's own reader takes as the
rollout's (later ones are copied from fork history). Codex writes a fork as its
own `session_meta`, the parent's records copied whole, then a
`thread_settings_applied` event whose `thread_id` names the fork. When the
fork's own `session_meta` names Codex CLI 0.152.0 or later, both models skip
everything from a `session_meta` of another thread up to that event, so a fork
counts only its own edits; a rollout from an older CLI, which wrote no event
naming the fork, is read whole as before. A Codex session id or parent
reference that is a UUID is kept in lower case, and any other as written; a
Claude session id keeps its file name's case. A thread's later rollout is read
beside its other rollouts, under the same ship. A rollout file whose name gives
a UUID is told apart from the others by its name alone: by the thread id it
gives (with a later rollout's own id). A file whose name gives none is told
apart by its name, in either case, and the session its own `session_meta` names,
so it keeps its tail when it moves between `sessions/` and `archived_sessions/`.
Such a file never hides a rollout that Codex named, whatever thread its
`session_meta` names. Two such files with the same name, in either case, whose
`session_meta` names the same session are one rollout to both models, in
whatever folders they sit.

Both models count the files of a Codex session's patches by one rule, in one
record per session: a file counts once in it for the patch's call id (for its
time when it has none), so an id that comes back naming other files counts
those. A file counts only inside the session's project, known by its path
relative to it, so spellings that differ only in separators or `.` segments
count once, and so do casings where the project's names ignore case. A patch
that names no file in the project is not kept, so its id can count a file later.
History drops a patch record whose own `timestamp` does not parse, or falls
before 2000 or more than 24 h past the index clock, even when its payload has a
time. Live times a record by its own time, else its payload's, else the
rollout's modification time at the poll that reads it, so two patches of one
file with neither a call id nor a time count once when read in one poll, and
twice when read in two polls. One record of a patch counts at most 256 files.
The record keeps the names of up to 2,048 counted files; past that, the patches
named longest ago forget their files' names but stay counted, so neither they
nor copies of them count a further file in it. It keeps up to 32,768 patches;
past that, the patch named longest ago is dropped, and counts its files again if
a rollout names it again. Claude edits are counted by a rule of their own.

Live's record of a session starts empty when the app starts and holds only the
patches live has read since; a rollout tailed from its end at startup adds none
of those it already held. So a patch that two rollouts of one session both
record counts once in live when both copies were written while live tailed both
files. As of Codex CLI 0.174.0-alpha.17, Codex writes no patch into two rollouts
of a thread: `thread/revert` starts the later rollout with its own
`session_meta` alone and refers to the earlier one's records instead of copying
them.

The adapters are `src/main/transcripts/claude.js` and
`src/main/transcripts/codex.js`; the fixtures in `test/support/transcripts.js`
are the executable half of this table. When the warning fires, the repair is in
those two files, and `src/main/live/drift.js` is the canary.
