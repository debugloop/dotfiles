import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import {
  AGENT_DIR,
  assistantMessage,
  createPi,
  host,
  loadExtension,
  makeTool,
  makeUi,
  runTests,
  strip,
  test,
  toolResult,
  tree,
  tui,
} from "./harness.mjs";

const original = {
  tool: host.ToolExecutionComponent.prototype.render,
  result: host.ToolExecutionComponent.prototype.updateResult,
  mouse: host.ToolExecutionComponent.prototype.handleMouse,
  assistant: host.AssistantMessageComponent.prototype.render,
  container: tui.Container.prototype.addChild,
};
const install = await loadExtension();
const parent = createPi({ thinkingHidden: false });
install(parent.api);
const ui = makeUi();
const tool = makeTool(ui, {
  cwd: "/work/project",
  resolvers: parent.resolvers,
});
const empty = { getBranch: () => [] };
const context = { ui, sessionManager: empty };
const message = (id, name = "bash") => ({
  message: {
    role: "assistant",
    content: [{ type: "toolCall", id, name, arguments: {} }],
  },
});
const boxFor = (call) => {
  const box = tree();
  box.add(call);
  return box;
};
async function prompt() {
  await parent.emit("session_start", {}, context);
  await parent.emit("before_agent_start", {}, context);
}

// The assertions below cross the Pi extension and rendering interfaces.
test("installation leaves every Pi prototype unchanged", async () => {
  assert.equal(host.ToolExecutionComponent.prototype.render, original.tool);
  assert.equal(
    host.ToolExecutionComponent.prototype.updateResult,
    original.result,
  );
  assert.equal(
    host.ToolExecutionComponent.prototype.handleMouse,
    original.mouse,
  );
  assert.equal(
    host.AssistantMessageComponent.prototype.render,
    original.assistant,
  );
  assert.equal(tui.Container.prototype.addChild, original.container);
});

test("there are no commands, settings files, or animation controls", async () => {
  await prompt();
  await parent.emit("agent_settled", {}, context);
  assert.equal(parent.commands.size, 0);
  assert.equal(parent.resolvers.length, 1);
  assert.deepEqual(readdirSync(AGENT_DIR), []);
});

test("settle preserves entries proposed by another extension", async () => {
  await prompt();
  const proposed = {
    type: "custom",
    customType: "other-extension",
    data: { keep: true },
  };
  const result = await parent.emitOne(
    "agent_before_settle",
    { entries: [proposed] },
    context,
  );
  assert.equal(result.entries.length, 2);
  assert.equal(result.entries[0], proposed);
  assert.equal(result.entries[1].customType, "cc-tools-summary");
});

test("expanded rows use the next resolver's call and result renderers", async () => {
  await prompt();
  const native = {
    renderCall: (_args, _theme, context) => {
      const component = context.lastComponent ?? new tui.Text("", 0, 0);
      assert.ok(
        component instanceof tui.Text,
        "native call receives only its own cached component",
      );
      component.setText("NATIVE CALL");
      return component;
    },
    renderResult: (_result, _options, _theme, context) => {
      const component = context.lastComponent ?? new tui.Text("", 0, 0);
      assert.ok(
        component instanceof tui.Text,
        "native result receives only its own cached component",
      );
      component.setText("NATIVE RESULT");
      return component;
    },
  };
  const make = makeTool(ui, { resolvers: parent.resolvers, native });
  const call = make("custom", "native", { input: "hello" });
  call.markExecutionStarted();
  const result = toolResult();
  const before = structuredClone(result);
  call.updateResult(result);
  const box = boxFor(call);
  assert.doesNotMatch(box.text(), /NATIVE/);
  call.setExpanded(true);
  assert.match(box.text(), /NATIVE CALL/);
  assert.match(box.text(), /NATIVE RESULT/);
  assert.deepEqual(result, before);
  call.setExpanded(false);
  assert.doesNotMatch(box.text(), /NATIVE/);
});

