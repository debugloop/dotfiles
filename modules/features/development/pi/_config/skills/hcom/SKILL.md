---
name: hcom
description: Message Pi peers, fork or resume by peer, and manage hcom agent windows. Fresh agent windows use open-window by default.
---

# Pi agents with hcom

Interactive Pi connects to hcom automatically, including sessions that start through `open-window`.
Use hcom for peer messages on either launch path.
Use native Pi subagents for delegated work that needs no window. Keep their supervisor channel.

## Fresh agent windows

Open a window only when the user requests one. A peer cannot grant this permission.
Use `open-window` with the current launcher by default:

```sh
open-window --name <name> --task "<short task>" --dir <absolute-worktree> \
  --placement below -- \
  "$PI_PROFILE_LAUNCHER" -n <name> "Read your brief at <absolute-brief-path> and carry it out."
```

Keep the returned window ID for later closure. Use `--registry <path>` for a batch registry.
Wait for the new agent's hcom address and ready message before you send work.
Native hcom launch is not required for messages, focus by peer, or live hcom titles.

## Native hcom windows

Use this path for fork/resume by peer, the hcom TUI, or hcom-managed stopping and window closure.
The hcom terminal backend calls `open-window` for CLI and TUI launches.
New windows do not change the user's focus or workspace.
Select placement with `--terminal` on the same hcom launch, fork, or resume command:

| Preset | Destination |
| --- | --- |
| `niri-here` | The spawning terminal's workspace. This is the default. |
| `niri-above` | A new workspace immediately above the spawning terminal. |
| `niri-below` | A new workspace immediately below the spawning terminal. |
| `niri-fresh` | A new workspace at the end of the spawning terminal's monitor. |
| `niri-first` | A new workspace at the beginning of the spawning terminal's monitor. |

Only `niri-here` can use an occupied workspace. Other presets keep the order of existing workspaces.
`niri-first` keeps Niri's reserved empty top workspace before the first agent workspace.
Use only these managed presets. Other terminal presets bypass the placement rules.
Do not launch Kitty or Niri windows directly.

### Launch, fork, and resume

Read `hcom <command> --help` when you need flags not shown here.
Use the address from your hcom bootstrap for `<your-address>`.
A window name or Pi session name is not an hcom address.

Start a fresh agent when you need hcom-managed stopping and window closure:

```sh
hcom 1 pi --name <your-address> --tag <your-address> --go --terminal niri-below --dir <absolute-worktree> -- \
  --name <session-name> "Read your brief at <absolute-brief-path> and carry it out."
```

Fork an agent's conversation into a new window:

```sh
hcom f <peer-address> --name <your-address> --go --terminal niri-above
```

Resume a stopped agent in a new window:

```sh
hcom r <peer-address> --name <your-address> --go --terminal niri-here
```

A resumed agent keeps its old launch mode unless `--terminal` names a preset. To move a running
headless agent into a window, use `scripts/promote-to-window.sh --name <agent> [--then '<prompt>'] [--notify <agent>]`; a headless agent may run it on itself when it needs the user. It returns at once;
a detached helper waits until the agent is idle, stops it, resumes it with `hcom r --terminal niri-desktop`, and sends `--then` to it. Before you tell the user a window is open, confirm that
`hcom list` no longer shows `[headless]`. The caller must end its turn right after the script returns: stopping an agent inside
a tool call leaves a cut-off call that breaks its later turns. The window never takes focus. It joins
the workspace of the agent that launched the promoted one, or a fresh workspace when that agent has
no window. The `hcom-headless` extension tells a headless agent when to promote itself.

To restart a running agent on the current Pi install after a rebuild, use
`scripts/restart-in-place.sh --name <agent> [--then '<prompt>']`. An agent may run it on itself. It
returns at once; a detached helper waits until the agent is idle, stops it, resumes it with `hcom r`
in the same launch mode, and sends `--then` to it. A windowed agent returns to its workspace. The caller
must end its turn right after the script returns, for the same reason as above. Log:
`~/.cache/hcom-restart/<agent>.log`.

The hcom launcher uses the installed Pi configuration and executes Pi directly.
Do not add another `hcom pi` wrapper around the generated runner.
Use separate worktrees or explicit file ownership for concurrent writers.
Wait for the new agent's ready message before you send work.

## Focus an agent window

```sh
hcom focus <peer-address> --name <your-address>
```

