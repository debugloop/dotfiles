import fcntl
import os
import struct
import termios
import pty
import select
import signal
import socket
import subprocess
import sys
import tempfile
import time
import unittest
from pathlib import Path

HELPER = Path(__file__).with_name("altterm.py")


def read_until(fd, needle, timeout=5):
    seen = b""
    deadline = time.monotonic() + timeout
    while needle not in seen:
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            raise AssertionError(f"{needle!r} not in {seen!r}")
        ready, _, _ = select.select([fd], [], [], remaining)
        if ready:
            try:
                seen += os.read(fd, 4096)
            except OSError:
                raise AssertionError(f"{needle!r} not in {seen!r}")
    return seen


ECHO = "import sys\nfor line in sys.stdin: print('echo:' + line.strip(), flush=True)\n"
FULL_SCREEN = (
    "import os, signal, sys, time\n"
    "out = sys.stdout\n"
    "out.write('\\x1b[?1049h\\x1b[?1002h\\x1b[>1ufirst-frame'); out.flush()\n"
    "def redraw(*_):\n"
    "    out.write('redraw:%d' % os.get_terminal_size().columns); out.flush()\n"
    "signal.signal(signal.SIGWINCH, redraw)\n"
    "while True: time.sleep(1)\n"
)


class EnvironmentTests(unittest.TestCase):
    def test_programs_and_their_children_receive_the_alt_terminal_marker(self):
        with tempfile.TemporaryDirectory() as directory:
            output = Path(directory, "environment")
            script = (
                "import os, subprocess, sys\n"
                "assert os.environ['PI_ALT_TERMINAL'] == '1'\n"
                "subprocess.run([sys.executable, '-c', "
                "\"import os, pathlib, sys; pathlib.Path(sys.argv[1]).write_text(os.environ['PI_ALT_TERMINAL'])\", "
                "sys.argv[1]], check=True)\n"
            )
            env = dict(os.environ)
            env.pop("PI_ALT_TERMINAL", None)
            subprocess.run([sys.executable, HELPER, "serve", str(Path(directory, "s")), "24", "80", "--",
                            sys.executable, "-c", script, str(output)], env=env, check=True, timeout=5)
            self.assertEqual(output.read_text(), "1")


class AltTermTests(unittest.TestCase):
    script = ECHO

    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.socket = os.path.join(self.directory.name, "s")
        script = self.script
        self.outer_master, self.outer_slave = pty.openpty()
        fcntl.ioctl(self.outer_slave, termios.TIOCSWINSZ, struct.pack("HHHH", 24, 80, 1600, 960))
        self.server = subprocess.Popen([sys.executable, HELPER, "serve", self.socket, "24", "80", "--",
                                        sys.executable, "-c", script], stdout=self.outer_slave)
        deadline = time.monotonic() + 5
        while not os.path.exists(self.socket):
            self.assertLess(time.monotonic(), deadline)
            time.sleep(0.02)

    def tearDown(self):
        self.server.kill()
        self.server.wait()
        os.close(self.outer_master)
        os.close(self.outer_slave)
        self.directory.cleanup()

    def attach(self, replayed=b"\x1b[2J", size=(24, 80, 1600, 960)):
        pid, fd = pty.fork()
        if pid == 0:
            fcntl.ioctl(0, termios.TIOCSWINSZ, struct.pack("HHHH", *size))
            os.execv(sys.executable, [sys.executable, str(HELPER), "attach", self.socket])
        read_until(fd, replayed)
        return pid, fd

    def test_ctrl_z_detaches_and_the_program_survives_for_the_next_attach(self):
        pid, fd = self.attach()
        os.write(fd, b"one\r")
        read_until(fd, b"echo:one")
        os.write(fd, b"\x1a")
        self.assertEqual(os.waitstatus_to_exitcode(os.waitpid(pid, 0)[1]), 0)
        self.assertIsNone(self.server.poll())

        pid, fd = self.attach(replayed=b"echo:one")
        os.write(fd, b"two\r")
        read_until(fd, b"echo:two")
        os.write(fd, b"\x1b[122;5u")
        self.assertEqual(os.waitstatus_to_exitcode(os.waitpid(pid, 0)[1]), 0)

        pid, fd = self.attach(replayed=b"echo:two")
        os.write(fd, b"\x1b[122:90;5:1u")
        self.assertEqual(os.waitstatus_to_exitcode(os.waitpid(pid, 0)[1]), 0)

    def test_disconnect_with_unread_output_does_not_end_the_program(self):
        with socket.socket(socket.AF_UNIX) as client:
            client.connect(self.socket)
            self.assertTrue(select.select([client], [], [], 5)[0])

        pid, fd = self.attach()
        os.write(fd, b"survived\r")
        read_until(fd, b"echo:survived")
        os.write(fd, b"\x1a")
        self.assertEqual(os.waitstatus_to_exitcode(os.waitpid(pid, 0)[1]), 0)
        os.close(fd)

    def test_the_client_ends_with_1_when_the_program_exits(self):
        pid, fd = self.attach()
        os.write(fd, b"three\r")
        read_until(fd, b"echo:three")
        os.write(fd, b"\x04")
        self.assertEqual(os.waitstatus_to_exitcode(os.waitpid(pid, 0)[1]), 1)
        self.server.wait(timeout=5)
        self.assertFalse(os.path.exists(self.socket))