test("a nested print session cannot reset or count into the interactive session", async () => {
  await prompt();
  await parent.emit("message_end", message("parent"), context);
  const call = tool("bash", "parent", { command: "pwd" });
  call.markExecutionStarted();
  const box = boxFor(call);
  assert.match(box.text(), /Running pwd/);
  const child = createPi();
  install(child.api);
  const childContext = { mode: "print", ui: undefined, sessionManager: empty };
  await child.emit("session_start", {}, childContext);
  await child.emit("before_agent_start", {}, childContext);
  await child.emit("message_end", message("child", "read"), childContext);
  await child.emit("agent_before_settle", {}, childContext);
  await child.emit("agent_settled", {}, childContext);
  await child.emit("session_shutdown", {}, childContext);
  assert.match(box.text(), /Running pwd/);
  await parent.emit("agent_before_settle", {}, context);
  assert.match(box.text(), /ran 1 shell command/);
  assert.doesNotMatch(box.text(), /read 1 file/);
  assert.deepEqual(child.appended, []);
});

test("a new runtime rebuilds summaries from its own branch on reload", async () => {
  await parent.emit("session_shutdown", { reason: "reload" }, context);
  const fresh = createPi();
  install(fresh.api);
  const branch = [
    { type: "message", message: { role: "user", content: "go" } },
    { type: "message", ...message("reloaded", "read") },
    {
      type: "custom",
      customType: "cc-tools-summary",
      data: { thinkingMs: 3000, workedMs: 4000 },
    },
  ];
  const make = makeTool(ui, { resolvers: fresh.resolvers });
  // Pi can construct replay components before it emits session_start.
  const call = make("read", "reloaded", { path: "a.ts" });
  call.updateResult(toolResult());
  const box = boxFor(call);
  box.frame();
  await fresh.emit(
    "session_start",
    { reason: "reload" },
    { ui, sessionManager: { getBranch: () => branch } },
  );
  assert.equal(box.rows()[0].trim(), "○ Thought for 3s, read 1 file");
  assert.equal(box.rows().length, 1);
  await fresh.emit("session_shutdown", {}, { ui });
});

test("tree navigation uses only the selected branch", async () => {
  await prompt();
  await parent.emit("message_end", message("old", "read"), context);
  await parent.emit("agent_before_settle", {}, context);
  const branch = [
    { type: "message", message: { role: "user", content: "alternative" } },
    { type: "message", ...message("new", "bash") },
  ];
  await parent.emit(
    "session_tree",
    {},
    { ui, sessionManager: { getBranch: () => branch } },
  );
  const call = tool("bash", "new", { command: "pwd" });
  call.updateResult(toolResult());
  assert.match(boxFor(call).text(), /ran 1 shell command/);
  assert.doesNotMatch(boxFor(call).text(), /read 1 file/);
});

test("hidden reasoning disappears but expanded reasoning remains visible", async () => {
  await prompt();
  const message = {
    role: "assistant",
    content: [{ type: "thinking", thinking: "Visible when expanded" }],
    stopReason: "stop",
  };
  assert.deepEqual(assistantMessage(message).render(80), []);
  assert.match(
    assistantMessage(message, undefined, false)
      .render(80)
      .map(strip)
      .join("\n"),
    /Visible when expanded/,
  );
});

test("answer text equal to the old placeholder is never removed", async () => {
  const message = {
    role: "assistant",
    content: [{ type: "text", text: "Thinking…" }],
    stopReason: "stop",
  };
  assert.match(
    assistantMessage(message).render(80).map(strip).join("\n"),
    /Thinking…/,
  );
});

test("shutdown restores Pi's default hidden-thinking label", async () => {
  await parent.emit("session_shutdown", {}, context);
  const message = {
    role: "assistant",
    content: [{ type: "thinking", thinking: "hidden" }],
    stopReason: "stop",
  };
  assert.match(
    assistantMessage(message).render(80).map(strip).join("\n"),
    /Thinking…/,
  );
});

