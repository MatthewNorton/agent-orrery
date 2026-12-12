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
Codex CLI 0.167 (November 2026):

| Provider | Files | Fields read |
|---|---|---|
| Claude Code | `~/.claude/projects/<slug>/<session>.jsonl` | `type` (`user`, `assistant`, `system` with `subtype: turn_duration`), `cwd`, `isSidechain`, `timestamp`, `version`; `message.model`, and in `message.content[]` the block `type` (`text`, `tool_use`, `tool_result`), `id`, `name`, `input.file_path` / `pattern` / `description`, `tool_use_id`; recognised and skipped: the bookkeeping kinds listed in `claudeRecordFacts` |
| Codex | `~/.codex/sessions/**/rollout-*-<uuid>.jsonl` and `~/.codex/archived_sessions/**` | `type` (`session_meta`, `turn_context`, `response_item`, `event_msg`), `timestamp`; in `payload`: `id`, `session_id`, `cwd`, `thread_source`, `source`, `parent_thread_id`, `forked_from_id`, `agent_path`, `model`, `model_provider`, `cli_version`, `type` (`message`, `function_call`, `custom_tool_call`, their `_output` forms, `patch_apply_end`, `task_started`, `task_complete`, `turn_aborted`), `call_id`, `name`, `role`, `content[].text`, `changes`, `success` |

The adapters are `src/main/transcripts/claude.js` and
`src/main/transcripts/codex.js`; the fixtures in `test/support/transcripts.js`
are the executable half of this table. When the warning fires, the repair is in
those two files, and `src/main/live/drift.js` is the canary.
