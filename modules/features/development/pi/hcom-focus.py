"""Focus a local hcom agent's Kitty window."""

import argparse
import json
import subprocess
import sys
from pathlib import Path


class NoAgentWindow(ValueError):
    pass


def focus_by_title(agent, canonical):
    name = agent.get("name") or canonical
    tool = agent.get("tool", "")

    def matches(window):
        app_id = window.get("app_id") or ""
        if app_id != "kitty" and not app_id.startswith("open-window-"):
            return False
        icon, _, title = (window.get("title") or "").partition(" ")
        if icon not in {"▶", "◉", "■", "◎", "✗", "⊘", "○"}:
            return False
        return title == name or title == f"{name} [{tool}]" or title.startswith(f"{name} - ")

    windows = json.loads(subprocess.check_output(
        ["niri", "msg", "--json", "windows"], text=True, timeout=5
    ))
    found = [window for window in windows if matches(window)]
    if not found:
        raise NoAgentWindow(f"No hcom-titled Kitty window matches {name}; terminal metadata is unavailable.")
    if len(found) != 1:
        raise ValueError(f"Multiple windows match {name}; refusing to guess.")
    subprocess.run(["niri", "msg", "action", "focus-window", "--id", str(found[0]["id"])],
                   check=True, timeout=5)


def focus(peer, sender=None, command="hcom"):
    peer = peer.removeprefix("@")
    if not peer or ":" in peer:
        raise ValueError("Specify a local hcom peer address.")
    identity = ["--name", sender] if sender else []
    canonical = subprocess.check_output(
        [command, "list", peer, "name", *identity], text=True, timeout=5
    ).strip()
    agents = json.loads(subprocess.check_output(
        [command, "list", "--json", *identity], text=True, timeout=5
    ))
    agent = next((row for row in agents if row["base_name"] == canonical), None)
    if agent is None:
        raise ValueError("The peer is no longer active.")
    focus_agent(agent, canonical)


def focus_agent(agent, canonical):
    if agent.get("headless"):
        raise NoAgentWindow("The peer has no GUI terminal.")
    context = agent.get("launch_context") or {}
    recorded_env = context.get("env") or {}
    socket = context.get("kitty_listen_on") or recorded_env.get("KITTY_LISTEN_ON", "")
    pane = str(context.get("pane_id") or recorded_env.get("KITTY_WINDOW_ID") or "")
    if (not socket.startswith("unix:") or not pane.isdecimal()
            or int(pane) < 1 or not Path(socket[5:]).is_socket()):
        focus_by_title(agent, canonical)
        return
    subprocess.run(
        ["kitten", "@", "--to", socket, "focus-window", "--match", f"id:{pane}"],
        check=True, timeout=5,
    )


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("peer", help="Local hcom peer address")
    parser.add_argument("--name", help="Your hcom address")
    parser.add_argument("--hcom-command", default="hcom", help=argparse.SUPPRESS)
    args = parser.parse_args()
    try:
        focus(args.peer, args.name, args.hcom_command)
    except (OSError, ValueError, subprocess.SubprocessError) as error:
        sys.exit(f"hcom focus: {error}")


if __name__ == "__main__":
    main()
