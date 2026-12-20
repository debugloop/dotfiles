"""Focus a desktop window or ask the Pi lifecycle helper to open one."""

import os
import re
import runpy
import subprocess
import sys


def follow(peer, focus, lifecycle):
    agent = lifecycle["find_agent"](peer)
    if agent:
        canonical = lifecycle["local_name"](agent["base_name"])
        try:
            focus["focus_agent"](agent, canonical)
            return
        except focus["NoAgentWindow"]:
            pass
    lifecycle["open_session"](peer, agent, "niri-desktop")


def parse_link(url):
    # Older links name a bus. The work bus is now the only one; the personal bus is retired.
    match = re.fullmatch(r"hcom-focus://(?:(personal|work)/)?([a-z0-9_][a-z0-9_-]*)", url)
    if match is None:
        raise ValueError("Expected hcom-focus:// followed by a local peer name.")
    bus, peer = match.groups()
    if bus == "personal":
        raise ValueError(f"The personal hcom bus is retired. Cannot open {peer}.")
    return peer


def main(focus_script, lifecycle_script, urls):
    try:
        if len(urls) != 1:
            raise ValueError("Expected one hcom focus link.")
        peer = parse_link(urls[0])
        os.environ.pop("PI_PROFILE_LAUNCHER", None)
        follow(peer, runpy.run_path(focus_script), runpy.run_path(lifecycle_script))
    except (OSError, ValueError, subprocess.SubprocessError) as error:
        print(f"hcom-focus-url: {error}", file=sys.stderr)
        subprocess.run(
            ["notify-send", "--", "Could not open hcom agent", str(error)],
            check=False,
        )
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1], sys.argv[2], sys.argv[3:]))
