#!@shell@
# Front end for terminal-browser. Upstream `new-tab` opens a split pane when no
# browser runs in this terminal tab. With open-window on PATH, this script
# reuses the single running browser or opens a new one in its own window.
set -euo pipefail

real=@real@
jq=@jq@

if [[ ${1-} != new-tab ]] || ! command -v open-window >/dev/null; then
  exec "$real" "$@"
fi

url=""
for arg in "${@:2}"; do
  case $arg in
    --browser | --browser=*) exec "$real" "$@" ;;
    -h | --help) exec "$real" "$@" ;;
    -*) ;;
    *) [[ -z $url ]] && url=$arg ;;
  esac
done

browsers=$("$real" ls --all --json)
if [[ $("$jq" '[.browsers[] | select(.inCurrentTab)] | length' <<<"$browsers") -gt 0 ]]; then
  exec "$real" "$@"
fi

mapfile -t keys < <("$jq" -r '.browsers[].key' <<<"$browsers")
case ${#keys[@]} in
  0)
    exec open-window --name browser --task "Browser" -- "$real" open ${url:+"$url"}
    ;;
  1)
    exec "$real" new-tab --browser "${keys[0]}" ${url:+"$url"}
    ;;
  *)
    printf 'terminal-browser: %d browsers are open. Pass --browser with one of: %s\n' \
      "${#keys[@]}" "${keys[*]}" >&2
    exit 2
    ;;
esac
