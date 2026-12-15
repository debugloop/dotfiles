import argparse
import json
import os
import subprocess
import sys


OP = "/run/wrappers/bin/op"


class PickerError(Exception):
    pass


def notify(message):
    subprocess.run(
        ["notify-send", "1Password picker", message],
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
        check=False,
    )


def op(*args):
    environment = {
        key: value
        for key, value in os.environ.items()
        if key not in {"OP_ACCOUNT", "OP_SERVICE_ACCOUNT_TOKEN", "OP_CONNECT_HOST", "OP_CONNECT_TOKEN", "OP_SESSION"}
        and not key.startswith("OP_SESSION_")
    }
    environment["OP_BIOMETRIC_UNLOCK_ENABLED"] = "true"
    environment["OP_INCLUDE_ARCHIVE"] = "false"
    try:
        result = subprocess.run(
            [OP, *args],
            stdin=subprocess.DEVNULL,
            capture_output=True,
            env=environment,
            check=False,
        )
    except FileNotFoundError:
        raise PickerError("Apply the NixOS configuration before you use the picker.") from None
    if result.returncode:
        raise PickerError("1Password could not complete the request. Open the app and check CLI integration.")
    return result.stdout


def op_json(*args):
    try:
        return json.loads(op(*args, "--format=json"))
    except (ValueError, UnicodeError):
        raise PickerError("1Password returned an invalid response.") from None


def label(text):
    return " ".join("".join(char if char.isprintable() else " " for char in text).split())


def choose(labels, prompt, username=False):
    if not labels:
        return None
    command = [
        "fuzzel", "--dmenu0", "--index", "--only-match", "--no-icons",
        "--cache=/dev/null", "--namespace=onepassword", "--prompt", prompt,
    ]
    if username:
        command.extend([
            "--override=key-bindings.custom-1=Mod1+u",
            "--mesg", "Enter: copy password | Alt+U: copy username",
        ])
    result = subprocess.run(
        command,
        input="\0".join(labels).encode(),
        capture_output=True,
        check=False,
    )
    if result.returncode == 1 or (result.returncode >= 10 and not (username and result.returncode == 10)):
        return None
    if result.returncode not in (0, 10):
        raise PickerError("Fuzzel could not open the picker.")
    try:
        index = int(result.stdout)
    except ValueError:
        raise PickerError("Fuzzel returned an invalid selection.") from None
    if not 0 <= index < len(labels):
        raise PickerError("Fuzzel returned an invalid selection.")
    return index, "username" if result.returncode == 10 else "password"


def copy_value(value):
    if not value:
        raise PickerError("The selected field is empty.")
    with subprocess.Popen(
        ["wl-copy", "--foreground", "--sensitive", "--type", "text/plain;charset=utf-8"],
        stdin=subprocess.PIPE,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    ) as process:
        try:
            process.communicate(input=value, timeout=30)
        except subprocess.TimeoutExpired:
            pass
        else:
            if process.returncode:
                raise PickerError("The credential could not be copied.")
        finally:
            if process.poll() is None:
                process.terminate()
                process.communicate()


def pick(account=None):
    if account is None:
        accounts = op_json("account", "list")
        if not accounts:
            raise PickerError("No accounts are available. Sign in to the 1Password desktop app.")
        if len(accounts) == 1:
            account = accounts[0]["account_uuid"]
        else:
            selected = choose(
                [label(f"{item['url']} — {item['email']}") for item in accounts],
                "Account ❯ ",
            )
            if selected is None:
                return
            account = accounts[selected[0]]["account_uuid"]
    items = op_json("item", "list", "--account", account, "--categories", "Login,Password")
    if not items:
        notify("No Login or Password items are available in this account.")
        return
    selected = choose(
        [label(f"{item['title']} — {item['vault']['name']}") for item in items],
        "1Password ❯ ",
        username=True,
    )
    if selected is None:
        return
    index, field = selected
    item = items[index]
    value = op(
        "read", f"op://{item['vault']['id']}/{item['id']}/{field}",
        "--account", account, "--no-newline",
    )
    copy_value(value)


def main():
    parser = argparse.ArgumentParser(description="Copy a credential from 1Password with Fuzzel.")
    parser.add_argument("--account", help="1Password account ID or shorthand")
    args = parser.parse_args()
    try:
        pick(args.account)
    except (PickerError, OSError, KeyError, TypeError) as error:
        message = str(error) if isinstance(error, PickerError) else "The picker could not complete the request."
        print(message, file=sys.stderr)
        try:
            notify(message)
        except OSError:
            pass
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
