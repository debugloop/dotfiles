#!/usr/bin/env bash
# usage: restart-in-place.sh --name <agent> [--then <prompt>]
# Restarts a running hcom Pi agent on the current Pi install, keeping its session, its hcom name,
# its launch mode and, for a windowed agent, its niri workspace. Use it after a Pi or hcom rebuild.
# An agent may run it on itself: it returns at once and a detached helper does the work after the
# agent's turn has ended, because stopping the agent inside a tool call leaves a cut-off call in its
# session that breaks every later turn. So the caller must end its turn right after this returns.
# The helper waits until the agent is listening, stops it, resumes it with `hcom r`, waits until hcom
# shows it again, and sends --then to it.
# Log: ~/.cache/hcom-restart/<agent>.log
set -euo pipefail
name="" then=""
while (($#)); do
  case "$1" in
    --name) name=$2; shift 2 ;;
    --then) then=$2; shift 2 ;;
    --helper) helper=1; shift ;;
    *) echo "unknown argument: $1" >&2; exit 2 ;;
  esac
done
[[ -n "$name" ]] || { echo "usage: $0 --name <agent> [--then <prompt>]" >&2; exit 2; }
[[ -n "$then" ]] || then="You were restarted on the current Pi install. Continue where you left off."

agent() { hcom list --json 2>/dev/null | jq -c --arg n "$name" '.[]? | select(.name == $n)'; }

if [[ -z "${helper:-}" ]]; then
  [[ -n "$(agent)" ]] || { echo "no running hcom agent named $name" >&2; exit 1; }
  log="$HOME/.cache/hcom-restart/$name.log"; mkdir -p "${log%/*}"
  setsid nohup "$0" --helper --name "$name" --then "$then" >"$log" 2>&1 </dev/null &
  echo "Restart of $name scheduled. End your turn now and call no other tool: the agent restarts"
  echo "once it is idle, and a message over hcom confirms the restart. Log: $log"
  exit 0
fi

# The helper must not act as the agent it stops; hcom would record the agent as its own launcher.
unset HCOM_PROCESS_ID HCOM_LAUNCHED HCOM_PTY_MODE HCOM_BACKGROUND HCOM_LAUNCHED_BY HCOM_LAUNCH_BATCH_ID \
  HCOM_LAUNCH_EVENT_ID HCOM_LAUNCH_START_EVENT_ID HCOM_LAUNCHED_PRESET HCOM_INSTANCE_NAME HCOM_NAME \
  HCOM_DIR HCOM_TAG PI_CODING_AGENT_DIR PI_PROFILE_LAUNCHER
# Resolve hcom and Pi from the current install, not from the store paths the old session inherited.
export PATH="/etc/profiles/per-user/$USER/bin:$PATH"

say() { echo "$(date -u +%FT%TZ) $*"; }

# hcom reports a listening agent with status_age_seconds 0, so idle means listening on three polls in a row.
info="" idle=0
for _ in $(seq 1 900); do
  info=$(agent)
  [[ -n "$info" ]] || { say "$name is gone before the restart"; exit 1; }
  if [[ $(jq -r .status <<<"$info") == listening && $(jq -r .unread_count <<<"$info") == 0 ]]; then
    idle=$((idle + 1))
  else
    idle=0
  fi
  ((idle >= 3)) && break
  sleep 2
done
((idle >= 3)) || { say "$name did not become idle within 30 minutes"; exit 1; }
headless=$(jq -r .headless <<<"$info")
tag=$(jq -r '.tag // empty' <<<"$info")
say "$name idle; headless=$headless tag=${tag:-none}"

# Record the workspace of the agent's Kitty window while it still exists.
# The hcom window wrapper reads the placement by the agent's base name, without its tag.
base=$(jq -r '.base_name // empty' <<<"$info")
placement_file="${XDG_RUNTIME_DIR:-/run/user/$UID}/hcom-placement/${base:-$name}"
mode=(--headless)
if [[ "$headless" != true ]]; then
  mode=(--terminal niri-desktop)
  kitty=$(jq -r '.launch_context.env.KITTY_PID // empty' <<<"$info")
  workspace=""
  if [[ -n "$kitty" ]]; then
    workspace=$(niri msg --json windows | jq -r --argjson pid "$kitty" \
      '[.[] | select(.pid == $pid) | .workspace_id] | unique | select(length == 1) | .[0]')
  fi
  # A window that stays on the workspace anchors the new one there. Without one, use a fresh workspace.
  neighbour=""
  if [[ -n "$workspace" ]]; then
    neighbour=$(niri msg --json windows | jq -r --argjson pid "$kitty" --argjson ws "$workspace" \
      '[.[] | select(.workspace_id == $ws and .pid != $pid) | .id] | first // empty')
  fi
  mkdir -p "${placement_file%/*}"
  if [[ -n "$neighbour" ]]; then
    printf '%s\n' --home-window "$neighbour" --placement here >"$placement_file"
    say "returning to workspace $workspace next to niri window $neighbour"
  else
    printf '%s\n' --from-desktop --placement fresh >"$placement_file"
    say "no other window on the agent's workspace; using a fresh workspace on the focused output"
  fi
fi

hcom kill "$name"
for _ in $(seq 1 30); do [[ -z "$(agent)" ]] && break; sleep 1; done
[[ -z "$(agent)" ]] || { say "$name still runs after kill"; rm -f -- "$placement_file"; exit 1; }
say "stopped; resuming"

tag_args=()
[[ -n "$tag" ]] && tag_args=(--tag "$tag")
if ! hcom r "$name" --go "${tag_args[@]}" "${mode[@]}"; then
  rm -f -- "$placement_file"
  say "resume failed; trying headless so $name is not lost"
  hcom r "$name" --go "${tag_args[@]}" --headless || { say "headless resume failed too; run: hcom r $name"; exit 1; }
fi
for _ in $(seq 1 60); do
  info=$(agent)
  [[ -n "$info" ]] && break
  sleep 1
done
[[ -n "$info" ]] || { say "$name did not come back"; exit 1; }
say "$name is back; headless=$(jq -r .headless <<<"$info")"

hcom send "@$name" --from restart-in-place --intent inform -- "$then"
say "done"
