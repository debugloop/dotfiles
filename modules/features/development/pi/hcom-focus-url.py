"""Focus or resume a local hcom agent from a desktop link."""

import json
import os
import re
import runpy
import subprocess
import sys
import time


def find_agent(peer):
    agents = json.loads(subprocess.check_output(
        ["hcom", "list", "--json"], text=True, timeout=5
    ))
    matches = [agent for agent in agents if peer in (agent["name"], agent["base_name"])]
    if len(matches) > 1:
        raise ValueError(f"Multiple agents match {peer}.")
    return matches[0] if matches else None


def resume(canonical):
    return subprocess.run(
        ["hcom", "r", canonical, "--terminal", "niri-desktop", "--go"],
        stderr=subprocess.PIPE, text=True, timeout=60,
    )


def still_running(result, canonical):
    return result.returncode and f"'{canonical}' is still running." in result.stderr


def move_idle_agent(agent, canonical):
    if canonical == "all":
        raise ValueError("Cannot stop a single agent named 'all' through hcom kill.")
    current = find_agent(canonical)
    if (current is None or current["base_name"] != canonical
            or current["name"] != agent["name"]
            or current.get("created_at") != agent.get("created_at")
            or not current.get("session_id")
            or current["session_id"] != agent.get("session_id")
            or current.get("headless") is not True
            or current.get("status") != "listening"
            or current.get("unread_count") != 0):
        raise ValueError(f"{canonical} is running without a window and is not confirmed idle.")

    stopped = subprocess.run(
        ["hcom", "kill", canonical],
        stderr=subprocess.PIPE, text=True, timeout=10,
    )
    if stopped.returncode:
        raise ValueError(stopped.stderr.strip() or f"Could not stop {canonical}.")

    # hcom checks the tracked process identity before resuming the saved session.
    deadline = time.monotonic() + 5
    while True:
        result = resume(canonical)
        if not still_running(result, canonical) or time.monotonic() >= deadline:
            return result
        time.sleep(0.2)


def follow(peer, focus_script):
    helpers = runpy.run_path(focus_script)
    agent = find_agent(peer)
    if agent:
        canonical = agent["base_name"]
        if not re.fullmatch(r"[a-z0-9_][a-z0-9_-]*", canonical):
            raise ValueError(f"{peer} is on a remote device.")
        try:
            helpers["focus_agent"](agent, canonical)
            return
        except helpers["NoAgentWindow"]:
            pass
    else:
        canonical = subprocess.check_output(
            ["hcom", "list", "--stopped", peer, "name"], text=True, timeout=5
        ).strip()
        if not re.fullmatch(r"[a-z0-9_][a-z0-9_-]*", canonical):
            raise ValueError(f"No local hcom agent matches {peer}.")

    result = resume(canonical)
    if agent and agent.get("headless") is True and still_running(result, canonical):
        result = move_idle_agent(agent, canonical)
    if result.returncode:
        raise ValueError(result.stderr.strip() or f"Could not resume {canonical}.")


def parse_link(url):
    # Older links name a bus. The work bus is now the only one; the personal bus is retired.
    match = re.fullmatch(r"hcom-focus://(?:(personal|work)/)?([a-z0-9_][a-z0-9_-]*)", url)
    if match is None:
        raise ValueError("Expected hcom-focus:// followed by a local peer name.")
    bus, peer = match.groups()
    if bus == "personal":
        raise ValueError(f"The personal hcom bus is retired. Cannot open {peer}.")
    return peer


def main(focus_script, urls):
    try:
        if len(urls) != 1:
            raise ValueError("Expected one hcom focus link.")
        peer = parse_link(urls[0])
        os.environ.pop("PI_PROFILE_LAUNCHER", None)
        follow(peer, focus_script)
    except (OSError, ValueError, subprocess.SubprocessError) as error:
        print(f"hcom-focus-url: {error}", file=sys.stderr)
        subprocess.run(
            ["notify-send", "--", "Could not open hcom agent", str(error)],
            check=False,
        )
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1], sys.argv[2:]))
