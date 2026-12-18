"""Keep an interactive program in a background pseudo-terminal and attach the real terminal to it.

serve SOCKET ROWS COLS -- COMMAND...  runs COMMAND until it exits and accepts one client at a time.
The server also answers on SOCKET.peek with its plain-text screen as JSON, and writes the last one
to SOCKET.final when the program ends.
attach SOCKET [FOOTER_FD]             connects this terminal until Ctrl-Z (exit 0) or the program ends (exit 1).
                                      With FOOTER_FD, the client keeps the bottom FOOTER_ROWS rows for the
                                      lines it reads from that descriptor: NUL-ended frames of newline-separated lines.
"""

import codecs
import fcntl
import json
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
import unicodedata

REPLAY_LIMIT = 256 * 1024
PRIVATE_MODE = re.compile(rb"\x1b\[\?([0-9;]+)([hl])")
KITTY_KEYS = re.compile(rb"\x1b\[([<>])([0-9]*)u")
CURSOR_SHAPE = re.compile(rb"\x1b\[[0-9]* q")
ALT_SCREEN_MODES = {b"47", b"1047", b"1049"}
# Leaves every mode a full-screen program may have set, so Pi gets a plain terminal back.
RESET = (b"\x1b[r\x1b[?1049l\x1b[?1000l\x1b[?1002l\x1b[?1003l\x1b[?1006l\x1b[?1004l"
         b"\x1b[?2004l\x1b[?1l\x1b[<99u\x1b[?25h\x1b[0m\x1b[0 q")
# Ctrl-Z as legacy byte, kitty keyboard protocol, and xterm modifyOtherKeys.
DETACH = re.compile(rb"\x1a|\x1b\[122(?::\d*)*;5(?::1)?(?:;[\d:]*)?u|\x1b\[27;5;122~")
FRAME = struct.Struct("!BI")
FOOTER_ROWS = 3
# Sequences that touch the footer rows: scroll region, private modes, full reset, erase in display.
FOOTER_HAZARD = re.compile(rb"\x1b\[(\d*)(?:;(\d*))?r|\x1b\[\?([0-9;]+)[hl]|\x1bc|\x1b\[(\d*)J")
# An escape sequence cut at the end of a chunk; it waits for the rest.
INCOMPLETE = re.compile(rb"\x1b(?:\[[\x30-\x3f]*[\x20-\x2f]*)?$")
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


