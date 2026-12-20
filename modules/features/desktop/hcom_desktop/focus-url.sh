# Serialize link clicks so a second click sees the window opened by the first.
exec flock --close "${XDG_RUNTIME_DIR:?}/hcom-focus-url.lock" \
  python3 @scripts@/hcom-focus-url.py @scripts@/hcom-focus.py @lifecycle@ "$@"
