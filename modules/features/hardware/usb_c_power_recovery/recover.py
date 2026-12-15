import argparse
import fcntl
import hashlib
import json
import os
import re
import sys
import time
from pathlib import Path

CONTROLLER = "USBC000:00"
COMMAND_FILE = Path("/sys/kernel/debug/usb/ucsi") / CONTROLLER / "command"
CONNECTORS = {"port0": 1, "port1": 2}


def read(path):
    try:
        return path.read_text().strip()
    except (OSError, UnicodeError):
        return None


def monitor_port(policy, sysfs):
    matches = []
    for device in (sysfs / "bus/usb/devices").glob("*"):
        if (read(device / "idVendor"), read(device / "idProduct")) != ("043e", "9a39"):
            continue
        serial = read(device / "serial")
        if (
            serial is None
            or hashlib.sha256(serial.encode()).hexdigest()
            != policy["monitorSerialSha256"]
        ):
            continue
        hub = device.resolve().parent
        port = re.fullmatch(r"\d+-(\d+)", hub.name)
        if not port or hub.parent.parent.name != policy["usbHostController"]:
            continue
        if (read(hub / "idVendor"), read(hub / "idProduct")) != ("0bda", "5411"):
            continue
        matches.extend(
            name
            for name, number in policy["usbPortMap"].items()
            if number == int(port[1])
        )
    return matches[0] if len(matches) == 1 and matches[0] in CONNECTORS else None


def write_command(path, word):
    path.write_text(f"0x{word:08x}\n")


def recover(policy, *, sysfs=Path("/sys"), command_file=COMMAND_FILE, sleep=time.sleep):
    power = sysfs / "class/power_supply"
    if read(power / "AC/online") == "1":
        print("External power is online. No request needed.")
        return 0
    name = monitor_port(policy, sysfs)
    if name is None:
        print("Target monitor is not on a configured USB-C path. No request sent.")
        return 0
    port = sysfs / "class/typec" / name
    controller = sysfs / "devices/platform" / CONTROLLER
    if (port / "device").resolve() != controller.resolve() or not port.with_name(
        name + "-partner"
    ).is_dir():
        print("The matching USB-C partner is unavailable. No request sent.")
        return 0
    role = read(port / "power_role")
    if (
        "[source]" not in (role or "")
        or read(port / "power_operation_mode") != "usb_power_delivery"
    ):
        print(f"{name} is not a PD source. No request sent.")
        return 0
    if read(power / "AC/online") != "0" or monitor_port(policy, sysfs) != name:
        print("Power or monitor attachment changed. No request sent.")
        return 0
    if not command_file.is_file():
        print("UCSI command interface is unavailable.", file=sys.stderr)
        return 1
    connector = CONNECTORS[name]
    word = 0x0B | (connector << 16) | (1 << 24)
    print(f"Request sink-only power role on {name}.", flush=True)
    try:
        write_command(command_file, word)
    except OSError as error:
        print(
            f"Controller warning: errno {error.errno}: {error.strerror}.",
            file=sys.stderr,
        )
    sleep(10)
    supply = power / f"ucsi-source-psy-USBC000:{connector:03d}"
    if (
        read(power / "AC/online") == "1"
        and read(supply / "online") == "1"
        and "[sink]" in (read(port / "power_role") or "")
    ):
        print(f"Power recovered: AC online and {name} is a sink.")
        return 0
    print("Power recovery was not confirmed. No retry made.", file=sys.stderr)
    return 1


def main():
    parser = argparse.ArgumentParser(
        prog="usb-c-power-recover",
        description="Check the configured LG monitor and request sink-only power when needed.",
    )
    parser.parse_args()
    if os.geteuid() != 0:
        print("Run: sudo usb-c-power-recover", file=sys.stderr)
        return 2
    os.umask(0o077)
    try:
        policy = json.loads(Path("/etc/usb-c-power-recover.json").read_text())
        runtime = Path("/run/usb-c-power-recover")
        runtime.mkdir(mode=0o700, exist_ok=True)
        with (runtime / "lock").open("a") as lock:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
            return recover(policy)
    except BlockingIOError:
        print("Another recovery check is active.")
        return 0
    except (OSError, ValueError, KeyError) as error:
        print(f"Recovery check failed: {error}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
