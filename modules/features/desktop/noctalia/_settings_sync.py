import argparse
from datetime import datetime
import os
from pathlib import Path
import sys
import tempfile
import tomllib


def regular_file(path):
    if path.is_symlink() or (path.exists() and not path.is_file()):
        raise ValueError(f"Not a regular file: {path}")


def private_file(directory, prefix, content):
    descriptor, name = tempfile.mkstemp(dir=directory, prefix=prefix)
    path = Path(name)
    try:
        with os.fdopen(descriptor, "wb") as output:
            output.write(content)
        return path
    except BaseException:
        path.unlink(missing_ok=True)
        raise


def copy_settings(mode, source, destination):
    regular_file(source)
    if not source.exists() and mode == "snapshot":
        return
    content = source.read_bytes()
    try:
        tomllib.loads(content.decode("utf-8"))
    except (UnicodeError, tomllib.TOMLDecodeError):
        raise ValueError(f"Invalid TOML settings: {source}") from None

    regular_file(destination)
    if mode == "restore":
        destination.parent.mkdir(parents=True, exist_ok=True)
    previous = destination.read_bytes() if destination.exists() else None
    if previous != content:
        temporary = private_file(destination.parent, ".noctalia-settings.", content)
        try:
            if mode == "restore" and previous is not None:
                stamp = datetime.now().strftime("%Y%m%d-%H%M%S")
                backup = private_file(destination.parent, f"settings.toml.bak-{stamp}.", previous)
                print(f"Previous Noctalia settings saved to {backup}")
            regular_file(destination)
            temporary.replace(destination)
        finally:
            temporary.unlink(missing_ok=True)
    if mode == "restore":
        (destination.parent / ".setup-complete").touch(mode=0o600, exist_ok=True)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("mode", choices=["snapshot", "restore"])
    parser.add_argument("source", type=Path)
    parser.add_argument("destination", type=Path)
    arguments = parser.parse_args()
    try:
        copy_settings(arguments.mode, arguments.source, arguments.destination)
    except (OSError, ValueError) as error:
        print(f"Cannot copy Noctalia settings: {error}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
