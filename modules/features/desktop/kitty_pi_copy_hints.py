import re

from kitty.fast_data_types import PRESS, RELEASE, send_mouse_event, wcswidth

BUTTON = re.compile(r"\[copy:[1-9][0-9]*\]")


def mark(text, _args, Mark, _extra_args):
    index = offset = 0
    for row, line in enumerate(text.splitlines(keepends=True)):
        for match in BUTTON.finditer(line):
            start, end = match.span()
            column = wcswidth(line[:start])
            if column >= 0:
                yield Mark(
                    index, offset + start, offset + end, match[0],
                    {"row": row, "column": column},
                )
                index += 1
        offset += len(line)


def handle_result(_args, data, target_window_id, boss, _extra_args):
    window = boss.window_id_map.get(target_window_id)
    if window is None:
        return
    screen = window.screen
    if not screen.is_using_alternate_linebuf() or screen.scrolled_by:
        return
    for label, position in zip(data["match"], data["groupdicts"]):
        if not label or not BUTTON.fullmatch(label):
            continue
        row, column = position["row"], position["column"]
        if row >= screen.lines or column + len(label) > screen.columns:
            continue
        line = screen.line(row)
        if "".join(line[x] for x in range(column, column + len(label))) != label:
            continue
        if send_mouse_event(screen, column, row, 1, PRESS, 0):
            send_mouse_event(screen, column, row, 1, RELEASE, 0)
