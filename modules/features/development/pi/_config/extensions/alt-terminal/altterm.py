"""Keep an interactive program in a background pseudo-terminal and attach the real terminal to it.

serve SOCKET ROWS COLS -- COMMAND...  runs COMMAND until it exits and accepts one client at a time.
attach SOCKET                         connects this terminal until Ctrl-Z (exit 0) or the program ends (exit 1).
"""

import fcntl
import os
import pty
import re
import selectors
import signal
import socket
import struct
import sys
import termios
import time
import tty

REPLAY_LIMIT = 256 * 1024
PRIVATE_MODE = re.compile(rb"\x1b\[\?([0-9;]+)([hl])")
KITTY_KEYS = re.compile(rb"\x1b\[([<>])([0-9]*)u")
CURSOR_SHAPE = re.compile(rb"\x1b\[[0-9]* q")
ALT_SCREEN_MODES = {b"47", b"1047", b"1049"}
# Leaves every mode a full-screen program may have set, so Pi gets a plain terminal back.
RESET = (b"\x1b[?1049l\x1b[?1000l\x1b[?1002l\x1b[?1003l\x1b[?1006l\x1b[?1004l"
         b"\x1b[?2004l\x1b[?1l\x1b[<99u\x1b[?25h\x1b[0m\x1b[0 q")
# Ctrl-Z as legacy byte, kitty keyboard protocol, and xterm modifyOtherKeys.
DETACH = re.compile(rb"\x1a|\x1b\[122(?::\d*)*;5(?::1)?(?:;[\d:]*)?u|\x1b\[27;5;122~")
FRAME = struct.Struct("!BI")
DATA, RESIZE = 0, 1


def get_size(fd):
    return struct.unpack("HHHH", fcntl.ioctl(fd, termios.TIOCGWINSZ, bytes(8)))


def set_size(fd, rows, cols, xpixel, ypixel):
    fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack("HHHH", rows, cols, xpixel, ypixel))


class Screen:
    """Tracks what a reattach needs: terminal modes, and the scrollback of the normal screen.

    The bytes of a full-screen program are deltas against a screen the next client does not
    have, so they are never replayed. That program is redrawn through a resize instead.
    """

    def __init__(self):
        self.modes = {}
        self.kitty_flags = []
        self.cursor = b""
        self.normal = b""
        self.carry = b""

    @property
    def alternate(self):
        return any(self.modes.get(mode) == b"h" for mode in ALT_SCREEN_MODES)

    def feed(self, chunk):
        scan = self.carry + chunk
        for match in PRIVATE_MODE.finditer(scan):
            if match.end() <= len(self.carry):
                continue
            for mode in match.group(1).split(b";"):
                self.modes[mode] = match.group(2)
        for match in KITTY_KEYS.finditer(scan):
            if match.end() <= len(self.carry):
                continue
            if match.group(1) == b">":
                self.kitty_flags.append(match.group(2))
            else:
                count = int(match.group(2) or 1)
                del self.kitty_flags[len(self.kitty_flags) - min(count, len(self.kitty_flags)):]
        for match in CURSOR_SHAPE.finditer(scan):
            if match.end() > len(self.carry):
                self.cursor = match.group(0)
        self.carry = scan[-32:]
        if not self.alternate:
            self.normal += chunk
            if len(self.normal) > REPLAY_LIMIT:
                cut = self.normal.find(b"\n", len(self.normal) - REPLAY_LIMIT)
                self.normal = self.normal[cut + 1:] if cut >= 0 else b""

    def restore(self):
        modes = b"".join(b"\x1b[?" + mode + state for mode, state in self.modes.items()
                         if mode not in ALT_SCREEN_MODES)
        keys = b"".join(b"\x1b[>" + flags + b"u" for flags in self.kitty_flags) + self.cursor
        if self.alternate:
            return b"\x1b[?1049h\x1b[H\x1b[2J" + modes + keys
        return b"\x1b[H\x1b[2J" + self.normal + modes + keys


