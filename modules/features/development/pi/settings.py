"""Refresh writable Pi settings only when the checkout defaults change."""
import fcntl
import json
import os
import sys
import tempfile
from pathlib import Path


def merge(base, overlay):
    for key, value in overlay.items():
        if isinstance(value, dict) and isinstance(base.get(key), dict):
            merge(base[key], value)
        else:
            base[key] = value


def write(path, data):
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as tmp:
        tmp.write(data)
    os.replace(tmp.name, path)


def refresh(agent, shared, root):
    agent.mkdir(parents=True, exist_ok=True)
    target = agent / "settings.json"
    snapshot = agent / ".settings-defaults.json"
    with (agent / ".settings.lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        settings = json.loads((shared / "settings.json").read_text())
        if root != shared:
            overlay = json.loads((root / "settings.json").read_text())
            merge(settings, overlay)
        data = (json.dumps(settings, indent=2, sort_keys=True) + "\n").encode()
        if target.is_file() and not target.is_symlink() and snapshot.exists() and snapshot.read_bytes() == data:
            return
        write(target, data)
        write(snapshot, data)


if __name__ == "__main__":
    refresh(*map(Path, sys.argv[1:]))
