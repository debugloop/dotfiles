"""Focus an existing desktop window or explain how to open one."""

import json
import re
import runpy
import shlex
import subprocess
import sys


def local_name(name):
    if name == "all" or not re.fullmatch(r"[a-z0-9_][a-z0-9_-]*", name):
        raise ValueError(f"Not a single local agent: {name}")
    return name


def resume_command(name, tag=None):
    command = ["hcom", "r", name, "--terminal", "niri-desktop", "--go"]
    if tag:
        command.extend(["--tag", tag])
    return shlex.join(command)


def follow(peer, focus):
    agents = json.loads(subprocess.check_output(["hcom", "list", "--json"], text=True, timeout=5))
    matches = [agent for agent in agents if peer in (agent["name"], agent["base_name"])]
    if len(matches) > 1:
        raise ValueError(f"Multiple agents match {peer}.")
    if matches:
        agent = matches[0]
        name = local_name(agent["base_name"])
        if agent.get("headless"):
            raise ValueError(
                f"{name} is running headless. Once idle with no unread messages, run:\n"
                f"{shlex.join(['hcom', 'kill', name])}\n"
                f"After it has stopped, run:\n{resume_command(name, agent.get('tag'))}"
            )
        focus["focus_agent"](agent, name)
        return

    stopped = subprocess.run(
        ["hcom", "list", "--stopped", peer, "name"],
        capture_output=True, text=True, timeout=5,
    )
    if stopped.returncode or not stopped.stdout.strip():
        raise ValueError(f"No running or stopped agent found for {peer}.")
    name = local_name(stopped.stdout.strip())
    raise ValueError(f"{name} is stopped. To resume it in a window, run:\n{resume_command(name)}")


def parse_link(url):
    # Older links name a bus. The work bus is now the only one; the personal bus is retired.
    match = re.fullmatch(r"hcom-focus://(?:(personal|work)/)?([a-z0-9_][a-z0-9_-]*)", url)
    if match is None:
        raise ValueError("Expected hcom-focus:// followed by a local peer name.")
    bus, peer = match.groups()
    if bus == "personal":
        raise ValueError(f"The personal hcom bus is retired. Cannot open {peer}.")
    return local_name(peer)


def main(focus_script, urls):
    try:
        if len(urls) != 1:
            raise ValueError("Expected one hcom focus link.")
        peer = parse_link(urls[0])
        follow(peer, runpy.run_path(focus_script))
    except (OSError, ValueError, subprocess.SubprocessError) as error:
        print(f"hcom-focus-url: {error}", file=sys.stderr)
        subprocess.run(
            ["notify-send", "--", "Could not focus hcom agent", str(error)],
            check=False,
        )
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1], sys.argv[2:]))
