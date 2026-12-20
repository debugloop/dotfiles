# hcom removes terminal identity. Restore the caller for placement.
export KITTY_PID="${HCOM_WINDOW_KITTY_PID:-}"
placement=(--placement "$1")
if [[ "$1" == desktop ]]; then
  placement=(--from-desktop)
elif [[ -n "${HCOM_WINDOW_HOME:-}" ]]; then
  placement+=(--home-window "$HCOM_WINDOW_HOME")
fi
# Nested launches must use their own window as the anchor.
unset HCOM_WINDOW_HOME
override="${XDG_RUNTIME_DIR:-/run/user/$UID}/hcom-placement/$2"
if [[ -f "$override" ]]; then
  mapfile -t placement <"$override"
  rm -f -- "$override"
fi
exec open-window --name "hcom-$2" --task "hcom $3" --dir "${4:-$PWD}" \
  "${placement[@]}" -- "$BASH" "$5"
