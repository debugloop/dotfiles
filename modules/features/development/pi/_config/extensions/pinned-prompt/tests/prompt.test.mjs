import assert from "node:assert/strict";
import test from "node:test";
import { initTheme, parseSkillBlock, SkillInvocationMessageComponent, UserMessageComponent } from "@earendil-works/pi-coding-agent";
import { Container, ScrollView, Spacer, stripTerminalSequences, TuiAltScreen, visibleWidth, VStack } from "@earendil-works/pi-tui";
import pinnedPrompt from "../index.ts";

initTheme("dark");

function harness() {
  const handlers = {};
  pinnedPrompt({ on: (name, handler) => { handlers[name] = handler; } });
  const terminal = { columns: 20, rows: 8, write() {}, hideCursor() {}, showCursor() {} };
  const tui = new TuiAltScreen(terminal);
  tui.requestRender = () => { tui.contentChanged = true; };
  tui.requestViewRender = () => {};
  tui.stopped = false;
  tui.altScreenActive = true;
  const chat = new Container();
  const document = new Container();
  document.addChild(new Spacer(2));
  document.addChild(chat);
  const transcript = new ScrollView(document, { primary: true, follow: "end" });
  const root = new VStack([
    { component: transcript, basis: 0, grow: 1 },
    { render: () => ["editor"], invalidate() {} },
  ]);
  tui.setLayoutRoot(root);
  function screen() {
    tui.doRender();
    for (let i = 0; i < 3 && tui.contentChanged; i++) tui.doRender();
    assert.equal(tui.contentChanged, false, "layout settles");
    const lines = tui.getScreenLines().map(line => stripTerminalSequences(line).trim());
    assert.equal(lines.at(-1), "editor");
    return lines;
  }
  const plain = (_, text) => text;
  let widget;
  handlers.session_start({}, {
    hasUI: true,
    ui: { setWidget: (_, factory) => { widget = factory(tui, { fg: plain, bg: plain }); } },
  });
  return { chat, tui, terminal, screen, root, widget };
}

test("pin the last fully scrolled-off user text, even on scroll-only frames", () => {
  const { chat, tui, screen, root, widget } = harness();
  chat.addChild(new UserMessageComponent("first"));
  chat.addChild(new Spacer(4));
  chat.addChild(new UserMessageComponent("second\nquestion"));
  chat.addChild(new Spacer(15));
  assert.equal(screen()[0], "› second question");
  tui.scrollToTop();
  assert.ok(!screen().some(line => line.startsWith("›")));
  tui.scrollBy(3);
  assert.equal(screen()[0], "first");
  tui.scrollBy(2);
  assert.equal(screen()[0], "› first");
  tui.scrollBy(1); // The next box starts on the fourth row.
  assert.equal(screen()[0], "› first");
  for (let i = 0; i < 6; i++) {
    tui.scrollBy(1);
    assert.ok(!screen()[0].startsWith("›"), "hide through the bottom padding");
  }
  tui.scrollBy(1);
  assert.equal(screen()[0], "› second question");
  tui.scrollBy(-1);
  assert.ok(!screen()[0].startsWith("›"));
  tui.scrollBy(-6);
  assert.equal(screen()[0], "› first");
  widget.dispose();
  assert.equal(tui.getMountedRoots()[0], root);
});

test("follow output, ignore peer messages, truncate skills and clear on branch replacement", () => {
  const { chat, tui, screen, terminal } = harness();
  chat.addChild(new UserMessageComponent("earlier"));
  chat.addChild(new Spacer(10));
  chat.addChild(new UserMessageComponent("visible"));
  assert.equal(screen()[0], "› earlier");
  assert.ok(screen().includes("visible"));
  chat.addChild(new UserMessageComponent("<hcom>peer"));
  chat.addChild(new Spacer(10));
  tui.requestRender();
  assert.equal(screen()[0], "› visible");
  const block = parseSkillBlock('<skill name="diff" location="/tmp">\nbody\n</skill>\n\n世界世界世界');
  chat.addChild(new SkillInvocationMessageComponent(block));
  chat.addChild(new Spacer(1));
  chat.addChild(new UserMessageComponent(block.userMessage));
  chat.addChild(new Spacer(10));
  tui.requestRender();
  assert.match(screen()[0], /^› \/skill:diff .*…$/);
  assert.ok(visibleWidth(screen()[0]) <= terminal.columns);
  terminal.columns = 48;
  tui.requestRender();
  assert.equal(screen()[0], "› /skill:diff 世界世界世界");
  chat.clear();
  tui.requestRender();
  assert.ok(!screen().some(line => line.startsWith("›")));
});

test("growing the viewport brings a wrapped prompt back and releases the pinned row", () => {
  const { chat, tui, terminal, screen } = harness();
  chat.addChild(new UserMessageComponent("one two three four five six seven eight"));
  chat.addChild(new Spacer(10));
  assert.match(screen()[0], /^› one two/);
  terminal.rows = 20;
  tui.requestRender();
  const expanded = screen();
  assert.ok(!expanded.some(line => line.startsWith("›")));
  assert.ok(expanded.some(line => line.startsWith("one two")));
  terminal.rows = 8;
  tui.requestRender();
  assert.match(screen()[0], /^› one two/);
});

test("following output does not flicker when pinning would move a box into row three", () => {
  const { chat, screen, tui } = harness();
  chat.addChild(new UserMessageComponent("earlier"));
  chat.addChild(new Spacer(10));
  chat.addChild(new UserMessageComponent("latest"));
  chat.addChild(new Spacer(1));
  assert.ok(!screen()[0].startsWith("›"));
  chat.addChild(new Spacer(5));
  tui.requestRender();
  assert.ok(!screen()[0].startsWith("›"));
  chat.addChild(new Spacer(1));
  tui.requestRender();
  assert.equal(screen()[0], "› latest");
});
