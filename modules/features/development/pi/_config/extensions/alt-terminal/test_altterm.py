import fcntl
import json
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
sys.path.insert(0, str(HELPER.parent))
from altterm import Footer, TextScreen  # noqa: E402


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


class FooterTests(unittest.TestCase):
    def footer(self, rows=24):
        footer = Footer(rows)
        footer.lines = [b"-- working --", b"badge", b"~/dir"]
        return footer

    def test_draws_the_lines_on_the_bottom_rows_and_keeps_the_cursor(self):
        drawn = self.footer().draw()
        self.assertIn(b"\x1b[22;1H\x1b[0m\x1b[2K-- working --", drawn)
        self.assertIn(b"\x1b[23;1H\x1b[0m\x1b[2Kbadge", drawn)
        self.assertIn(b"\x1b[24;1H\x1b[0m\x1b[2K~/dir", drawn)
        self.assertLess(drawn.index(b"\x1b7"), drawn.index(b"-- working --"))
        self.assertGreater(drawn.index(b"\x1b8"), drawn.index(b"~/dir"))

    def test_output_repairs(self):
        cases = [
            ("plain text passes", b"hello\r\n", b"hello\r\n", False),
            ("region reset keeps the footer out", b"\x1b[r", b"\x1b[1;21r", False),
            ("region past the program is cut", b"\x1b[5;30r", b"\x1b[5;21r", False),
            ("region inside the program passes", b"\x1b[2;10r", b"\x1b[2;10r", False),
            ("erase display redraws", b"\x1b[2J", b"\x1b[2J", True),
            ("erase below redraws", b"\x1b[J", b"\x1b[J", True),
            ("erase above does not", b"\x1b[1J", b"\x1b[1J", False),
            ("other private modes pass", b"\x1b[?25l", b"\x1b[?25l", False),
        ]
        for name, given, kept, redraw in cases:
            with self.subTest(name):
                footer = self.footer()
                result = footer.filter(given)
                self.assertTrue(result.startswith(kept), result)
                self.assertEqual(b"badge" in result, redraw)

    def test_alternate_screen_and_full_reset_set_the_region_again(self):
        for sequence in [b"\x1b[?1049h", b"\x1b[?1049l", b"\x1bc"]:
            with self.subTest(sequence):
                result = self.footer().filter(sequence + b"x")
                self.assertTrue(result.startswith(sequence + b"x\x1b7\x1b[1;21r\x1b8"), result)
                self.assertIn(b"badge", result)

    def test_a_sequence_cut_between_chunks_is_repaired_whole(self):
        footer = self.footer()
        self.assertEqual(footer.filter(b"a\x1b["), b"a")
        self.assertEqual(footer.filter(b"r"), b"\x1b[1;21r")
        self.assertEqual(footer.filter(b"b\x1b"), b"b")
        self.assertEqual(footer.flush(), b"\x1b")

    def test_a_small_terminal_gets_no_footer(self):
        footer = self.footer(rows=4)
        self.assertEqual(footer.program_rows, 4)
        self.assertEqual(footer.draw(), b"")
        self.assertEqual(footer.filter(b"\x1b[r\x1b[2J"), b"\x1b[r\x1b[2J")