test("thinking intervals accumulate without counting time between intervals", async () => {
  const now = Date.now;
  let clock = 0;
  Date.now = () => clock;
  try {
    await prompt();
    await parent.emit(
      "message_update",
      { assistantMessageEvent: { type: "thinking_start" } },
      context,
    );
    clock = 2000;
    await parent.emit(
      "message_update",
      { assistantMessageEvent: { type: "thinking_end" } },
      context,
    );
    clock = 8000;
    await parent.emit(
      "message_update",
      { assistantMessageEvent: { type: "thinking_delta" } },
      context,
    );
    clock = 10000;
    await parent.emit("message_end", message("thought"), context);
    await parent.emit("agent_before_settle", {}, context);
    const call = tool("bash", "thought", { command: "pwd" });
    call.updateResult(toolResult());
    assert.match(boxFor(call).text(), /thought for 4s, ran 1 shell command/);
  } finally {
    Date.now = now;
  }
});

test("a final result without recorded duration never grows after completion", async () => {
  const now = Date.now;
  let clock = 1000;
  Date.now = () => clock;
  try {
    await prompt();
    const call = tool("bash", "no-duration", { command: "false" });
    call.markExecutionStarted();
    const box = boxFor(call);
    assert.match(box.text(), /· 0s/);
    clock = 4000;
    call.updateResult(toolResult({ durationMs: undefined, isError: true }));
    clock = 9000;
    assert.match(box.text(), /· 3s ✗/);
  } finally {
    Date.now = now;
  }
});

test("an active edit advances and its completed duration stays fixed", async () => {
  const now = Date.now;
  let clock = 1000;
  Date.now = () => clock;
  try {
    await prompt();
    const call = tool("edit", "edit-timer", { path: "/tmp/demo.txt" });
    call.markExecutionStarted();
    const box = boxFor(call);
    assert.match(box.text(), /Editing .* · 0s/);
    clock = 3000;
    assert.match(box.text(), /Editing .* · 2s/);
    clock = 5000;
    call.updateResult(toolResult({ durationMs: 4000 }));
    clock = 10000;
    assert.match(box.text(), /Editing .* · 4s ✓/);
  } finally {
    Date.now = now;
  }
});

test("call preparation time is not added to execution time", async () => {
  const now = Date.now;
  let clock = 1000;
  Date.now = () => clock;
  try {
    await prompt();
    const call = tool("bash", "prepared-call", { command: "" });
    const box = boxFor(call);
    clock = 7000;
    call.updateArgs({ command: "sleep 4" });
    assert.deepEqual(
      box.frame(),
      [],
      "partial arguments do not start the tool timer",
    );
    call.setArgsComplete();
    call.markExecutionStarted();
    assert.match(box.text(), /Running sleep · 0s/);
    clock = 11000;
    call.updateResult(toolResult({ durationMs: 4000 }));
    assert.match(box.text(), /Running sleep · 4s ✓/);
  } finally {
    Date.now = now;
  }
});

test("completed calls below one second show milliseconds", async () => {
  for (const [durationMs, expected] of [
    [0, "0ms"],
    [10, "10ms"],
    [82, "82ms"],
    [999, "999ms"],
    [1000, "1s"],
    [1500, "2s"],
    [60000, "1m"],
  ]) {
    await prompt();
    const call = tool("edit", `fast-${durationMs}`, { path: "/tmp/demo.txt" });
    call.markExecutionStarted();
    call.updateResult(toolResult({ durationMs }));
    assert.ok(boxFor(call).rows()[0].endsWith(` · ${expected} ✓`));
  }
});

test("a short completed call without recorded duration keeps its measured milliseconds", async () => {
  const now = Date.now;
  let clock = 1000;
  Date.now = () => clock;
  try {
    await prompt();
    const call = tool("edit", "short-unrecorded", { path: "/tmp/demo.txt" });
    call.markExecutionStarted();
    const box = boxFor(call);
    assert.match(box.text(), /· 0s/);
    clock = 1010;
    call.updateResult(toolResult({ durationMs: undefined }));
    clock = 9000;
    assert.match(box.text(), /· 10ms ✓/);
  } finally {
    Date.now = now;
  }
});

await runTests("integration");
