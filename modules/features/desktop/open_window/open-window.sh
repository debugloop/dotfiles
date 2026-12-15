#!/usr/bin/env bash
# Opens a Kitty or qView window on niri, relative to the caller's Kitty window, or to the niri window
# --home-window names. It never focuses the new window.
set -euo pipefail

usage() {
  echo "usage: open-window --name N --task T [--dir D] [--placement here|above|below|fresh|first] [--from-desktop | --home-window ID] [--registry FILE] [--dry-run] [--gui] -- COMMAND..." >&2
  exit 2
}

name="" task="" dir="$PWD" placement="here" registry="" dry_run=0 from_desktop=0 gui=0 home_window_arg=""
while (($#)); do
  case "$1" in
    --name) name="${2:?}"; shift 2 ;;
    --task) task="${2:?}"; shift 2 ;;
    --dir) dir="${2:?}"; shift 2 ;;
    --placement) placement="${2:?}"; shift 2 ;;
    --from-desktop) from_desktop=1; shift ;;
    --home-window) home_window_arg="${2:?}"; shift 2 ;;
    --registry) registry="${2:?}"; shift 2 ;;
    --dry-run) dry_run=1; shift ;;
    --gui) gui=1; shift ;;
    --) shift; break ;;
    *) usage ;;
  esac
