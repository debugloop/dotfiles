import fcntl
import hashlib
import json
import os
import socket
import sys
from pathlib import Path


def send(connection, message):
    connection.sendall((json.dumps(message) + "\n").encode())


def read_reply(reader):
    line = reader.readline()
    if not line:
        raise ValueError("The niri connection closed")
    reply = json.loads(line)
    if "Err" in reply:
        raise ValueError(f"niri: {reply['Err']}")
    return reply["Ok"]


def wait_for_leave(events, window_id):
    for line in events:
        event = json.loads(line)
        if "WindowClosed" in event and event["WindowClosed"]["id"] == window_id:
            return False
        if "WindowFocusChanged" in event:
            if event["WindowFocusChanged"]["id"] != window_id:
                return True
        if "WindowOpenedOrChanged" in event:
            window = event["WindowOpenedOrChanged"]["window"]
            if window["id"] != window_id and window["is_focused"]:
                return True
            if window["id"] == window_id and not window["is_focused"]:
                return True
        if "WindowsChanged" in event:
            window = next(
                (w for w in event["WindowsChanged"]["windows"] if w["id"] == window_id),
                None,
            )
            if window is None:
                return False
            if not window["is_focused"]:
                return True
    return False


def mark_after_leave():
    path = os.environ["NIRI_SOCKET"]
    with socket.socket(socket.AF_UNIX) as events, socket.socket(socket.AF_UNIX) as commands:
        events.settimeout(3)
        commands.settimeout(3)
        events.connect(path)
        commands.connect(path)
        send(events, "EventStream")
        with events.makefile("rb") as reader:
            read_reply(reader)
            for line in reader:
                event = json.loads(line)
                if "WindowsChanged" in event:
                    window = next(
                        (w for w in event["WindowsChanged"]["windows"] if w["is_focused"]),
                        None,
                    )
                    break
            else:
                return
            if window is None:
                return

            directory = Path(os.environ["XDG_RUNTIME_DIR"]) / "niri-mark-urgent"
            directory.mkdir(mode=0o700, exist_ok=True)
            session = hashlib.sha256(path.encode()).hexdigest()[:16]
            lock_path = directory / f"{session}-{window['id']}.lock"
            fd = os.open(lock_path, os.O_CREAT | os.O_RDWR, 0o600)
            with os.fdopen(fd, "w") as lock:
                try:
                    fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
                except BlockingIOError:
                    return
                events.settimeout(None)
                if wait_for_leave(reader, window["id"]):
                    send(commands, {"Action": {"SetWindowUrgent": {"id": window["id"]}}})
                    with commands.makefile("rb") as response:
                        read_reply(response)


if __name__ == "__main__":
    try:
        mark_after_leave()
    except (OSError, ValueError, KeyError) as error:
        sys.exit(f"niri-mark-urgent: {error}")
