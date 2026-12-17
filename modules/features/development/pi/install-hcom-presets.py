"""Install the managed terminal presets and bootstrap notes without replacing the user's other hcom settings."""

import fcntl
import os
from pathlib import Path
import sys
import tempfile

import tomlkit


config_path = Path(sys.argv[1])
managed = tomlkit.parse(Path(sys.argv[2]).read_text())
presets = managed["terminal"]["presets"]
config_path.parent.mkdir(parents=True, exist_ok=True)
# hcom uses this sibling lock for its own configuration changes.
with Path(f"{config_path}.lock").open("a") as lock:
    fcntl.flock(lock, fcntl.LOCK_EX)
    try:
        source = config_path.read_text()
    except FileNotFoundError:
        source = ""
    try:
        document = tomlkit.parse(source)
    except tomlkit.exceptions.ParseError:
        raise SystemExit("Cannot install hcom presets: config.toml contains invalid TOML.") from None
    document.setdefault("launch", tomlkit.table())["notes"] = managed["launch"]["notes"]
    terminal = document.setdefault("terminal", tomlkit.table())
    installed = terminal.setdefault("presets", tomlkit.table())
    for name, preset in presets.items():
        entry = installed.setdefault(name, tomlkit.table())
        for key, value in preset.items():
            entry[key] = value
    updated = tomlkit.dumps(document)
    if updated != source:
        descriptor, temporary = tempfile.mkstemp(prefix=".hcom-presets-", dir=config_path.parent)
        try:
            with os.fdopen(descriptor, "w") as output:
                output.write(updated)
            os.replace(temporary, config_path)
        finally:
            Path(temporary).unlink(missing_ok=True)
