#!/usr/bin/env bash
set -euo pipefail
TMPDIR=$(mktemp -d)
trap 'rm -rf "$TMPDIR"' EXIT
export XDG_RUNTIME_DIR="$TMPDIR"
export HCOM_WINDOW_KITTY_PID=123 HCOM_WINDOW_HOME=7
niri() { printf '%s\n' "$windows"; }
open-window() {
  [[ $KITTY_PID == 123 && ! -v HCOM_WINDOW_HOME ]] || exit 1
  printf '%s\n' "$@"
}
export -f niri
export PATH="$TMPDIR:$PATH"
{
  printf '#!%s\n' "$BASH"
  declare -f open-window
  printf 'open-window "$@"\n'
} > "$TMPDIR/open-window"
chmod +x "$TMPDIR/open-window"
export windows='[{"pid":123,"id":1,"workspace_id":9},{"pid":456,"id":2,"workspace_id":9}]'
agent='{"name":"peer","headless":false,"launch_context":{"env":{"KITTY_PID":"123"}}}'
check_window() {
  local preset=$1
  shift
  bash window.sh "$preset" test pi '/my dir' 'run me' > "$TMPDIR/actual"
  printf '%s\n' --name hcom-test --task 'hcom pi' --dir '/my dir' "$@" -- "$(command -v bash)" 'run me' | diff -u - "$TMPDIR/actual"
}
check_window here --placement here --home-window 7
[[ $(bash -eu -o pipefail placement.sh restart test <<<"$agent") == niri-desktop ]]
check_window desktop --home-window 2 --placement here
check_window desktop --from-desktop
bash -eu -o pipefail placement.sh promote test peer <<<"[$agent]"
check_window desktop --home-window 1 --placement here
windows='[]'
for mode in restart promote; do
  input=$agent
  if [[ $mode == promote ]]; then input="[$agent]"; fi
  bash -eu -o pipefail placement.sh "$mode" test peer <<<"$input"
  check_window desktop --from-desktop --placement fresh
done
