# Keep the return window scoped to the current compositor instance.
state_dir="${XDG_RUNTIME_DIR}/niri-focus-urgent"
mkdir -p "$state_dir"
state_file="$state_dir/${NIRI_SOCKET##*/}"
exec 9<>"$state_file"
flock -x 9
return_id="$(cat "$state_file")"

windows="$(niri msg --json windows)"
window_id="$(jq -r '
  map(select(.is_urgent and (.is_focused | not)))
  | sort_by(.id)
  | .[0].id // empty
' <<<"$windows")"

if [[ -n "$window_id" ]]; then
  niri msg action focus-window --id "$window_id"
  if [[ -z "$return_id" ]]; then
    # Zero marks a sequence that started without a focused window.
    jq -r 'map(select(.is_focused)) | .[0].id // 0' <<<"$windows" >"$state_file"
  fi
elif [[ -n "$return_id" ]]; then
  : >"$state_file"
  if jq -e --arg id "$return_id" 'any(.[]; (.id | tostring) == $id)' <<<"$windows" >/dev/null; then
    niri msg action focus-window --id "$return_id"
  fi
fi