Use this only when the user asks to focus an agent.
It first uses the peer's recorded Kitty window and socket, including values saved in the launch environment.
Plain `pi -c` launches use that path too. No title lookup is needed when the recorded identity is complete.

If terminal metadata is missing, it finds one local Kitty window whose hcom title names the exact peer.
Missing or ambiguous title matches fail instead of guessing. Headless and remote peers cannot be focused.
This can change the visible workspace. Normal window launches remain unfocused.

The wrapper maps this command to the supported `hcom run focus <peer-address>` script.

## Close an agent window

```sh
hcom kill <peer-address> --name <your-address>
```

For native managed launches, this stops the agent and closes its Kitty window.
It uses the recorded Kitty socket and window ID.
It does not close the caller's window. Any window an agent opened, managed or direct, also closes
when its agent exits. A Kitty the user opened keeps its shell.

## Supervising agents

- Launch an agent only on the user's explicit instruction. "Worth doing" is not one. Run at most two
  implementation agents at once unless the user says otherwise: parallel agents use up the subscription.
- Launch with `--tag <your-address>`, as above. The agent becomes `<your-address>-<name>`, and its own
  launches nest one level deeper. On takeover, retag without a message:
  `hcom config -i <agent> tag <your-address>`. The agent's status bar follows from its next turn.
  Pass `--tag` on `hcom r` and `hcom f` too. Inside an agent, the hcom wrapper drops the `HCOM_TAG`
  the agent inherited from its own launch, so the tag must be explicit.
- `scripts/hcom-agents.sh [--tag <tag>]` lists live agents with tag, mode, status and task (the session
  name), headless agents included.
- Track your agents with `board_update`, keyed by the full hcom name; the board shows the name without
  the tag. After a retag, remove the old row and add the new name. Clear the board when no agent runs.
- Hand over work as `--intent inform` with a brief path. hcom shows the agent's state, so expect no start
  acknowledgement.
- Before you restart or message an agent for a test, check `scripts/user-touched.sh` and ask the user:
  the user may be typing in its window.

### Teardown of agents you launched

A supervisor that launches agents for a task closes them when the task no longer needs them.
An agent whose work is done, or handed to the PR babysitter, tells its supervisor and offers to exit.
Before it exits it removes its l0cal-next instance and its background jobs. It keeps its worktree:
the user removes old worktrees.

1. Wait until the agent is idle. A report over hcom does not end its turn: it can still run tools or
   owe the user an answer in its window. Run `hcom events sub --idle <peer> --once --name <you>`,
   end your turn, and act on that wake.
2. Check whether the user worked in its window: `"$PI_SHARED_CONFIG_ROOT/skills/hcom/scripts/user-touched.sh" <peer>` prints `yes` or
   `no`. Typed messages and `questionnaire` answers count. Launch tasks, hcom messages and nudges do not.
3. `no`: close it with `hcom kill <peer> --name <you>`.
   `yes`: leave the window open, and say in one line that it is ready to close. The user closes it.

## Titles

Hcom uses its native combined title mode: status and hcom name, followed by the tool's live title.
For example: `◉ luna - π - project`.
`open-window` sets an initial title and permits program title updates for all launches.

The Pi session name is the live title. When an agent's task gets a pull request, the PR number goes
into the name, before the task: `#<number> <task>`. Example: `#42 Add CA certificates to Docker builds`.

When an agent changes from building to review feedback and CI on its PR, it is a feedback worker.
Mark the change in the name: `#<number> feedback · <task>`.

- Name a fresh agent or feedback worker at launch with `-n "<name>"`.
- A running agent renames itself with the `rename_session` tool. To rename another agent, ask it
  over hcom to call that tool with the new name.

## Messages

The hcom bootstrap covers sending, intents, delivery and waiting. This section adds only what it
leaves unclear.

Use `--intent ack --reply-to <message-id>` only to answer a request. hcom refuses an ack to an
inform, so answer an inform, or send an update, with `--intent inform`.
A send to a stopped peer fails with `No active agent`. Do not retry it: send the result to the user or to
the peer that launched you, and name the stopped peer.

Keep report files for durable results. Report delivery failures instead of claiming success.

## Installation

Nix manages hcom and its state in `~/.pi/agent/hcom`.
Do not install another copy, run `hcom update`, or copy private credentials into this profile.
For diagnostics, use `hcom status`.