class TextScreenTests(unittest.TestCase):
    def lines(self, data, rows=4, cols=10):
        screen = TextScreen(rows, cols)
        screen.feed(data)
        return screen.snapshot()["lines"]

    def test_sequences(self):
        cases = [
            ("text and newlines", b"one\r\ntwo", ["one", "two"]),
            ("colors are dropped", b"\x1b[1;31mred\x1b[0m", ["red"]),
            ("cursor position", b"\x1b[2;3Hx", ["", "  x"]),
            ("carriage return overwrites", b"abc\rX", ["Xbc"]),
            ("erase to end of line", b"abcdef\x1b[3G\x1b[K", ["ab"]),
            ("erase line start", b"abcdef\x1b[3G\x1b[1K", ["   def"]),
            ("delete characters", b"abcdef\x1b[2G\x1b[2P", ["adef"]),
            ("insert characters", b"abc\x1b[2G\x1b[2@", ["a  bc"]),
            ("backspace", b"ab\bX", ["aX"]),
            ("long lines wrap", b"0123456789ab", ["0123456789", "ab"]),
            ("a color change keeps the pending wrap", b"012345678\x1b[31m9\x1b[0mab", ["0123456789", "ab"]),
            ("wide characters take two cells", b"\xe4\xbd\xa0\xe5\xa5\xbdx", ["\u4f60\u597dx"]),
            ("osc titles are dropped", b"\x1b]0;title\x07ok", ["ok"]),
            ("utf-8 split over chunks is kept", b"\xc3", []),
            ("scrolling keeps scrollback", b"1\r\n2\r\n3\r\n4\r\n5", ["1", "2", "3", "4", "5"]),
            ("clear keeps old lines in scrollback", b"old\x1b[H\x1b[2Jnew", ["old", "new"]),
            ("clear with scrollback erase drops them", b"old\r\n\x1b[3J\x1b[H\x1b[2Jnew", ["new"]),
            ("scroll region scrolls only its rows",
             b"top\x1b[2;3r\x1b[2;1Ha\r\nb\r\nc\x1b[4;1Hbottom", ["top", "b", "c", "bottom"]),
            ("reverse index at the top scrolls down", b"a\x1b[H\x1bM", ["", "a"]),
            ("save and restore cursor", b"\x1b7\x1b[3;1Hx\x1b8y", ["y", "", "x"]),
        ]
        for name, data, expected in cases:
            with self.subTest(name):
                self.assertEqual(self.lines(data), expected)

    def test_full_screen_program_shows_its_own_screen_and_the_shell_comes_back(self):
        screen = TextScreen(4, 10)
        screen.feed(b"$ less\r\n\x1b[?1049h\x1b[H\x1b[2Jpage 1")
        self.assertEqual(screen.snapshot()["lines"], ["page 1"])
        self.assertTrue(screen.snapshot()["alternate"])
        screen.feed(b"\x1b[?1049l$ ")
        snapshot = screen.snapshot()
        self.assertEqual(snapshot["lines"], ["$ less", "$"])
        self.assertFalse(snapshot["alternate"])

    def test_resize_keeps_the_cursor_line_and_moves_the_rest_to_scrollback(self):
        screen = TextScreen(4, 10)
        screen.feed(b"1\r\n2\r\n3\r\n4")
        screen.resize(2, 5)
        screen.feed(b"!")
        self.assertEqual(screen.snapshot()["lines"], ["1", "2", "3", "4!"])
        screen.resize(5, 5)
        self.assertEqual(screen.snapshot()["cursor"], [2, 3])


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

    def attach(self, replayed=b"\x1b[2J", size=(24, 80, 1600, 960), footer_fd=None):
        pid, fd = pty.fork()
        if pid == 0:
            fcntl.ioctl(0, termios.TIOCSWINSZ, struct.pack("HHHH", *size))
            extra = [] if footer_fd is None else [str(footer_fd)]
            os.execv(sys.executable, [sys.executable, str(HELPER), "attach", self.socket, *extra])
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


class PeekTests(AltTermTests):
    def peek(self):
        with socket.socket(socket.AF_UNIX) as conn:
            conn.connect(self.socket + ".peek")
            data = b""
            while chunk := conn.recv(65536):
                data += chunk
        return json.loads(data)

    def test_peek_reads_the_screen_while_the_program_runs_and_after_it_ends(self):
        pid, fd = self.attach()
        os.write(fd, b"seen\r")
        read_until(fd, b"echo:seen")
        self.assertIn("echo:seen", self.peek()["lines"])
        os.write(fd, b"\x1a")
        os.waitpid(pid, 0)

        self.assertIn("echo:seen", self.peek()["lines"], "a detached program still answers")
        os.close(fd)

        pid, fd = self.attach(replayed=b"echo:seen")
        os.write(fd, b"\x04")
        os.waitpid(pid, 0)
        os.close(fd)
        self.server.wait(timeout=5)
        final = json.loads(Path(self.socket + ".final").read_text())
        self.assertIn("echo:seen", final["lines"])
        self.assertEqual(final["exit"], 0)
        self.assertFalse(os.path.exists(self.socket + ".peek"))

    test_ctrl_z_detaches_and_the_program_survives_for_the_next_attach = None
    test_the_client_ends_with_1_when_the_program_exits = None
    test_disconnect_with_unread_output_does_not_end_the_program = None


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

    def test_a_footer_takes_the_bottom_rows_from_the_program(self):
        read_end, write_end = os.pipe()
        os.set_inheritable(read_end, True)
        pid, fd = self.attach(replayed=b"size:(21, 80, 1600, 840)", footer_fd=read_end)
        os.close(read_end)
        os.write(write_end, b"-- working --\nbadge\n~/dir\0")
        read_until(fd, b"\x1b[24;1H\x1b[0m\x1b[2K~/dir")
        fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack("HHHH", 30, 100, 2000, 1200))
        os.kill(pid, signal.SIGWINCH)
        read_until(fd, b"\x1b[1;27r")
        read_until(fd, b"size:(27, 100, 2000, 1080)")
        os.write(fd, b"\x1a")
        self.assertIn(b"\x1b[r", read_until(fd, b"\x1b[<99u"))
        self.assertEqual(os.waitstatus_to_exitcode(os.waitpid(pid, 0)[1]), 0)
        os.close(write_end)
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
