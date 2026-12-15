import json
import os
import re
import runpy
import sys
from collections import deque

from kittens.tui.handler import Handler, result_handler
from kittens.tui.loop import Loop
from kitty.clipboard import set_clipboard_string
from kitty.config import cached_values_for
from kitty.fast_data_types import wcswidth

MODES = {
    "f": "Paste path",
    "F": "Copy path",
    "w": "Paste word",
    "W": "Copy word",
    "p": "Paste PR reference",
    "P": "Copy PR reference",
    "u": "Open URL",
    "U": "Copy URL",
    "o": "Paste output line",
    "O": "Copy output line",
    "y": "Copy Pi code",
}
MODE_REMINDER = "f/F path  w/W word  p/P PR  u/U URL  o/O line  y Pi code  ·  Shift copies"
PATH = re.compile(
    r"""[^\s<>"'()[\]{}/]*/[^\s<>"'()[\]{}]+"""
    r"""|[^\s<>"'()[\]{}/]+\.(?:[a-zA-Z0-9]{2,7}|[ahcmo])\b"""
)


def hint_labels(alphabet, count):
    labels = deque(alphabet)
    while len(labels) < count:
        prefix = labels.popleft()
        labels.extend(prefix + letter for letter in alphabet)
    return labels


class HintOverlay(Handler):
    overlay_ready_report_needed = True

    def __init__(self, lines, patterns, alphabet, mode):
        self.lines = lines
        self.patterns = patterns
        self.alphabet = alphabet
        self.mode = mode
        self.prefix = ""
        self.selection = None

    def initialize(self):
        self.cmd.set_cursor_visible(False)
        self.cmd.set_line_wrapping(False)
        self.set_mode(self.mode)

    def set_mode(self, mode):
        self.mode = mode
        self.prefix = ""
        pattern = self.patterns[mode.lower()]
        matches = []
        for row, line in enumerate(self.lines):
            for match in pattern.finditer(line):
                value = match[0]
                if mode.lower() in {"f", "u"}:
                    value = value.rstrip(".,;")
                if value:
                    column = wcswidth(line[: match.start()])
                    if column >= 0:
                        matches.append((row, column, value))
        self.hints = dict(zip(hint_labels(self.alphabet, len(matches)), reversed(matches)))
        self.draw()

    def draw(self):
        status = MODES[self.mode] if self.hints else f"{MODES[self.mode]} (no matches)"
        self.cmd.set_window_title(f"Hints · {status} · f/F w/W p/P u/U o/O y")
        self.cmd.clear_screen()
        visible_lines = self.lines[: self.screen_size.rows]
        for row, line in enumerate(visible_lines):
            self.cmd.set_cursor_position(0, row)
            self.write(line)
        reminder_row = next(
            (row for row, line in enumerate(visible_lines) if not line.strip()),
            len(visible_lines),
        )
        reminder = f"{status}  ·  {MODE_REMINDER}"
        if reminder_row < self.screen_size.rows and len(reminder) <= self.screen_size.cols:
            self.cmd.set_cursor_position(0, reminder_row)
            self.write(f"\x1b[2m{reminder}\x1b[0m")
        for label, (row, column, _value) in self.hints.items():
            if row < self.screen_size.rows and label.startswith(self.prefix):
                self.cmd.set_cursor_position(column, row)
                self.write(f"\x1b[30;42;1m{label}\x1b[0m")

    def on_text(self, text, in_bracketed_paste=False):
        if in_bracketed_paste or len(text) != 1:
            return
        if text in MODES:
            self.set_mode(text)
        elif text in self.alphabet:
            prefix = self.prefix + text
            if prefix in self.hints:
                self.selection = self.hints[prefix]
                self.quit_loop(0)
            elif any(label.startswith(prefix) for label in self.hints):
                self.prefix = prefix
                self.draw()

    def on_key(self, event):
        if event.matches("esc"):
            self.quit_loop(0)
        elif event.matches("backspace"):
            self.prefix = self.prefix[:-1]
            self.draw()

    def on_resize(self, new_size):
        # The snapshot and its cell coordinates belong to the original size.
        self.quit_loop(0)


def main(args):
    _, alphabet, pr_reference, pi_handler = args
    options = json.loads(os.environ["KITTY_COMMON_OPTS"])
    word_chars = re.escape(options["select_by_word_characters"])
    url_prefixes = "|".join(map(re.escape, options["url_prefixes"]))
    patterns = {
        "f": PATH,
        "w": re.compile(rf"[\w{word_chars}]+"),
        "p": re.compile(pr_reference),
        "u": re.compile(rf"""(?:{url_prefixes})://[^\s<>"'()]+"""),
        "o": re.compile(r"\S(?:.*\S)?"),
        "y": runpy.run_path(pi_handler)["BUTTON"],
    }
    # Kitty emits CR for a soft wrap and LF for a hard line break.
    lines = re.split(r"\r\n|[\r\n]", sys.stdin.buffer.read().decode("utf-8"))
    with cached_values_for("switchable-hints") as cache:
        mode = cache.get("mode")
        overlay = HintOverlay(lines, patterns, alphabet, mode if mode in MODES else "w")
        loop = Loop()
        loop.loop(overlay)
        if loop.return_code == 0:
            cache["mode"] = overlay.mode
            if overlay.selection is not None:
                row, column, value = overlay.selection
                return {"mode": overlay.mode, "row": row, "column": column, "value": value}


@result_handler(type_of_input="screen", has_ready_notification=True)
def handle_result(args, result, target_window_id, boss):
    window = boss.window_id_map.get(target_window_id)
    if window is None:
        return
    mode, value = result["mode"], result["value"]
    if mode == "y":
        position = {"row": result["row"], "column": result["column"]}
        runpy.run_path(args[3])["handle_result"](
            [], {"match": [value], "groupdicts": [position]}, target_window_id, boss, []
        )
    elif mode == "u":
        window.open_url(value, hyperlink_id=0, cwd=window.cwd_of_child)
    elif mode.isupper():
        set_clipboard_string(value)
    else:
        window.paste_text(value)
