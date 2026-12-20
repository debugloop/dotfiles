# Save one placement before the lifecycle script stops the agent. Only the
# terminal preset goes to stdout; the window wrapper consumes the file once.
mode=$1
name=$2
[[ $name =~ ^[a-zA-Z0-9_-]+$ ]] || exit 2
case "$mode" in
  restart) pid=$(jq -r '.launch_context.env.KITTY_PID // empty') ;;
  promote) pid=$(jq -r --arg launcher "$3" '.[]? | select(.name == $launcher and .headless == false) | .launch_context.env.KITTY_PID // empty') ;;
  *) exit 2 ;;
esac
anchor=""
if [[ $pid =~ ^[0-9]+$ ]]; then
  anchor=$(niri msg --json windows | jq -r --argjson pid "$pid" --arg mode "$mode" '
    [.[] | select(.pid == $pid)] as $owned |
    if $mode == "promote" then
      $owned | select(length == 1) | .[0].id
    else
      ($owned | map(.workspace_id) | unique | select(length == 1) | .[0]) as $ws |
      first(.[] | select(.workspace_id == $ws and .pid != $pid) | .id) // empty
    end')
fi
file="${XDG_RUNTIME_DIR:-/run/user/$UID}/hcom-placement/$name"
mkdir -p "${file%/*}"
if [[ -n "$anchor" ]]; then
  printf '%s\n' --home-window "$anchor" --placement here >"$file"
else
  printf '%s\n' --from-desktop --placement fresh >"$file"
fi
printf '%s\n' niri-desktop