class TextScreen:
    """A plain-text model of the program's terminal, so an agent can read what the user sees.

    It follows cursor movement, erasing, scrolling, scroll regions and the alternate screen.
    It drops colors and attributes, and it does not track tab stops, origin mode or line wrap.
    """

    SCROLLBACK = 2000

    def __init__(self, rows, cols):
        self.rows, self.cols = rows, cols
        self.scrollback = []
        self.main = self._blank_grid()
        self.grid = self.main
        self.y = self.x = 0
        self.saved = (0, 0)
        self.top, self.bottom = 0, rows - 1
        self.wrap = False
        self.decoder = codecs.getincrementaldecoder("utf-8")("replace")
        self.state = "ground"
        self.params = ""

    @property
    def alternate(self):
        return self.grid is not self.main

    def _blank_grid(self):
        return [self._blank_row() for _ in range(self.rows)]

    def _blank_row(self):
        return [" "] * self.cols

    def snapshot(self):
        """Returns the screen as JSON-ready data: the normal screen includes its scrollback."""
        lines = ["".join(row).rstrip() for row in self.grid]
        if not self.alternate:
            lines = self.scrollback + lines
        while lines and not lines[-1]:
            lines.pop()
        return {"alternate": self.alternate, "rows": self.rows, "cols": self.cols,
                "cursor": [self.y + 1, self.x + 1], "lines": lines}

    def feed(self, chunk):
        for char in self.decoder.decode(chunk):
            getattr(self, "_" + self.state)(char)

    def resize(self, rows, cols):
        """Fits the grids to a new size. A shorter screen drops blank rows below the cursor first,
        then moves top rows of the normal screen into the scrollback."""
        cursor = self.y
        for grid in [self.main] + ([self.grid] if self.alternate else []):
            for row in grid:
                del row[cols:]
                row.extend([" "] * (cols - len(row)))
            y = cursor if grid is self.grid else len(grid) - 1
            while len(grid) > rows:
                if len(grid) - 1 > y and not "".join(grid[-1]).strip():
                    grid.pop()
                    continue
                row = grid.pop(0)
                if grid is self.main:
                    self._push_scrollback(row)
                y -= 1
            if grid is self.grid:
                cursor = y
            while len(grid) < rows:
                grid.append([" "] * cols)
        self.rows, self.cols = rows, cols
        self.top, self.bottom = 0, rows - 1
        self.y, self.x = min(max(cursor, 0), rows - 1), min(self.x, cols - 1)
        self.wrap = False

    def _push_scrollback(self, row):
        self.scrollback.append("".join(row).rstrip())
        del self.scrollback[:-self.SCROLLBACK]

    # Parser states.

    def _ground(self, char):
        if char == "\x1b":
            self.state = "escape"
        elif char == "\r":
            self.x, self.wrap = 0, False
        elif char in "\n\x0b\x0c":
            self._linefeed()
        elif char == "\b":
            self.x, self.wrap = max(self.x - 1, 0), False
        elif char == "\t":
            self.x = min((self.x // 8 + 1) * 8, self.cols - 1)
        elif char >= " " and char != "\x7f":
            self._put(char)

    def _escape(self, char):
        self.state = "ground"
        if char == "[":
            self.state, self.params = "csi", ""
        elif char in "]P_^X":
            self.state = "string"
        elif char in "()*+#%":
            self.state = "skip"
        elif char == "7":
            self.saved = (self.y, self.x)
        elif char == "8":
            self.y, self.x = self.saved
            self.wrap = False
        elif char == "D":
            self._linefeed()
        elif char == "E":
            self.x = 0
            self._linefeed()
        elif char == "M":
            if self.y == self.top:
                self._scroll_down(1)
            else:
                self.y = max(self.y - 1, 0)
        elif char == "c":
            self.__init__(self.rows, self.cols)

    def _skip(self, _char):
        self.state = "ground"

    def _string(self, char):
        if char == "\x07":
            self.state = "ground"
        elif char == "\x1b":
            self.state = "string_escape"

    def _string_escape(self, char):
        self.state = "ground" if char == "\\" else "string"

    def _csi(self, char):
        if "\x20" <= char <= "\x3f":
            self.params += char
        elif "\x40" <= char <= "\x7e":
            self.state = "ground"
            self._dispatch(self.params, char)
        elif char == "\x1b":
            self.state = "escape"

    # Screen changes.

    def _put(self, char):
        if unicodedata.combining(char):
            x = self.x if self.wrap else self.x - 1
            if x >= 0:
                self.grid[self.y][x] += char
            return
        width = 2 if unicodedata.east_asian_width(char) in "WF" else 1
        if self.wrap or self.x + width > self.cols:
            self.x = 0
            self._linefeed()
        row = self.grid[self.y]
        row[self.x] = char
        if width == 2 and self.x + 1 < self.cols:
            row[self.x + 1] = ""
        self.x += width
        self.wrap = self.x >= self.cols
        self.x = min(self.x, self.cols - 1)

    def _linefeed(self):
        self.wrap = False
        if self.y == self.bottom:
            self._scroll_up(1)
        elif self.y < self.rows - 1:
            self.y += 1

    def _scroll_up(self, count):
        for _ in range(min(count, self.rows)):
            row = self.grid.pop(self.top)
            if self.top == 0 and not self.alternate:
                self._push_scrollback(row)
            self.grid.insert(self.bottom, self._blank_row())

    def _scroll_down(self, count):
        for _ in range(min(count, self.rows)):
            self.grid.pop(self.bottom)
            self.grid.insert(self.top, self._blank_row())

    def _erase(self, row, start, end):
        self.grid[row][start:end] = [" "] * (end - start)

    def _switch_screen(self, alternate, cursor):
        if alternate == self.alternate:
            return
        if alternate:
            if cursor:
                self.saved = (self.y, self.x)
            self.grid = self._blank_grid()
        else:
            self.grid = self.main
            if cursor:
                self.y, self.x = self.saved

    def _dispatch(self, params, final):
        if params[:1] in ("<", ">", "=") or any(c < "0" for c in params.lstrip("?")):
            return
        private = params.startswith("?")
        numbers = [int(part.split(":")[0] or 0) if part.split(":")[0].isdigit() else 0
                   for part in params.lstrip("?").split(";")]

        def arg(index, default=1):
            value = numbers[index] if index < len(numbers) else 0
            return value or default

        if private:
            if final in "hl":
                for mode in numbers:
                    if mode in (47, 1047, 1049):
                        self._switch_screen(final == "h", mode == 1049)
            return
        rows, cols = self.rows, self.cols
        # Colors and other attributes keep a pending wrap at the last column; cursor changes end it.
        if final not in "mnqtc":
            self.wrap = False
        if final == "A":
            self.y = max(self.y - arg(0), 0)
        elif final in "Be":
            self.y = min(self.y + arg(0), rows - 1)
        elif final in "Ca":
            self.x = min(self.x + arg(0), cols - 1)
        elif final == "D":
            self.x = max(self.x - arg(0), 0)
        elif final == "E":
            self.y, self.x = min(self.y + arg(0), rows - 1), 0
        elif final == "F":
            self.y, self.x = max(self.y - arg(0), 0), 0
        elif final in "G`":
            self.x = min(arg(0), cols) - 1
        elif final == "d":
            self.y = min(arg(0), rows) - 1
        elif final in "Hf":
            self.y, self.x = min(arg(0), rows) - 1, min(arg(1), cols) - 1
        elif final == "J":
            mode = arg(0, 0)
            if mode == 0:
                self._erase(self.y, self.x, cols)
                for row in range(self.y + 1, rows):
                    self._erase(row, 0, cols)
            elif mode == 1:
                for row in range(self.y):
                    self._erase(row, 0, cols)
                self._erase(self.y, 0, self.x + 1)
            else:
                # Keep what a clear removes, as a terminal with scrollback does.
                if not self.alternate and mode == 2:
                    used = [row for row in self.grid if "".join(row).strip()]
                    for row in self.grid[:self.grid.index(used[-1]) + 1] if used else []:
                        self._push_scrollback(row)
                if not self.alternate and mode == 3:
                    self.scrollback = []
                for row in range(rows):
                    self._erase(row, 0, cols)
        elif final == "K":
            mode = arg(0, 0)
            start, end = {0: (self.x, cols), 1: (0, self.x + 1)}.get(mode, (0, cols))
            self._erase(self.y, start, end)
        elif final in "LM" and self.top <= self.y <= self.bottom:
            for _ in range(min(arg(0), self.bottom - self.y + 1)):
                if final == "L":
                    self.grid.pop(self.bottom)
                    self.grid.insert(self.y, self._blank_row())
                else:
                    self.grid.pop(self.y)
                    self.grid.insert(self.bottom, self._blank_row())
        elif final == "@":
            row = self.grid[self.y]
            row[self.x:self.x] = [" "] * min(arg(0), cols - self.x)
            del row[cols:]
        elif final == "P":
            row = self.grid[self.y]
            count = min(arg(0), cols - self.x)
            del row[self.x:self.x + count]
            row.extend([" "] * count)
        elif final == "X":
            self._erase(self.y, self.x, min(self.x + arg(0), cols))
        elif final == "S":
            self._scroll_up(arg(0))
        elif final == "T":
            self._scroll_down(arg(0))
        elif final == "r":
            top, bottom = arg(0) - 1, min(arg(1, rows), rows) - 1
            self.top, self.bottom = (top, bottom) if top < bottom else (0, rows - 1)
            self.y = self.x = 0
        elif final == "s":
            self.saved = (self.y, self.x)
        elif final == "u":
            self.y, self.x = self.saved


class Footer:
    """Keeps the bottom FOOTER_ROWS rows of the real terminal for lines from Pi.

    The program gets a terminal that is FOOTER_ROWS rows smaller. A scroll region stops its output
    from scrolling the footer away. After a sequence that resets the region or erases the footer,
    the client sets the region and draws the footer again. Programs that address rows outside
    the size they were given can still overwrite the footer until its next redraw.
    """

    def __init__(self, rows):
        self.rows = rows
        self.lines = []
        self.tail = b""
        self.redraw = self.reset_region = False

    @property
    def active(self):
        return self.rows > FOOTER_ROWS + 1

    @property
    def program_rows(self):
        return self.rows - FOOTER_ROWS if self.active else self.rows

    def region(self):
        # DECSTBM moves the cursor home, so save and restore it around the change.
        return b"\x1b7\x1b[1;%dr\x1b8" % self.program_rows if self.active else b""

    def draw(self):
        if not self.active or not self.lines:
            return b""
        rows = b"".join(b"\x1b[%d;1H\x1b[0m\x1b[2K" % (self.program_rows + 1 + i)
                        + (self.lines[i] if i < len(self.lines) else b"") + b"\x1b[0m"
                        for i in range(FOOTER_ROWS))
        return b"\x1b[?2026h\x1b7" + rows + b"\x1b8\x1b[?2026l"

    def _repair(self, match):
        sequence = match.group(0)
        if sequence.endswith(b"r"):
            bottom = int(match.group(2) or 0) or self.program_rows
            return b"\x1b[%d;%dr" % (int(match.group(1) or 1), min(bottom, self.program_rows))
        if match.group(3) is not None:
            if not ALT_SCREEN_MODES.isdisjoint(match.group(3).split(b";")):
                self.reset_region = True
        elif sequence == b"\x1bc":
            self.reset_region = True
        elif match.group(4) not in (b"1", b"3"):
            self.redraw = True
        return sequence

    def filter(self, data):
        """Returns program output that leaves the footer in place. It keeps back a cut sequence.

        A footer redraw goes at the end of the chunk, not after the erase that caused it: a program
        that saved its cursor before the erase restores it after, and the redraw saves the cursor too.
        """
        data = self.tail + data
        cut = INCOMPLETE.search(data)
        self.tail = data[cut.start():] if cut else b""
        data = data[:cut.start()] if cut else data
        if not self.active:
            return data
        self.redraw = self.reset_region = False
        data = FOOTER_HAZARD.sub(self._repair, data)
        if self.reset_region:
            return data + self.region() + self.draw()
        return data + self.draw() if self.redraw else data

    def flush(self):
        tail, self.tail = self.tail, b""
        return tail


def exit_status(pid):
    """Returns the program's exit code, or None while it still runs. A signal gives 128 + its number."""
    for _ in range(20):
        try:
            done, status = os.waitpid(pid, os.WNOHANG)
        except ChildProcessError:
            return None
        if done:
            return os.waitstatus_to_exitcode(status) if os.WIFEXITED(status) else 128 + os.WTERMSIG(status)
        time.sleep(0.01)
    return None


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
    peeker = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
    peeker.bind(path + ".peek")
    peeker.listen(4)
    selector = selectors.DefaultSelector()
    selector.register(master, selectors.EVENT_READ, "pty")
    selector.register(listener, selectors.EVENT_READ, "listen")
    selector.register(peeker, selectors.EVENT_READ, "peek")
    client = None
    pending = b""
    screen = Screen()
    text = TextScreen(rows, cols)

    def resize(rows, cols, xpixel, ypixel):
        # Signal before the model update: a delay between the two would deliver back-to-back signals
        # that a program's handler can receive while it still runs.
        set_size(master, rows, cols, xpixel, ypixel)
        os.kill(pid, signal.SIGWINCH)
        text.resize(rows, cols)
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
                    text.feed(chunk)
                    if client is not None:
                        try:
                            client.sendall(chunk)
                        except OSError:
                            selector.unregister(client)
                            client.close()
                            client = None
                elif key.data == "peek":
                    reader, _ = peeker.accept()
                    with reader:
                        try:
                            reader.sendall(json.dumps(text.snapshot()).encode())
                        except OSError:
                            pass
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
                                resize(rows, max(cols - 1, 1), xpixel, ypixel)
                                time.sleep(0.05)
                                redraw = False
                            resize(rows, cols, xpixel, ypixel)
    finally:
        for name in (path, path + ".peek"):
            try:
                os.unlink(name)
            except OSError:
                pass
        final = dict(text.snapshot(), exit=exit_status(pid))
        try:
            with open(path + ".final", "w") as out:
                json.dump(final, out)
        except OSError:
            pass
        try:
            os.kill(pid, signal.SIGHUP)
        except OSError:
            pass


def attach(path, footer_fd=None):
    conn = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
    try:
        conn.connect(path)
    except (FileNotFoundError, ConnectionRefusedError):
        conn.close()
        return 1
    stdin, stdout = sys.stdin.fileno(), sys.stdout.fileno()
    footer = Footer(get_size(stdout)[0]) if footer_fd is not None else None

    def send(kind, payload):
        conn.sendall(FRAME.pack(kind, len(payload)) + payload)

    def send_size(*_):
        rows, cols, xpixel, ypixel = get_size(stdout)
        if footer is None:
            send(RESIZE, struct.pack("!HHHH", rows, cols, xpixel, ypixel))
            return
        footer.rows = rows
        send(RESIZE, struct.pack("!HHHH", footer.program_rows, cols, xpixel, ypixel * footer.program_rows // rows))
        os.write(stdout, footer.region() + footer.draw())

    saved = termios.tcgetattr(stdin)
    tty.setraw(stdin)
    try:
        signal.signal(signal.SIGWINCH, send_size)
        send_size()
        selector = selectors.DefaultSelector()
        selector.register(stdin, selectors.EVENT_READ, "tty")
        selector.register(conn, selectors.EVENT_READ, "conn")
        if footer is not None:
            selector.register(footer_fd, selectors.EVENT_READ, "footer")
        frames = b""
        while True:
            events = selector.select(0.05 if footer is not None and footer.tail else None)
            if not events and footer is not None:
                os.write(stdout, footer.flush())
            for key, _ in events:
                if key.data == "conn":
                    data = conn.recv(65536)
                    if not data:
                        return 1
                    os.write(stdout, footer.filter(data) if footer is not None else data)
                elif key.data == "footer":
                    chunk = os.read(footer_fd, 65536)
                    if not chunk:
                        selector.unregister(footer_fd)
                        continue
                    frames += chunk
                    if b"\0" in frames:
                        *complete, frames = frames.split(b"\0")
                        footer.lines = complete[-1].split(b"\n")
                        os.write(stdout, footer.draw())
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
        sys.exit(attach(sys.argv[2], int(sys.argv[3]) if len(sys.argv) > 3 else None))
    else:
        sys.exit(f"unknown mode: {mode}")
