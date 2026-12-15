/** Check hidden-thinking display through Pi's label setting. */
import assert from "node:assert/strict";
import {
  assistantMessage,
  createPi,
  loadExtension,
  makeUi,
  runTests,
  strip,
  test,
} from "./harness.mjs";

const install = await loadExtension();
const { api, emit } = createPi();
install(api);

const ui = makeUi();
await emit(
  "session_start",
  {},
  { ui, sessionManager: { getBranch: () => [] } },
);

const rows = (component, width = 80) => component.render(width).map(strip);

const thinkingAndAnswer = () => ({
  role: "assistant",
  content: [
    { type: "thinking", thinking: "internal reasoning" },
    { type: "text", text: "answer" },
  ],
  timestamp: 0,
  stopReason: "stop",
});

// ---------------------------------------------------------------------------
test("the placeholder is dropped and the answer is kept", async () => {
  const component = assistantMessage(thinkingAndAnswer());
  const lines = rows(component);
  assert.ok(
    !lines.some((line) => line.trim() === "Thinking…"),
    "placeholder is removed",
  );
  assert.ok(
    lines.some((line) => line.includes("answer")),
    "answer survives",
  );
});

test("the leading gap stays but trailing blanks are trimmed", async () => {
  const lines = rows(assistantMessage(thinkingAndAnswer()));
  assert.equal(lines[0].trim(), "", "answer keeps the blank line above it");
  assert.notEqual(lines.at(-1).trim(), "", "no trailing blank row");
});

test("blank lines left by the removed placeholder are collapsed", async () => {
  const lines = rows(assistantMessage(thinkingAndAnswer()));
  const blanks = lines.filter((line) => !line.trim()).length;
  assert.equal(blanks, 1, "exactly one separating blank remains");
});

test("a message with only thinking renders nothing at all", async () => {
  const component = assistantMessage({
    role: "assistant",
    content: [{ type: "thinking", thinking: "just thinking" }],
    timestamp: 0,
    stopReason: "stop",
  });
  assert.deepEqual(rows(component), []);
});

test("a message without thinking is untouched", async () => {
  const component = assistantMessage({
    role: "assistant",
    content: [{ type: "text", text: "plain answer" }],
    timestamp: 0,
    stopReason: "stop",
  });
  const lines = rows(component);
  assert.ok(lines.some((line) => line.includes("plain answer")));
});

test("hidden-thinking display supports narrow widths", async () => {
  const component = assistantMessage(thinkingAndAnswer());
  for (let width = 1; width <= 200; width++) {
    assert.ok(Array.isArray(component.render(width)), `width ${width}`);
  }
});

await runTests("thinking");
