export HCOM_WINDOW_KITTY_PID="${KITTY_PID:-}"
export HCOM_TERMINAL=niri-here
if [[ "${1:-}" == focus ]]; then
  set -- run focus "${@:2}"
fi
