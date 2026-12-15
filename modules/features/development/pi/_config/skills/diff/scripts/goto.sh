#!/usr/bin/env bash
# Moves an open diffbandit window to a file, and optionally to a line, without focusing the window.
# usage: goto.sh <window-id> <path> [<line>] [--left]
set -euo pipefail

side=right
args=()
for arg in "$@"; do
  case "$arg" in
    --left) side=left ;;
    -h|--help) echo "usage: goto.sh <window-id> <path> [<line>] [--left]" >&2; exit 0 ;;
    *) args+=("$arg") ;;
  esac
done
((${#args[@]} >= 2)) || { echo "usage: goto.sh <window-id> <path> [<line>] [--left]" >&2; exit 2; }
window="${args[0]}" path="${args[1]}" line="${args[2]:-0}"
[[ "$line" =~ ^[0-9]+$ ]] || { echo "line must be a number" >&2; exit 2; }

pid="$(niri msg -j windows | jq -r --argjson id "$window" '.[] | select(.id == $id) | .pid')"
[[ -n "$pid" ]] || { echo "no niri window $window" >&2; exit 1; }

# The diffbandit window runs kitty > shell > diffbandit > nvim > nvim --embed, which owns the socket.
descendants() { local p; for p in $(pgrep -P "$1"); do echo "$p"; descendants "$p"; done; }
socket=
for p in $(descendants "$pid"); do
  candidate="${XDG_RUNTIME_DIR:-/run/user/$(id -u)}/nvim.$p.0"
  [[ -S "$candidate" ]] && { socket="$candidate"; break; }
done
[[ -n "$socket" ]] || { echo "window $window runs no nvim with a socket" >&2; exit 1; }

lua="$(dirname "$(readlink -f "$0")")/goto.lua"
quote() { printf "'%s'" "${1//\'/\'\'}"; }
nvim --server "$socket" --remote-expr \
  "luaeval('dofile(_A[1])(_A[2], _A[3], _A[4])', [$(quote "$lua"), $(quote "$path"), $line, $(quote "$side")])"
echo
