import fcntl
import json
import os
import pty
import select
import shutil
import signal
import struct
import tempfile
import termios
import time
import unittest
from pathlib import Path

CONFIG = Path(__file__).resolve().parents[1]


def read_until(fd, needle):
    seen = b""
    deadline = time.monotonic() + 8
    while needle not in seen:
        remaining = deadline - time.monotonic()
        if remaining <= 0 or not select.select([fd], [], [], remaining)[0]:
            raise AssertionError(f"{needle!r} not in {seen[-2000:]!r}")
        seen += os.read(fd, 4096)


@unittest.skipUnless(shutil.which("pi") and shutil.which("nvim"), "Requires Pi and Neovim")
class PromptEditorTests(unittest.TestCase):
    def test_ctrl_g_saves_and_reopens_a_draft_without_extensions(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            editor = json.loads((CONFIG / "settings.json").read_text())["externalEditor"]
            (root / "settings.json").write_text(json.dumps({"externalEditor": editor, "showHardwareCursor": True}))
            shutil.copyfile(CONFIG / "keybindings.json", root / "keybindings.json")
            env = dict(PATH=os.environ["PATH"], HOME=directory, PI_CODING_AGENT_DIR=directory,
                       PI_SUBAGENT_CHILD="1", PI_SHARED_CONFIG_ROOT=str(CONFIG), TMPDIR=directory,
                       TERM="xterm-256color", LANG="C.UTF-8")
            pid, fd = pty.fork()
            if pid == 0:
                os.chdir(directory)
                fcntl.ioctl(0, termios.TIOCSWINSZ, struct.pack("HHHH", 30, 120, 0, 0))
                os.execvpe("pi", ["pi", "--offline", "--no-session", "--no-extensions",
                                  "--no-mcp", "--no-skills", "--no-context-files", "--no-themes"], env)
            try:
                read_until(fd, b"No models available")
                os.write(fd, b"/reload\r")
                read_until(fd, b"Reloaded keybindings")

                os.write(fd, b"initial-draft\x07")
                read_until(fd, b"prompt.md")
                os.write(fd, b"A-edited\x1a\x07")
                read_until(fd, b"\x1b[2Kinitial-draft-edited")

                os.write(fd, b"\x07")
                read_until(fd, b"prompt.md")
                os.write(fd, b"ccdiscard-this\x1b:w\r:cq\r")
                read_until(fd, b"prompt unchanged")

                os.write(fd, b"\x07")
                read_until(fd, b"prompt.md")
                os.write(fd, b"A-again\x07")
                read_until(fd, b"\x1b[2Kinitial-draft-edited-again")
            finally:
                try:
                    os.killpg(pid, signal.SIGHUP)
                except ProcessLookupError:
                    pass
                os.close(fd)
                os.waitpid(pid, 0)


if __name__ == "__main__":
    unittest.main()