class GeometryTests(AltTermTests):
    script = (
        "import fcntl, os, signal, struct, termios\n"
        "def report(prefix='size:'):\n"
        "    size = struct.unpack('HHHH', fcntl.ioctl(0, termios.TIOCGWINSZ, bytes(8)))\n"
        "    os.write(1, (prefix + str(size) + '\\n').encode())\n"
        "signal.signal(signal.SIGWINCH, lambda *_: report())\n"
        "report('initial-size:')\n"
        "while True: signal.pause()\n"
    )

    def test_pixel_dimensions_are_available_before_the_program_starts(self):
        pid, fd = self.attach(replayed=b"initial-size:(24, 80, 1600, 960)")
        os.write(fd, b"\x1a")
        self.assertEqual(os.waitstatus_to_exitcode(os.waitpid(pid, 0)[1]), 0)
        os.close(fd)

    def test_grid_and_pixel_only_resizes_reach_the_program(self):
        pid, fd = self.attach(replayed=b"initial-size:")
        for size in [(30, 100, 2000, 1200), (30, 100, 2400, 1500)]:
            fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack("HHHH", *size))
            os.kill(pid, signal.SIGWINCH)
            read_until(fd, ("size:" + str(size)).encode())
        os.write(fd, b"\x1a")
        self.assertEqual(os.waitstatus_to_exitcode(os.waitpid(pid, 0)[1]), 0)
        os.close(fd)

    def test_reattach_updates_pixel_dimensions(self):
        pid, fd = self.attach(replayed=b"initial-size:")
        os.write(fd, b"\x1a")
        os.waitpid(pid, 0)
        os.close(fd)

        size = (24, 80, 1920, 1152)
        pid, fd = self.attach(replayed=("size:" + str(size)).encode(), size=size)
        os.write(fd, b"\x1a")
        self.assertEqual(os.waitstatus_to_exitcode(os.waitpid(pid, 0)[1]), 0)
        os.close(fd)

    test_ctrl_z_detaches_and_the_program_survives_for_the_next_attach = None
    test_the_client_ends_with_1_when_the_program_exits = None
    test_disconnect_with_unread_output_does_not_end_the_program = None


class FullScreenTests(AltTermTests):
    script = FULL_SCREEN

    def test_a_reattach_restores_modes_and_redraws_instead_of_replaying(self):
        for _ in range(2):
            pid, fd = self.attach(replayed=b"\x1b[?1049h")
            seen = read_until(fd, b"redraw:80")
            self.assertNotIn(b"first-frame", seen)
            self.assertIn(b"redraw:79", seen)
            os.write(fd, b"\x1a")
            os.waitpid(pid, 0)

        # restore() sends the alternate screen, then the modes, then the keyboard flags.
        pid, fd = self.attach(replayed=b"\x1b[?1049h\x1b[H\x1b[2J\x1b[?1002h\x1b[>1u")
        read_until(fd, b"redraw:80")
        os.write(fd, b"\x1a")
        rest = read_until(fd, b"\x1b[<99u")
        self.assertIn(b"\x1b[?1049l", rest)
        os.waitpid(pid, 0)

    test_ctrl_z_detaches_and_the_program_survives_for_the_next_attach = None
    test_the_client_ends_with_1_when_the_program_exits = None
    test_disconnect_with_unread_output_does_not_end_the_program = None


if __name__ == "__main__":
    unittest.main()
