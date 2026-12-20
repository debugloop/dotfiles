import argparse
import json
import os
import re
import socket
import subprocess
import sys
from pathlib import Path


def request(message):
    with socket.socket(socket.AF_UNIX) as connection:
        connection.settimeout(3)
        connection.connect(os.environ["NIRI_SOCKET"])
        connection.sendall((json.dumps(message) + "\n").encode())
        reply = json.loads(connection.makefile("rb").readline())
    if "Err" in reply:
        raise ValueError(f"niri: {reply['Err']}")
    return reply["Ok"]


def session_id():
    path = Path(os.environ["NIRI_SOCKET"])
    return f"{path}:{path.stat().st_mtime_ns}"


def plain(value):
    return " ".join("".join(c for c in value if c.isprintable() or c.isspace()).split())


# Pi titles start with "π - ", and Claude titles start with a status glyph. The window class
# does not matter, so windows from open-window match too.
AGENT_TITLE = re.compile(r"^(?:π - |[✳✻✽✢✶✦✴∗◐◑⠂⠐]\s+)")
HCOM_TITLE = re.compile(r"^[▶◉■◎✗⊘○] (?:.+ \[[a-z0-9_-]+\]$|.+ - |[A-Za-z0-9_-]+$)")


def is_agent_window(window):
    title = window.get("title") or ""
    return bool(AGENT_TITLE.match(title) or HCOM_TITLE.match(title))


def agent_entries(workspaces, windows, icons):
    entries = []
    multiple_outputs = len({w.get("output") for w in workspaces if w.get("output")}) > 1
    for workspace in sorted(
        workspaces, key=lambda w: (w.get("output") or "", w["idx"])
    ):
        name = workspace.get("name") or ""
        location = (
            name
            if name and not re.fullmatch(r"task-[0-9a-f]{8}", name)
            else f"ws {workspace['idx']}"
        )
        if name in icons:
            location = f"{icons[name]} {location}"
        if multiple_outputs and workspace.get("output"):
            location += f" · {workspace['output']}"
        members = sorted(
            (w for w in windows if w.get("workspace_id") == workspace["id"]),
            key=lambda w: (
                (w.get("layout") or {}).get("pos_in_scrolling_layout") or [9999, 9999],
                w["id"],
            ),
        )
        for window in members:
            if not is_agent_window(window):
                continue
            flags = []
            if window.get("is_focused"):
                flags.append("here")
            suffix = f" [{', '.join(flags)}]" if flags else ""
            title = plain(window.get("title") or "Agent")
            entries.append(
                {
                    "id": window["id"],
                    "workspace_id": workspace["id"],
                    "urgent": bool(window.get("is_urgent")),
                    "label": f"{title} — {plain(location)}{suffix}",
                }
            )
    return sorted(entries, key=lambda entry: not entry["urgent"])


def focus_window(window_id, session):
    if session != session_id():
        raise ValueError("The niri session changed")
    windows = request("Windows")["Windows"]
    if not any(window["id"] == window_id for window in windows):
        raise ValueError("The selected window closed")
    request({"Action": {"FocusWindow": {"id": window_id}}})


def pick_agents(args):
    session = session_id()
    workspaces = request("Workspaces")["Workspaces"]
    windows = request("Windows")["Windows"]
    icons = json.loads(Path(args.icons).read_text()) if args.icons else {}
    entries = agent_entries(workspaces, windows, icons)
    if args.json:
        print(json.dumps(entries, ensure_ascii=False, indent=2))
        return
    choices = {
        f"{'● ' if entry['urgent'] else ''}{entry['label']}\t{entry['id']}": entry
        for entry in entries
    }
    result = subprocess.run(
        ["noctalia", "dmenu", "--prompt", "Agents ❯ "],
        input="\n".join(choices or ["No open agent windows"]) + "\n",
        capture_output=True,
        text=True,
        check=False,
    )
    if result.returncode == 1:
        return
    result.check_returncode()
    if not entries:
        return
    selected = choices.get(result.stdout.removesuffix("\n"))
    if selected is None:
        raise ValueError("Invalid agent selection")
    focus_window(selected["id"], session)


def main():
    parser = argparse.ArgumentParser(
        description="Focus an agent window across niri workspaces"
    )
    parser.add_argument(
        "--json", action="store_true", help="List agents without opening the picker"
    )
    parser.add_argument("--icons", default=os.environ.get("AGENT_PICKER_ICONS"))
    pick_agents(parser.parse_args())


if __name__ == "__main__":
    try:
        main()
    except (BrokenPipeError, KeyboardInterrupt):
        sys.exit(0)
    except (OSError, ValueError, KeyError, subprocess.CalledProcessError) as error:
        sys.exit(f"agent-picker: {error}")