def serve(path, rows, cols, command):
    try:
        _, _, xpixel, ypixel = get_size(sys.stdout.fileno())
    except OSError:
        xpixel = ypixel = 0
    pid, master = pty.fork()
    if pid == 0:
        set_size(0, rows, cols, xpixel, ypixel)
        os.environ["PI_ALT_TERMINAL"] = "1"
        os.execvp(command[0], command)
    set_size(master, rows, cols, xpixel, ypixel)
    listener = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
    listener.bind(path)
    listener.listen(1)
    selector = selectors.DefaultSelector()
    selector.register(master, selectors.EVENT_READ, "pty")
    selector.register(listener, selectors.EVENT_READ, "listen")
    client = None
    pending = b""
    screen = Screen()
    redraw = False
    try:
        while True:
            for key, _ in selector.select():
                if key.data == "pty":
                    try:
                        chunk = os.read(master, 65536)
                    except OSError:
                        chunk = b""
                    if not chunk:
                        return
                    screen.feed(chunk)
                    if client is not None:
                        try:
                            client.sendall(chunk)
                        except OSError:
                            selector.unregister(client)
                            client.close()
                            client = None
                elif key.data == "listen":
                    if client is not None:
                        selector.unregister(client)
                        client.close()
                    client, _ = listener.accept()
                    pending = b""
                    selector.register(client, selectors.EVENT_READ, "client")
                    try:
                        client.sendall(screen.restore())
                    except OSError:
                        selector.unregister(client)
                        client.close()
                        client = None
                    redraw = True
                elif key.fileobj is client:
                    try:
                        data = client.recv(65536)
                    except ConnectionResetError:
                        data = b""
                    if not data:
                        selector.unregister(client)
                        client.close()
                        client = None
                        continue
                    pending += data
                    while len(pending) >= FRAME.size:
                        kind, length = FRAME.unpack_from(pending)
                        if len(pending) < FRAME.size + length:
                            break
                        payload = pending[FRAME.size:FRAME.size + length]
                        pending = pending[FRAME.size + length:]
                        if kind == DATA:
                            os.write(master, payload)
                        else:
                            rows, cols, xpixel, ypixel = struct.unpack("!HHHH", payload)
                            if redraw:
                                # A program redraws on a size change, not on a repeated size.
                                set_size(master, rows, max(cols - 1, 1), xpixel, ypixel)
                                os.kill(pid, signal.SIGWINCH)
                                time.sleep(0.05)
                                redraw = False
                            set_size(master, rows, cols, xpixel, ypixel)
                            os.kill(pid, signal.SIGWINCH)
    finally:
        try:
            os.unlink(path)
        except OSError:
            pass
        try:
            os.kill(pid, signal.SIGHUP)
        except OSError:
            pass


def attach(path):
    conn = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
    try:
        conn.connect(path)
    except (FileNotFoundError, ConnectionRefusedError):
        conn.close()
        return 1
    stdin, stdout = sys.stdin.fileno(), sys.stdout.fileno()

    def send(kind, payload):
        conn.sendall(FRAME.pack(kind, len(payload)) + payload)

    def send_size(*_):
        send(RESIZE, struct.pack("!HHHH", *get_size(stdout)))

    saved = termios.tcgetattr(stdin)
    tty.setraw(stdin)
    try:
        signal.signal(signal.SIGWINCH, send_size)
        send_size()
        selector = selectors.DefaultSelector()
        selector.register(stdin, selectors.EVENT_READ, "tty")
        selector.register(conn, selectors.EVENT_READ, "conn")
        while True:
            for key, _ in selector.select():
                if key.data == "conn":
                    data = conn.recv(65536)
                    if not data:
                        return 1
                    os.write(stdout, data)
                else:
                    data = os.read(stdin, 65536)
                    match = DETACH.search(data)
                    if match:
                        if match.start():
                            send(DATA, data[:match.start()])
                        return 0
                    send(DATA, data)
    except (BrokenPipeError, ConnectionResetError):
        return 1
    finally:
        os.write(stdout, RESET)
        termios.tcsetattr(stdin, termios.TCSADRAIN, saved)
        conn.close()


if __name__ == "__main__":
    mode = sys.argv[1]
    if mode == "serve":
        separator = sys.argv.index("--")
        serve(sys.argv[2], int(sys.argv[3]), int(sys.argv[4]), sys.argv[separator + 1:])
    elif mode == "attach":
        sys.exit(attach(sys.argv[2]))
    else:
        sys.exit(f"unknown mode: {mode}")