done
[[ -n "$name" && -n "$task" ]] || usage
[[ "$name" =~ ^[A-Za-z0-9._-]+$ ]] || { echo "the name must match [A-Za-z0-9._-]+" >&2; exit 2; }
[[ "$placement" =~ ^(here|above|below|fresh|first)$ ]] || usage
[[ -z "$home_window_arg" || ("$home_window_arg" =~ ^[0-9]+$ && $from_desktop == 0) ]] || usage
((dry_run || $#)) || usage
if ((gui)); then
  if ((from_desktop)) || [[ -n "$home_window_arg" || "$placement" != here || $# != 2 || "${1:-}" != qview ]]; then
    echo "--gui supports only 'qview IMAGE' on the caller's workspace" >&2
    exit 2
  fi
  image="$2"
  [[ "$image" = /* ]] || image="$dir/$image"
  image="$(realpath -e -- "$image")"
  [[ -f "$image" && -r "$image" ]] || { echo "qView needs a readable local file" >&2; exit 2; }
fi
((from_desktop)) || [[ -n "$home_window_arg" || -n "${KITTY_PID:-}" ]] || { echo "run this from a Kitty window" >&2; exit 1; }

title="$name · $task"

windows_json() { niri msg --json windows; }
workspaces_json() { niri msg --json workspaces; }
workspace_idx_of_id() { workspaces_json | jq -r --argjson id "$1" '.[] | select(.id == $id) | .idx'; }
niri_action() {
  local response
  response="$(printf '%s\n' "$1" | socat - "UNIX-CONNECT:$NIRI_SOCKET")"
  if ! jq -e 'has("Ok")' <<<"$response" >/dev/null; then
    printf '%s\n' "$response" >&2
    return 1
  fi
}
start_time() { sed 's/.*) //' "/proc/$1/stat" | awk '{print $20}'; }

# One Kitty process can own several OS windows. The n-th terminal child pairs with the n-th niri
# window only while each OS window holds one Kitty window.
resolve_home_window() {
  local pid=$$ parent
  while parent="$(ps -o ppid= -p "$pid" | tr -d ' ')" && [[ -n "$parent" && "$parent" != "$KITTY_PID" ]]; do
    ((parent > 1)) || { echo "no ancestor of this process is a child of Kitty $KITTY_PID" >&2; return 1; }
    pid="$parent"
  done
  local -a children=() wins=()
  local c
  while read -r c; do children+=("$(start_time "$c") $c"); done \
    < <(ps -o pid=,tty= --ppid "$KITTY_PID" | awk '$2 != "?" {print $1}')
  mapfile -t children < <(printf '%s\n' "${children[@]}" | sort -n | awk '{print $2}')
  mapfile -t wins < <(windows_json | jq -r --argjson pid "$KITTY_PID" '[.[] | select(.pid == $pid) | .id] | sort | .[]')
  if ((${#wins[@]} == 1)); then echo "${wins[0]}"; return; fi
  ((${#children[@]} == ${#wins[@]})) || {
    echo "Kitty $KITTY_PID has ${#children[@]} terminals but ${#wins[@]} niri windows; cannot tell which is home" >&2
    return 1
  }
  local i
  for i in "${!children[@]}"; do
    [[ "${children[$i]}" == "$pid" ]] && { echo "${wins[$i]}"; return; }
  done
  echo "the terminal $pid is not a terminal child of Kitty $KITTY_PID" >&2
  return 1
}

if ((from_desktop)); then
  home_window=""
  home_workspace_id="$(workspaces_json | jq -er '.[] | select(.is_focused) | .id')"
elif [[ -n "$home_window_arg" ]]; then
  home_window="$home_window_arg"
  home_workspace_id="$(windows_json | jq -er --argjson w "$home_window" '.[] | select(.id == $w) | .workspace_id')" ||
    { echo "no niri window $home_window on a workspace" >&2; exit 1; }
else
  home_window="$(resolve_home_window)"
  home_workspace_id="$(windows_json | jq -r --argjson w "$home_window" '.[] | select(.id == $w) | .workspace_id')"
fi
home_idx="$(workspace_idx_of_id "$home_workspace_id")"
home_output="$(workspaces_json | jq -r --argjson id "$home_workspace_id" '.[] | select(.id == $id) | .output')"

# Niri can reserve an empty workspace above the first normal workspace.
first_workspace_idx() {
  local occupied
  occupied="$(windows_json | jq '[.[].workspace_id] | unique')"
  workspaces_json | jq -r --arg out "$home_output" --argjson occ "$occupied" '
    [.[] | select(.output == $out)] | min_by(.idx) |
    .idx + (if .name == null and (.id as $i | $occ | index($i) | not) then 1 else 0 end)'
}

target_idx() {
  local current_home_idx
  current_home_idx="$(workspace_idx_of_id "$home_workspace_id")"
  case "$placement" in
    here) echo "$current_home_idx" ;;
    above) echo "$current_home_idx" ;;
    below) echo "$((current_home_idx + 1))" ;;
    first) first_workspace_idx ;;
    fresh)
      local occupied
      occupied="$(windows_json | jq '[.[].workspace_id] | unique')"
      workspaces_json | jq -r --arg out "$home_output" --argjson occ "$occupied" '
        [.[] | select(.output == $out)] | max_by(.idx) |
        .idx + (if .is_active or .name != null or (.id as $i | $occ | index($i)) then 1 else 0 end)'
      ;;
  esac
}

if ((dry_run)); then
  echo "home_window=$home_window home_idx=$home_idx home_output=$home_output placement=$placement target_idx=$(target_idx) title=\"$title\""
  exit 0
fi

# One launch owns staging until its window reaches the destination.
exec {launch_lock}>"${NIRI_SOCKET:?}.open-window.lock"
flock "$launch_lock"

# Reuse old staging, or name the last empty workspace on the focused output.
staging_id="$(workspaces_json | jq -er '
  ([.[] | select(.name == "launcher-staging")][0] //
    ((.[] | select(.is_focused) | .output) as $out |
      [.[] | select(.output == $out)] | max_by(.idx))) | .id')"
if windows_json | jq -e --argjson id "$staging_id" 'any(.[]; .workspace_id == $id)' >/dev/null; then
  echo "the staging workspace is occupied" >&2
  exit 1
fi
cleanup_staging() {
  niri_action "$(jq -nc --argjson id "$staging_id" \
    '{Action: {UnsetWorkspaceName: {reference: {Id: $id}}}}')"
}
launch_dir=""
cleanup() {
  cleanup_staging
  if [[ -n "$launch_dir" ]]; then rm -rf -- "$launch_dir"; fi
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
name_staging() {
  niri_action "$(jq -nc --argjson id "$staging_id" \
    '{Action: {SetWorkspaceName: {name: "launcher-staging", workspace: {Id: $id}}}}')"
}
name_staging

# If the user views the empty workspace, use the new empty workspace after it instead.
if next_staging_id="$(workspaces_json | jq -er --argjson id "$staging_id" '
  (.[] | select(.id == $id and .is_active) | .output) as $out |
    [.[] | select(.output == $out)] | max_by(.idx) | .id')"; then
  [[ "$next_staging_id" != "$staging_id" ]] || { echo "cannot create inactive staging" >&2; exit 1; }
  cleanup_staging
  staging_id="$next_staging_id"
  name_staging
fi

existing="$(windows_json | jq -c '[.[].id]')"

# Niri gives spawned commands an activation token. Remove it before they start.
launch_dir="$(mktemp -d "${XDG_RUNTIME_DIR:-${TMPDIR:-/tmp}}/open-window.XXXXXXXX")"
app_id="open-window-staging-$(od -An -N16 -tx1 /dev/urandom | tr -d ' \n')"
socket="unix:${XDG_RUNTIME_DIR:-${TMPDIR:-/tmp}}/open-window-${app_id#open-window-staging-}.sock"

spawn_gui() {
  # qView requests activation after it creates a window. Disable that protocol for this launch.
  # shellcheck disable=SC2016
  niri msg action spawn -- env -u XDG_ACTIVATION_TOKEN -u DESKTOP_STARTUP_ID \
    QT_WAYLAND_DISABLED_INTERFACES=xdg_activation_v1 \
    sh -c '
      if [ "${OPEN_WINDOW_QVIEW_RULE:-}" != 1 ]; then
        echo "reload the open-window Niri rule before retrying" >"$1/error"
        exit 1
      fi
      printf "%s\n" "$$" >"$1/pid" || exit 1
      shift
      exec "$@"
    ' sh "$launch_dir" @qview@ -platform wayland "$image"
}

spawn_kitty() (
# The window closes when the command exits. Under fish the title stays fixed while it runs.
# Session metadata applies only to this OS window, rather than every future window.
# jq emits shell quoting understood by Kitty's session parser.
command_line="$(jq -nr --arg name "$name" --arg title "$title" --arg ready "$launch_dir/ready" \
  --args '["env", "WINDOW_NAME=" + $name, "WINDOW_TITLE=" + $title, "WINDOW_READY=" + $ready,
    "sh", "-c", $ARGS.positional[0], "sh"] + $ARGS.positional[1:] | @sh' -- \
  'export WINDOW_TTY="$(tty)"; while [ ! -e "$WINDOW_READY" ]; do
      [ -d "${WINDOW_READY%/ready}" ] || exit 1
      sleep 0.05
    done
    shell="$(getent passwd "$(id -un)" | cut -d: -f7)"
    printf "\033]2;%s\033\\" "$WINDOW_TITLE"
    case "$shell" in
      */fish)
        printf "%s\0" "$@" >"${WINDOW_READY%/ready}/argv"
        exec "$shell" -i -C "
          function fish_title; echo \$WINDOW_TITLE; end
          set -l launch_dir (path dirname -- \$WINDOW_READY)
          set -l launch_argv (string split0 <\$launch_dir/argv)
          set -e WINDOW_READY
          rm -rf -- \$launch_dir
          # Startup commands need full job control to run in their own foreground group.
          status job-control full
          command \$launch_argv
          exit
        "
        ;;
    esac
    rm -rf -- "${WINDOW_READY%/ready}"
    unset WINDOW_READY
    exec "$@"' "$@")"
printf 'exec %s\n' "$command_line" >"$launch_dir/command"
printf 'os_window_class %s\nlaunch sh %s\n' "$app_id" \
  "$(printf '%s' "$launch_dir/command" | jq -Rrs '@sh')" >"$launch_dir/session"
niri msg action spawn -- env -u XDG_ACTIVATION_TOKEN -u DESKTOP_STARTUP_ID \
  kitty --directory "$dir" --session "$launch_dir/session" \
  --listen-on "$socket" \
  -o 'allow_remote_control=password' -o 'remote_control_password="" @title-policy@'
)
if ((gui)); then
  spawn_gui
else
  spawn_kitty "$@"
fi

window_ids="" stable=0
for _ in $(seq 1 50); do
  if [[ -f "$launch_dir/error" ]]; then
    printf '%s\n' "$(<"$launch_dir/error")" >&2
    exit 1
  fi
  if ((gui)); then
    if [[ -f "$launch_dir/pid" ]] && read -r qview_pid <"$launch_dir/pid"; then
      next_ids="$(windows_json | jq -r --argjson pid "$qview_pid" --arg app '@qview-app-id@' \
        '[.[] | select(.pid == $pid and (.app_id // "" | test($app))) | .id] | sort[]')"
      # The first run opens the Welcome dialog as well as the image.
      if [[ -n "$next_ids" && "$next_ids" == "$window_ids" ]]; then
        stable=$((stable + 1))
        ((stable >= 2)) && break
      else
        stable=0
        window_ids="$next_ids"
      fi
    fi
  else
    window_ids="$(windows_json | jq -r --arg app "$app_id" --argjson old "$existing" \
      '.[] | select(.app_id == $app and (.id as $i | $old | index($i) | not)) | .id' | head -1)"
    [[ -n "$window_ids" ]] && break
  fi
  sleep 0.2
done
[[ -n "$window_ids" ]] || { echo "the window for $name did not appear" >&2; exit 1; }
mapfile -t new_windows <<<"$window_ids"

if ! windows_json | jq -e --arg ids "$window_ids" --argjson staging "$staging_id" '
  map(select(.workspace_id == $staging) | .id) as $staged |
  $ids | split("\n") | all(tonumber as $id | $staged | index($id) != null)' >/dev/null; then
  echo "the window missed staging; reload the open-window Niri rule before retrying" >&2
  exit 1
fi

# Set the display title before moving the window somewhere visible. The child
# stays gated until placement completes. A temporary title permits OSC updates.
if ((!gui)); then
  kitten @ --to "$socket" set-window-title --match all --temporary "$title"
fi

if [[ "$placement" == here ]]; then
  for window in "${new_windows[@]}"; do
    niri_action "$(jq -nc --argjson window "$window" --argjson workspace "$home_workspace_id" \
      '{Action: {MoveWindowToWorkspace: {window_id: $window, reference: {Id: $workspace}, focus: false}}}')"
  done
else
  # Niri moves an inactive workspace without activating it.
  staging_output="$(workspaces_json | jq -r --argjson id "$staging_id" '.[] | select(.id == $id) | .output')"
  if [[ "$staging_output" != "$home_output" ]]; then
    niri_action "$(jq -nc --argjson id "$staging_id" --arg output "$home_output" \
      '{Action: {MoveWorkspaceToMonitor: {reference: {Id: $id}, output: $output}}}')"
  fi
  home_idx="$(workspace_idx_of_id "$home_workspace_id")"
  staging_idx="$(workspace_idx_of_id "$staging_id")"
  case "$placement" in
    above) destination_idx="$((home_idx - (staging_idx < home_idx)))" ;;
    below) destination_idx="$((home_idx + 1 - (staging_idx < home_idx)))" ;;
    first) destination_idx="$(first_workspace_idx)" ;;
    fresh) destination_idx="$(workspaces_json | jq -r --arg out "$home_output" '[.[] | select(.output == $out)] | max_by(.idx) | .idx')" ;;
  esac
  niri_action "$(jq -nc --argjson id "$staging_id" --argjson index "$destination_idx" \
    '{Action: {MoveWorkspaceToIndex: {reference: {Id: $id}, index: $index}}}')"
fi
if ((gui)); then
  rm -rf -- "$launch_dir"
else
  touch "$launch_dir/ready"
  # Kitty removes the session files after it sees ready.
fi
launch_dir=""
cleanup_staging
trap - EXIT INT TERM
home_idx="$(workspace_idx_of_id "$home_workspace_id")"
for window in "${new_windows[@]}"; do
  placed_idx="$(workspace_idx_of_id "$(windows_json | jq -r --argjson w "$window" '.[] | select(.id == $w) | .workspace_id')")"
  # The registry lets a caller close a batch of windows later.
  if [[ -n "$registry" ]]; then printf '%s\t%s\t%s\t%s\n' "$name" "$window" "$placed_idx" "$task" >>"$registry"; fi
  echo "window=$window workspace_idx=$placed_idx home_idx=$home_idx placement=$placement title=\"$title\""
done
