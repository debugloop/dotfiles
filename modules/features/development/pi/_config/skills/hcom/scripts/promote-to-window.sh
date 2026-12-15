#!/usr/bin/env bash
# usage: promote-to-window.sh --name <agent> [--then <prompt>] [--notify <agent>]
# Moves a headless hcom Pi agent into a window on the user's screen, keeping its session.
# An agent may run it on itself: it returns at once and a detached helper does the work after the
# agent's turn has ended, because stopping the agent inside a tool call leaves a cut-off call in its
# session that breaks every later turn. So the caller must end its turn right after this returns.
# The helper waits until the agent is listening, stops it, resumes it with `hcom r` in a window, waits
# until hcom shows it without [headless], then sends --then to it (and an inform to --notify).
# The window never takes focus. It joins the workspace of the hcom agent that launched this one; if
# that agent or its window is gone, it lands on a fresh workspace at the end of the focused output.
# Log: ~/.cache/hcom-promote/<agent>.log
set -euo pipefail
name="" then="" notify=""
while (($#)); do
  case "$1" in
    --name) name=$2; shift 2 ;;
    --then) then=$2; shift 2 ;;
    --notify) notify=$2; shift 2 ;;
    --helper) helper=1; shift ;;
    *) echo "unknown argument: $1" >&2; exit 2 ;;
  esac
done
[[ -n "$name" ]] || { echo "usage: $0 --name <agent> [--then <prompt>] [--notify <agent>]" >&2; exit 2; }
[[ -n "$then" ]] || then="You are now in a window on the user's screen, no longer headless. Continue where you left off. Ask the user directly; questionnaire works now."

agent() { hcom list --json 2>/dev/null | jq -c --arg n "$name" '.[]? | select(.name == $n)'; }

if [[ -z "${helper:-}" ]]; then
  info=$(agent)
  [[ -n "$info" ]] || { echo "no running hcom agent named $name" >&2; exit 1; }
  [[ $(jq -r .headless <<<"$info") == true ]] || { echo "$name already has a window"; exit 0; }
  log="$HOME/.cache/hcom-promote/$name.log"; mkdir -p "${log%/*}"
  setsid nohup "$0" --helper --name "$name" --then "$then" --notify "$notify" >"$log" 2>&1 </dev/null &
  echo "Promotion of $name scheduled. End your turn now and call no other tool: the window opens"
  echo "once you are idle, and your next instructions arrive there over hcom. Log: $log"
  exit 0
fi

# The helper must not act as the agent it stops; hcom would record the agent as its own launcher.
unset HCOM_PROCESS_ID HCOM_LAUNCHED HCOM_PTY_MODE HCOM_BACKGROUND HCOM_LAUNCHED_BY HCOM_LAUNCH_BATCH_ID \
  HCOM_LAUNCH_EVENT_ID HCOM_LAUNCH_START_EVENT_ID HCOM_LAUNCHED_PRESET HCOM_INSTANCE_NAME HCOM_NAME

say() { echo "$(date -u +%FT%TZ) $*"; }
# hcom's ready event names the agent that launched this one.
launcher_of() {
  hcom events --agent "$1" --type life --last 50 2>/dev/null |
    jq -rs '[.[] | select(.data.action == "ready")] | last | .data.by // empty'
}
# The niri window of a windowed agent's Kitty, when that Kitty owns exactly one niri window.
window_of() {
  local kitty
  kitty=$(hcom list --json 2>/dev/null | jq -er --arg n "$1" \
    '.[]? | select(.name == $n and .headless == false) | .launch_context.env.KITTY_PID | select(. != null)') || return 1
  niri msg --json windows | jq -er --argjson pid "$kitty" '[.[] | select(.pid == $pid) | .id] | select(length == 1) | .[0]'
}

# hcom reports a listening agent with status_age_seconds 0, so idle means listening on three polls in a row.
info="" idle=0
for _ in $(seq 1 300); do
  info=$(agent)
  [[ -n "$info" ]] || { say "$name is gone before promotion"; exit 1; }
  if [[ $(jq -r .status <<<"$info") == listening ]]; then idle=$((idle + 1)); else idle=0; fi
  ((idle >= 3)) && break
  sleep 2
done
[[ $(jq -r .status <<<"$info") == listening ]] || { say "$name did not become idle within 10 minutes"; exit 1; }
launcher=$(launcher_of "$name" || true)
say "$name idle; launched by ${launcher:-unknown}"

# The hcom window wrapper reads this file once, for this agent's next window.
placement_file="${XDG_RUNTIME_DIR:-/run/user/$UID}/hcom-placement/$name"
mkdir -p "${placement_file%/*}"
if [[ -n "$launcher" && "$launcher" != user ]] && home=$(window_of "$launcher"); then
  printf '%s\n' --home-window "$home" --placement here >"$placement_file"
  say "joining $launcher's workspace (niri window $home)"
else
  printf '%s\n' --from-desktop --placement fresh >"$placement_file"
  say "no launcher window; using a fresh workspace on the focused output"
fi

hcom kill "$name"
for _ in $(seq 1 30); do [[ -z "$(agent)" ]] && break; sleep 1; done
[[ -z "$(agent)" ]] || { say "$name still runs after kill"; rm -f -- "$placement_file"; exit 1; }
say "stopped; resuming in a window"

if ! hcom r "$name" --go --terminal niri-desktop; then
  rm -f -- "$placement_file"
  say "resume in a window failed; resuming $name headless so it is not lost"
  hcom r "$name" --go --headless || true
  [[ -n "$notify" ]] && hcom send "@$notify" --from window-promote --intent inform -- \
    "Promotion of $name to a window failed; it runs headless again. Log: ~/.cache/hcom-promote/$name.log"
  exit 1
fi
for _ in $(seq 1 60); do
  info=$(agent)
  [[ -n "$info" && $(jq -r .headless <<<"$info") == false ]] && break
  sleep 1
done
[[ -n "$info" && $(jq -r .headless <<<"$info") == false ]] || { say "$name did not come up in a window"; exit 1; }
say "$name is windowed"

# window-promote is no agent, so a reply to it fails; name a real recipient.
reply_to=${notify:-${launcher:-}}
[[ -n "$reply_to" && "$reply_to" != user ]] && then="$then Reply over hcom to $reply_to, not to window-promote."
hcom send "@$name" --from window-promote --intent request -- "$then"
if [[ -n "$notify" ]]; then
  hcom send "@$notify" --from window-promote --intent inform -- "$name is now in a window on the user's screen."
fi
say done
