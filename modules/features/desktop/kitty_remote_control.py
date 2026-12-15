# Kitty calls is_cmd_allowed for every remote control request without a password.
#
# Requests through the terminal (TTY) can come from any program output, so none
# are allowed.
#
# Requests through the socket come from processes of this user only, because
# the socket is in $XDG_RUNTIME_DIR. terminal-browser uses these commands to
# split a pane, find its pane, and send text to it. hcom also closes agent windows.
SOCKET_COMMANDS = {"ls", "goto-layout", "launch", "send-text", "focus-window", "close-window", "set-window-title"}
SOCKET_ACTIONS = {"move_window left", "move_window right", "move_window up", "move_window down"}


def is_cmd_allowed(cmd, window, from_socket, extra_data):
    name = cmd.get("cmd")
    payload = cmd.get("payload") or {}
    if not from_socket:
        return False
    if name in SOCKET_COMMANDS:
        return True
    return name == "action" and payload.get("action") in SOCKET_ACTIONS
