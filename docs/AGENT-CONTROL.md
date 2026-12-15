# Open Terminal control

`Open Terminal` returns to the terminal running the selected agent. In the
first-person cockpit it targets that exact ship's session, including when several
agents share a project. A drone returns to its known parent session. The project
card targets its sole live agent; with several agents it asks you to select one.
Only a dormant project, with no live agents, opens a fresh shell at its directory.

An agent that needs you is one step from its terminal. Each row of the Needs you
panel has its own `Open Terminal` under the agent (a click on the row itself
still follows the agent), Shift N opens the terminal of the first agent that
needs you, and a click on an agent's desktop notification brings the app's window
forward, follows that agent, then asks for its terminal. All three target the
agent's own ship, so an agent whose terminal cannot be found reports so; none of
them opens a new shell.

The main process raises that notification (`<agent> needs you`) when an agent
starts waiting on a question or a permission in LIVE. On Windows and Linux it
stays on screen until you click or dismiss it; on macOS it follows the system's
banner setting and then waits in Notification Center. Either way it is closed
once that agent no longer needs you or leaves. Its
click restores, shows and focuses the window, then tells the page which agent it
was for. With a dialog (Settings, Go to) open the page asks for the terminal
without opening the cockpit under the dialog, and a click while the cockpit is
still opening on another agent does nothing. During history playback a click
only brings the window forward.

The action is available only in **LIVE** mode for a project that still exists.
During history replay it stays visible but disabled; return to LIVE before
opening a terminal. Main handles one request at a time, so while one is pending
every Open Terminal control waits. A failed or unavailable terminal request is
reported where it was asked for, in the project card, the cockpit or the Needs
you row (in a toast if history playback has started by then, or if the row is
not on screen), and in a toast that names the agent for Shift N and a
notification; a failure for the agent the cockpit follows is told in the cockpit
alone. A terminal request's failure that comes back while a dialog (Settings,
Go to) is open shows at once where it was asked for, and a screen reader hears
it when the dialog closes; a failure told in a toast shows then. None exposes
paths or operating-system details.

On Windows, a fixed PowerShell helper uses the local Claude session registry or
the OS's open-file ownership for a Codex rollout to identify the running process.
It validates the process name and start time before attaching to its console.
Classic console windows are focused directly. For Windows Terminal, a temporary,
unique console title identifies the exact tab and pane through accessibility;
the original title is restored afterward, and unsuccessful searches restore the
previous tab. No project-name or window-title guessing is used.

On macOS, the registry or `lsof` identifies the process and `ps` resolves its TTY.
A fixed AppleScript selects the existing Terminal.app tab with that TTY. macOS
may require Automation permission for this action. Other macOS terminal hosts
and Linux are unsupported. Closed, inaccessible, or headless agent sessions
report that their terminal cannot be found; they never fall back to a new shell.

On both platforms, a Claude session registry entry counts when it names the
session and the project's folder, by its real path or as the project spells it
(a project reached through a junction, a `subst` drive or a symbolic link).

For a Codex thread with more than one rollout in flight, both platforms ask about
the newest: the rollout whose own id (a UUIDv7) holds the latest UTC time, rather
than the one whose name, which holds local time, sorts last. A rollout whose id
is not a UUIDv7 ranks below those, by its name. Rollouts whose ids are dated more
than 24 hours past this computer's clock, read once per request, rank below
those, and among themselves by name. A file whose name gives no session id ranks
below every rollout whose name gives one.

The renderer supplies only a live project or ship ID through the existing
one-argument bridge. Main resolves the session from its own tracker and revalidates
the local project directory. It accepts no renderer-supplied paths, PIDs,
executables, commands, prompts, or arguments. Helper input is data, never code;
helpers have bounded execution and output. A dormant project's shell still uses
the fixed Windows Terminal app alias or `/usr/bin/open -a Terminal`, with its
working directory passed as one opaque argument. Windows Terminal reads a `;` in its arguments
as the start of another command, so a folder whose path holds one gets no Windows Terminal.
See [MACOS-LAUNCH.md](MACOS-LAUNCH.md).

The terminal control is not an agent launcher: it does not launch or pretype a
provider command or prompt, and Agent Orrery never owns, manages, types into,
or terminates the independent agent or terminal process. If the user later starts an
agent there, the ordinary passive tracker observes it like every other session.

The global IDEAS queue is a separate, explicit task workflow. After the user
assigns an idea to a project, that workflow can write a tagged `GOALS.md` item
and start Codex without opening a terminal. Its boundaries and completion
tracking are documented in [TASK-IDEAS.md](TASK-IDEAS.md).
