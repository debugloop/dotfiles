import assert from "node:assert/strict";
import test from "node:test";
import { ScrollView, stripTerminalSequences, TuiAltScreen, visibleWidth, VStack } from "@earendil-works/pi-tui";
import pinnedPrompt from "../index.ts";

test("the prompt stays above the scrolling transcript and leaves the dock intact", () => {
  const handlers = {};
  pinnedPrompt({ on: (name, handler) => { handlers[name] = handler; } });
  const terminal = { columns: 20, rows: 8, write() {}, hideCursor() {}, showCursor() {} };
  const tui = new TuiAltScreen(terminal);
  tui.requestRender = () => { tui.contentChanged = true; };
  tui.stopped = false;
  tui.altScreenActive = true;
  const lines = Array.from({ length: 30 }, (_, i) => String(i));
  const transcript = new ScrollView({ render: () => lines, invalidate() {} }, { primary: true, follow: "end" });
  const root = new VStack([
    { component: transcript, basis: 0, grow: 1 },
    { render: () => ["editor"], invalidate() {} },
  ]);
  tui.setLayoutRoot(root);
  function screen() {
    tui.doRender();
    return tui.getScreenLines().map(line => stripTerminalSequences(line).trim());
  }

  const user = content => ({ type: "message", message: { role: "user", content } });
  const branch = [user("first"), user("last\nquestion"), user("<hcom>peer")];
  const plain = (_, text) => text;
  let widget;
  const ctx = {
    hasUI: true,
    sessionManager: { getBranch: () => branch },
    ui: { setWidget: (_, factory) => { widget = factory(tui, { fg: plain, bg: plain }); } },
  };
  handlers.session_start({}, ctx);
  assert.deepEqual(screen(), ["› last question", "24", "25", "26", "27", "28", "29", "editor"]);
  tui.scrollToTop();
  assert.equal(screen()[1], "0");
  assert.equal(screen()[0], "› last question");

  handlers.message_start(user([{ type: "text", text: "\x1b[31mhello" }, { type: "text", text: "世界世界世界世界" }]));
  handlers.message_start(user("<hcom>peer"));
  assert.match(screen()[0], /^› hello 世界.*…$/);
  assert.ok(visibleWidth(screen()[0]) <= terminal.columns);
  handlers.message_start(user('<skill name="diff" location="/tmp">\nbody\n</skill>\n\nmain'));
  assert.equal(screen()[0], "› /skill:diff main");
  branch.length = 0;
  handlers.session_tree({}, ctx);
  assert.equal(screen()[0], "0");
  widget.dispose();
  assert.equal(tui.getMountedRoots()[0], root);
});
