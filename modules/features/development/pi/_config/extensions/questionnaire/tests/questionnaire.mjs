import assert from "node:assert/strict";
import { test } from "node:test";
import { stripVTControlCharacters } from "node:util";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { spawnSync } from "node:child_process";
import bell from "../../bell/index.ts";
import { visibleWidth } from "@earendil-works/pi-tui";
import { DefaultResourceLoader, initTheme, SettingsManager } from "@earendil-works/pi-coding-agent";
import questionnaire, { BLOCKED_DELAY_MS, leftBorderBadge, questionBadge } from "../index.ts";

const { expandPromptTemplate } = await import(pathToFileURL(join(process.env.PI_PACKAGE_ROOT, "dist/core/prompt-templates.js")).href);

initTheme("dark");

const theme = {
  fg: (_color, text) => text,
  bg: (_color, text) => text,
  bold: text => text,
};
const question = {
  id: "scope",
  prompt: "Which scope?",
  options: [
    { value: "small", label: "Small", description: "One focused change." },
    { value: "large", label: "Large", description: "Several related changes." },
  ],
};
function tool(api = {}) {
  const tools = [];
  questionnaire({ registerTool: definition => tools.push(definition), ...api });
  assert.deepEqual(tools.map(definition => definition.name), ["questionnaire"]);
  return tools[0];
}
/**
 * A TUI context with the surface the panel uses: the prompt box factory, its text and the theme.
 * The base prompt box renders `EDITOR <text>` between two rules and records the keys it gets.
 */
function fakeUi() {
  const base = () => ({
    getText: () => ui.editorText,
    setText(text) { ui.editorText = text; },
    render: width => ["─".repeat(width), `EDITOR ${ui.editorText}`, "─".repeat(width)],
    handleInput(data) { ui.typed.push(data); },
    invalidate() {},
  });
  const ui = {
    editorText: "",
    typed: [],
    theme,
    tui: { requestRender() {}, terminal: { rows: 40, columns: 80 } },
    factory: base,
    editor: base(),
    getEditorComponent: () => ui.factory,
    setEditorComponent(factory) {
      ui.factory = factory ?? base;
      ui.editor = ui.factory(ui.tui, {}, {});
    },
    getEditorText: () => ui.editorText,
    /** True while questions are open: the prompt box shows them, or the panel replaces it. */
    get open() {
      const lines = ui.editor.render(80);
      return !lines.some(line => line.includes("EDITOR")) || lines.length > 3;
    },
    /** True while the panel replaces the prompt box text and takes its keys. */
    get answering() { return !ui.editor.render(80).some(line => line.includes("EDITOR")); },
    render: (width = 80) => ui.editor.render(width),
    press(data) { ui.editor.handleInput(data); },
  };
  return ui;
}
async function interact(questions, run) {
  const ui = fakeUi();
  const pending = tool().execute("test", { questions, wait: true }, undefined, undefined, { mode: "tui", ui });
  assert.ok(ui.answering, "a call with an empty prompt box opens the panel");
  run({ handleInput: data => ui.press(data), render: width => ui.render(width), invalidate() {} });
  const result = await pending;
  assert.ok(!ui.open, "the panel closes with its last batch");
  assert.deepEqual(ui.render(20), ["─".repeat(20), "EDITOR ", "─".repeat(20)], "the prompt box is back unchanged");
  return result;
}

test("registers questionnaire with the example's question schema", () => {
  const definition = tool();
  assert.ok(definition.parameters.properties.questions);
  assert.equal(definition.executionMode, "sequential");
  assert.equal(definition.parameters.properties.wait.type, "boolean");
  assert.ok(definition.promptGuidelines.every(line => line.includes("questionnaire")));
  assert.equal(definition.parameters.properties.questions.items.properties.options.items.properties.label.type, "string");
});

test("Pi discovers questionnaire through the shared package manifest", async t => {
  const root = mkdtempSync(join(tmpdir(), "questionnaire-loader-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const loader = new DefaultResourceLoader({
    cwd: root,
    agentDir: root,
    settingsManager: SettingsManager.inMemory({
      packages: [{
        source: fileURLToPath(new URL("../../../", import.meta.url)),
        extensions: ["extensions/questionnaire/index.ts"],
        skills: ["skills/qna/SKILL.md"],
        prompts: ["prompts/qna.md"],
        themes: [],
      }],
    }),
  });
  await loader.reload();
  const { extensions, errors } = loader.getExtensions();
  assert.deepEqual(errors, []);
  assert.deepEqual(extensions.flatMap(extension => [...extension.tools.keys()]), ["questionnaire"]);
  assert.deepEqual(loader.getSkills().skills.map(skill => skill.name), ["qna"]);
  assert.deepEqual(loader.getPrompts().prompts.map(prompt => prompt.name), ["qna"]);
  assert.match(loader.getPrompts().prompts[0].content, /Read and follow the `qna` skill/);
  assert.match(expandPromptTemplate("/qna", loader.getPrompts().prompts), /User focus: all unanswered questions in that message/);
  assert.match(expandPromptTemplate('/qna "deployment choices"', loader.getPrompts().prompts), /User focus: deployment choices/);
});

test("single question uses a plain list and returns the selected value", async () => {
  const result = await interact([question], component => {
    const lines = component.render(80);
    assert.ok(lines.some(line => line.includes("One focused change.")));
    assert.ok(!lines.some(line => /extra context|Optional comment|Filter:/.test(line)));
    component.handleInput("\x1b[B");
    component.handleInput("\r");
  });
  assert.equal(result.details.cancelled, false);
  assert.equal(result.details.answers[0].value, "large");
  assert.match(result.content[0].text, /Large/);
});

test("Tab edits context beneath a choice and Enter returns both", async () => {
  const result = await interact([question], component => {
    component.handleInput("\x1b[B");
    component.handleInput("\t");
    const lines = component.render(80);
    const choice = lines.findIndex(line => line.includes("2. Large"));
    const context = lines.findIndex(line => line.includes("Context:"));
    const other = lines.findIndex(line => line.includes("Type something."));
    assert.ok(choice < context && context < other, lines.join("\n"));
    assert.doesNotMatch(lines.slice(choice + 1, other).join("\n"), /\(optional\)|[─━]/);
    component.handleInput("Only if the API stays stable");
    assert.ok(component.render(80).some(line => line.includes("Context: Only if the API stays stable")));
    component.handleInput("\r");
  });
  const answer = result.details.answers[0];
  assert.equal(answer.value, "large");
  assert.equal(answer.wasCustom, false);
  assert.equal(answer.index, 2);
  assert.equal(answer.context, "Only if the API stays stable");
  assert.match(result.content[0].text, /Large[\s\S]*Context: Only if the API stays stable/);
  const rendered = tool().renderResult(result, {}, theme).render(80).join("\n");
  assert.match(rendered, /Only if the API stays stable/);
});

test("context supports multiline text and narrow Unicode rendering", async () => {
  const result = await interact([question], component => {
    component.handleInput("\t");
    component.handleInput("選択の理由です".repeat(5));
    component.handleInput("\x1b[13;2u");
    component.handleInput("Another line");
    for (const width of [80, 24, 12]) {
      component.invalidate();
      const lines = component.render(width);
      for (const line of lines) assert.ok(visibleWidth(line) <= width, line);
      assert.doesNotMatch(lines.slice(1, -1).join("\n"), /[─━]/, "only the prompt box rules");
    }
    component.handleInput("\r");
  });
  assert.equal(result.details.answers[0].context, `${"選択の理由です".repeat(5)}\nAnother line`);
});

test("context is optional even when custom answers are disabled", async () => {
  const result = await interact([{ ...question, allowOther: false }], component => {
    component.handleInput("\t");
    component.handleInput("\r");
  });
  assert.equal(result.details.answers[0].value, "small");
  assert.equal(result.details.answers[0].context, undefined);
});

test("Tab and Escape return from context without losing the draft", async () => {
  for (const back of ["\t", "\x1b"]) {
    const result = await interact([question], component => {
      component.handleInput("\t");
      component.handleInput("Keep this note");
      component.handleInput(back);
      component.handleInput("\t");
      assert.match(component.render(80).join("\n"), /Keep this note/);
      component.handleInput("\r");
    });
    assert.equal(result.details.answers[0].context, "Keep this note");
  }
});

test("a context draft belongs to its choice, not the next choice", async () => {
  const result = await interact([question], component => {
    component.handleInput("\t");
    component.handleInput("Small scope only");
    component.handleInput("\t");
    component.handleInput("\x1b[B");
    component.handleInput("\r");
  });
  assert.equal(result.details.answers[0].value, "large");
  assert.equal(result.details.answers[0].context, undefined);
});

test("question pages use arrows and review retains context", async () => {
  const second = { ...question, id: "priority", label: "Priority", prompt: "Which priority?" };
  const result = await interact([question, second], component => {
    component.handleInput("\x1b[B");
    component.handleInput("\t");
    assert.match(component.render(80).join("\n"), /Which scope\?/);
    component.handleInput("Review this condition");
    component.handleInput("\r");
    assert.match(component.render(80).join("\n"), /Which priority\?/);
    component.handleInput("\x1b[D");
    assert.ok(component.render(80).some(line => line.includes("> 2. Large")));
    component.handleInput("\t");
    assert.match(component.render(80).join("\n"), /Review this condition/);
    component.handleInput("\r");
    component.handleInput("\r");
    assert.match(component.render(80).join("\n"), /Context: Review this condition/);
    component.handleInput("\r");
  });
  assert.equal(result.details.answers[0].context, "Review this condition");
  assert.equal(result.details.answers.length, 2);
});

test("questionnaire status and edit indicators use plain text; only the send tab is a check mark", async () => {
  const glyphs = /[✎■□←→↑↓•]/;
  const result = await interact([question, { ...question, id: "other" }], component => {
    assert.doesNotMatch(component.render(80).join("\n"), glyphs);
    assert.equal(stripVTControlCharacters(component.render(80)[1]).match(/✓/g)?.length, 1, "one send tab");
    component.handleInput("\r");
    component.handleInput("\x1b[B");
    component.handleInput("\x1b[B");
    component.handleInput("\r");
    assert.doesNotMatch(component.render(80).join("\n"), glyphs);
    component.handleInput("Custom");
    component.handleInput("\r");
    component.handleInput("\r");
  });
  assert.doesNotMatch(tool().renderResult(result, {}, theme).render(80).join("\n"), glyphs);
});

test("custom answers use the native editor", async () => {
  const result = await interact([question], component => {
    component.handleInput("\x1b[B");
    component.handleInput("\x1b[B");
    component.handleInput("\r");
    component.handleInput("A different scope");
    component.handleInput("\r");
  });
  assert.equal(result.details.answers[0].wasCustom, true);
  assert.equal(result.details.answers[0].value, "A different scope");
});

test("text-only questions use an empty options array", async () => {
  const result = await interact([{ ...question, options: [], allowOther: true }], component => {
    component.handleInput("\r");
    component.handleInput("The reason for my decision");
    component.handleInput("\r");
  });
  assert.equal(result.details.answers[0].value, "The reason for my decision");
});

test("a batch requires review before it submits", async () => {
  const result = await interact([question, { ...question, id: "priority", label: "Priority" }], component => {
    component.handleInput("\r");
    component.handleInput("\r");
    const send = stripVTControlCharacters(component.render(80).slice(1, -1).join("\n"));
    assert.match(send, /\( +Q1 +Priority +✓ +\)/, "the group sits in brackets and ends in its send tab");
    assert.match(send, /Q1: Small[\s\S]*Priority: Small/, "the send tab lists the group's answers");
    component.handleInput("\r");
  });
  assert.equal(result.details.answers.length, 2);
  assert.equal(result.details.cancelled, false);
});

test("Ctrl+C cancels without recording an answer", async () => {
  const result = await interact([question], component => component.handleInput("\x03"));
  assert.equal(result.details.cancelled, true);
  assert.deepEqual(result.details.answers, []);
});

test("renders Markdown before the choices and in the custom answer editor", async () => {
  const prompt = "## Scope\n\nUse **small** changes in `configuration.nix`.\n\n- Keep the existing layout.\n\n```diff\n-old\n+new\n```";
  const result = await interact([{ ...question, prompt }], component => {
    function checkPrompt() {
      const text = stripVTControlCharacters(component.render(80).join("\n"));
      assert.match(text, /^ Scope *$/m);
      assert.match(text, /Use small changes in configuration\.nix\./);
      assert.match(text, /- Keep the existing layout\./);
      assert.match(text, /-old *\n +\+new *\n[\s\S]*1\. Small/);
    }
    checkPrompt();
    const narrow = component.render(24);
    for (const line of narrow) assert.ok(visibleWidth(line) <= 24, line);
    assert.match(stripVTControlCharacters(narrow.join("\n")), /configuration\.nix/);
    component.handleInput("\x1b[B");
    component.handleInput("\x1b[B");
    component.handleInput("\r");
    checkPrompt();
    component.handleInput("Another option");
    component.handleInput("\r");
  });
  assert.equal(result.details.questions[0].prompt, prompt);
  assert.equal(result.details.answers[0].value, "Another option");
});

test("long Unicode prompts and descriptions fit a narrow terminal", async () => {
  await interact([{ ...question, prompt: "選択してください。".repeat(8) }], component => {
    for (const line of component.render(24)) assert.ok(visibleWidth(line) <= 24, line);
    component.handleInput("\x03");
  });
});

/** A non-blocking call: returns the tool result, the fake UI and the sent answer messages. */
async function ask(questions, { ui = fakeUi(), sent = [], definition } = {}) {
  definition ??= tool({ sendMessage: (message, options) => sent.push({ message, options }) });
  const result = await definition.execute("test", { questions }, undefined, undefined, { mode: "tui", ui });
  return { result, ui, sent, definition };
}

test("a call returns at once and the answer arrives later as a steering message", async () => {
  const { result, ui, sent } = await ask([question]);
  assert.equal(result.details.pending, true);
  assert.match(result.content[0].text, /arrives later as a message/);
  assert.ok(ui.answering, "the panel takes the keys");
  assert.deepEqual(sent, []);
  ui.press("\x1b[B");
  ui.press("\r");
  assert.ok(!ui.open);
  assert.ok(!ui.answering);
  assert.equal(sent.length, 1);
  assert.deepEqual(sent[0].options, { deliverAs: "steer", triggerTurn: true });
  assert.equal(sent[0].message.customType, "questionnaire-answer");
  assert.match(sent[0].message.content, /user selected: 2\. Large/);
  assert.equal(sent[0].message.details.answers[0].value, "large");
});

test("while the user types, the prompt box shows a badge and one line per question; Left opens them", async () => {
  const sent = [];
  const definition = tool({ sendMessage: message => sent.push(message) });
  const ui = fakeUi();
  ui.editorText = "draft";
  await ask([question], { ui, sent, definition });
  await ask([{ ...question, id: "priority", label: "Priority", prompt: "## Which priority?\n\nLong explanation." }], { ui, sent, definition });
  assert.ok(!ui.answering, "a typing user keeps the prompt box");
  const compact = ui.render(40).map(line => stripVTControlCharacters(line).trimEnd());
  assert.deepEqual(compact, [
    `─ 2 ◀ ${"─".repeat(34)}`,
    "EDITOR draft",
    "─".repeat(40),
    " 1. Q1: Which scope?",
    " 2. Priority: Which priority?",
  ]);
  for (const line of ui.render(40)) assert.ok(visibleWidth(line) <= 40, line);
  ui.press("\x1b[D");
  assert.ok(!ui.answering, "Left with text moves the cursor");
  ui.editorText = "";
  ui.press("\x1b[A");
  assert.ok(!ui.answering, "Up keeps the prompt history");
  assert.deepEqual(ui.typed, ["\x1b[D", "\x1b[A"], "the prompt box got both keys");
  ui.press("\x1b[D");
  assert.ok(ui.answering);
  const open = ui.render(80).map(line => stripVTControlCharacters(line));
  assert.equal(open[0], "─".repeat(80), "a plain rule, without badges, as in the jobs view");
  assert.equal(open.at(-1), "─".repeat(80));
  const inner = open.slice(1, -1).join("\n");
  assert.match(inner, /Which scope\?[\s\S]*1\. Small/);
  assert.doesNotMatch(inner, /EDITOR|─/, "the panel replaces the prompt box text and adds no rules");
  ui.press("\x1b");
  assert.ok(!ui.answering, "Escape returns to the prompt box");
  ui.press("\x1b[D");
  ui.press("\x1b[C");
  assert.match(ui.render(80).join("\n"), /Which priority\?/);
  ui.press("\x1b[D");
  assert.ok(ui.answering, "Left on a later page goes back one page");
  ui.press("\x1b[D");
  assert.ok(!ui.answering, "Left on the first page returns to the prompt box");
  assert.deepEqual(sent, []);
});

test("the prompt box stays wrapped once per session, so Pi keeps its prompt history", async () => {
  const handlers = new Map();
  const definition = tool({ on: (event, handler) => handlers.set(event, handler), sendMessage() {} });
  const ui = fakeUi();
  const swaps = [];
  const previous = ui.factory;
  const set = ui.setEditorComponent;
  ui.setEditorComponent = factory => { swaps.push(factory); set(factory); };
  handlers.get("session_start")({}, { mode: "tui", ui });
  assert.equal(swaps.length, 1);
  for (let i = 0; i < 2; i++) {
    await ask([question], { ui, definition });
    ui.press("\r");
  }
  assert.equal(swaps.length, 1, "questions do not rebuild the prompt box");
  handlers.get("session_shutdown")();
  assert.equal(swaps.length, 2, "shutdown restores the previous prompt box");
  assert.equal(swaps[1], previous);
});

test("the open panel shows plain rules, without the badges or status of other extensions", async () => {
  const ui = fakeUi();
  ui.factory = () => ({
    getText: () => ui.editorText,
    setText(text) { ui.editorText = text; },
    render: width => [`── ⠋ Working ${"─".repeat(width - 19)} ▶ 1 ─`, "EDITOR ", "─".repeat(width)],
    handleInput() {},
    invalidate() {},
  });
  await ask([question], { ui });
  const lines = ui.render(40).map(line => stripVTControlCharacters(line));
  assert.equal(lines[0], "─".repeat(40));
  assert.equal(lines.at(-1), "─".repeat(40));
  assert.doesNotMatch(lines.join("\n"), /▶|Working/);
});

test("the badge sits in spare rule cells and never covers text", () => {
  const style = text => `<${text}>`;
  assert.deepEqual(leftBorderBadge(["─".repeat(20), "x"], 20, "3 ◀", style), [`<─ 3 ◀ >${"─".repeat(14)}`, "x"]);
  const busy = "── ⠋ Working ───────";
  assert.deepEqual(leftBorderBadge([busy], 20, "3 ◀", style), [busy], "no room before the working status");
  assert.deepEqual(leftBorderBadge(["─".repeat(20)], 20, "", style), ["─".repeat(20)]);
  assert.equal(questionBadge(0), "");
  assert.equal(questionBadge(2), "2 ◀");
});

test("text fields have a label and no rules", async () => {
  const { ui } = await ask([question]);
  ui.press("\t");
  ui.press("note");
  const context = stripVTControlCharacters(ui.render(80).slice(1, -1).join("\n"));
  assert.match(context, /^ {5}Context: note/m);
  ui.press("\x1b");
  ui.press("\x1b[B");
  ui.press("\x1b[B");
  ui.press("\r");
  ui.press("free");
  const lines = ui.render(80).slice(1, -1).map(line => stripVTControlCharacters(line));
  const other = lines.findIndex(line => line.includes("3. Type something."));
  assert.match(lines[other + 1], /^ {5}Answer: free/);
  for (const text of [context, lines.join("\n")]) assert.doesNotMatch(text, /[─━]/);
});

test("Escape returns to the editor and keeps the question open; Down stops at the last choice", async () => {
  const { ui, sent } = await ask([question]);
  for (let i = 0; i < 4; i++) ui.press("\x1b[B");
  assert.ok(ui.answering);
  assert.ok(ui.render(80).some(line => line.includes("> 3. Type something.")));
  ui.press("\x1b");
  assert.ok(!ui.answering);
  assert.ok(ui.open);
  assert.deepEqual(sent, []);
});

test("Ctrl+C clears a text field first and cancels only when it is empty", async () => {
  for (const enter of [["\t"], ["\x1b[B", "\x1b[B", "\r"]]) {
    const { ui, sent } = await ask([question]);
    for (const key of enter) ui.press(key);
    ui.press("draft");
    ui.press("\x03");
    assert.deepEqual(sent, [], "the first Ctrl+C clears the text");
    assert.doesNotMatch(ui.render(80).join("\n"), /draft/);
    ui.press("\x03");
    assert.equal(sent.length, 1);
    assert.equal(sent[0].message.details.cancelled, true);
    assert.ok(!ui.open);
    assert.ok(!ui.answering);
  }
});

test("a later call adds pages to the open panel and each call gets its own answer", async () => {
  const sent = [];
  const definition = tool({ sendMessage: (message, options) => sent.push({ message, options }) });
  const ui = fakeUi();
  await ask([question], { ui, sent, definition });
  await ask([{ ...question, id: "priority", label: "Priority", prompt: "Which priority?" }], { ui, sent, definition });
  assert.match(ui.render(80).join("\n"), /Q1[\s\S]*Priority/);
  ui.press("\x1b[C");
  assert.match(ui.render(80).join("\n"), /Which priority\?/);
  ui.press("\r");
  assert.equal(sent.length, 1);
  assert.equal(sent[0].message.details.questions[0].id, "priority");
  assert.ok(ui.open, "the first call is still open");
  assert.match(ui.render(80).join("\n"), /Which scope\?/);
  ui.press("\r");
  assert.equal(sent.length, 2);
  assert.equal(sent[1].message.details.answers[0].value, "small");
  assert.ok(!ui.open);
});

test("Ctrl+C cancels only the batch of the current page", async () => {
  const sent = [];
  const definition = tool({ sendMessage: (message) => sent.push(message) });
  const ui = fakeUi();
  await ask([question], { ui, sent, definition });
  await ask([{ ...question, id: "priority" }], { ui, sent, definition });
  ui.press("\x03");
  assert.equal(sent.length, 1);
  assert.equal(sent[0].details.cancelled, true);
  assert.equal(sent[0].content, "User cancelled the questionnaire");
  assert.ok(ui.open);
});

test("an aborted blocking call cancels its batch", async () => {
  const ui = fakeUi();
  const controller = new AbortController();
  const pending = tool().execute("test", { questions: [question], wait: true }, controller.signal, undefined, { mode: "tui", ui });
  controller.abort();
  const result = await pending;
  assert.equal(result.details.cancelled, true);
  assert.ok(!ui.open);
});

test("the answer message renders as question and answer pairs", () => {
  let renderer;
  tool({ registerMessageRenderer: (type, value) => { assert.equal(type, "questionnaire-answer"); renderer = value; } });
  const details = { questions: [{ ...question, label: "Scope" }], answers: [{ id: "scope", value: "small", label: "Small", wasCustom: false, index: 1 }], cancelled: false };
  const text = renderer({ details }, { outputPad: 1 }, theme).render(80).join("\n");
  assert.match(text, /Which scope\?[\s\S]*Small/);
});

test("non-interactive mode does not open a prompt", async () => {
  const result = await tool().execute("test", { questions: [question] }, undefined, undefined, { mode: "json" });
  assert.match(result.content[0].text, /UI not available/);
  assert.equal(result.details.cancelled, true);
});

test("questionnaire rings the bell even with the end-of-turn bell off", async t => {
  const handlers = new Map();
  let definition;
  bell({
    on: (event, handler) => handlers.set(event, handler),
    registerTool: value => { definition = value; },
    appendEntry() {},
  });
  t.mock.method(process.stdout, "write", () => true);
  const previous = process.env.PI_BELL;
  delete process.env.PI_BELL;
  t.after(() => {
    if (previous === undefined) delete process.env.PI_BELL;
    else process.env.PI_BELL = previous;
  });
  await definition.execute("test", { action: "auto_off" }, undefined, undefined, { hasUI: true });
  handlers.get("agent_end")({}, { hasUI: true });
  assert.equal(process.stdout.write.mock.callCount(), 0);
  handlers.get("tool_call")({ toolName: "questionnaire", input: { questions: [question] } }, { hasUI: true });
  assert.equal(process.stdout.write.mock.callCount(), 1);
  assert.deepEqual(process.stdout.write.mock.calls[0].arguments, ["\x07"]);
  handlers.get("tool_call")({ toolName: "questionnaire", input: { questions: [], withdraw: ["scope"] } }, { hasUI: true });
  assert.equal(process.stdout.write.mock.callCount(), 1, "a withdraw call asks nothing and does not ring");
});

test("peer interaction detection counts questionnaire and historical answers", t => {
  const root = mkdtempSync(join(tmpdir(), "questionnaire-session-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, "bin"));
  mkdirSync(join(root, "sessions"));
  writeFileSync(join(root, "bin/hcom"), '#!/bin/sh\nprintf \'[{"name":"peer","session_id":"fixture"}]\\n\'\n', { mode: 0o755 });
  const script = fileURLToPath(new URL("../../../skills/hcom/scripts/user-touched.sh", import.meta.url));
  for (const [name, expected] of [["questionnaire", "yes"], ["ask_user", "yes"], ["bash", "no"]]) {
    const messages = [
      { type: "message", message: { role: "user", content: "Launch task" } },
      { type: "message", message: { role: "toolResult", toolName: name } },
    ];
    writeFileSync(join(root, "sessions/session_fixture.jsonl"), messages.map(value => JSON.stringify(value)).join("\n"));
    const result = spawnSync("bash", [script, "peer"], {
      encoding: "utf8",
      env: { ...process.env, PI_CODING_AGENT_DIR: root, PATH: `${join(root, "bin")}:${process.env.PATH}` },
    });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout.trim(), expected, name);
  }
});

test("an idle agent with open questions reports blocked to hcom after hcom's own settle write", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const saved = process.env.HCOM_INSTANCE_NAME;
  process.env.HCOM_INSTANCE_NAME = "fema";
  t.after(() => { if (saved === undefined) delete process.env.HCOM_INSTANCE_NAME; else process.env.HCOM_INSTANCE_NAME = saved; });
  const handlers = new Map();
  const calls = [];
  const definition = tool({
    on: (event, handler) => handlers.set(event, handler),
    sendMessage() {},
    exec: async (command, args) => { calls.push([command, ...args]); return { code: 0, stdout: "", stderr: "" }; },
  });
  const ui = fakeUi();
  let idle = true;
  const ctx = { isIdle: () => idle };
  handlers.get("agent_settled")({}, ctx);
  t.mock.timers.tick(BLOCKED_DELAY_MS);
  assert.deepEqual(calls, [], "no open questions, no status");
  await ask([question], { ui, definition });
  handlers.get("agent_settled")({}, ctx);
  t.mock.timers.tick(BLOCKED_DELAY_MS - 1);
  assert.deepEqual(calls, [], "waits for hcom's own listening write");
  t.mock.timers.tick(1);
  assert.deepEqual(calls, [["hcom", "pi-status", "--name", "fema", "--status", "blocked", "--context", "approval", "--detail", "question"]]);
  idle = false;
  handlers.get("agent_settled")({}, ctx);
  t.mock.timers.tick(BLOCKED_DELAY_MS);
  assert.equal(calls.length, 1, "a busy agent is not blocked");
  idle = true;
  handlers.get("agent_settled")({}, ctx);
  ui.press("\r");
  t.mock.timers.tick(BLOCKED_DELAY_MS);
  assert.equal(calls.length, 1, "an answered panel is not blocked");
});

test("withdraw takes back an open call by question id without an answer message", async () => {
  const sent = [];
  const definition = tool({ sendMessage: message => sent.push(message) });
  const ui = fakeUi();
  await ask([question], { ui, sent, definition });
  await ask([{ ...question, id: "priority", label: "Priority" }, { ...question, id: "owner", label: "Owner" }], { ui, sent, definition });
  const result = await definition.execute("w", { questions: [], withdraw: ["owner", "gone"] }, undefined, undefined, { mode: "tui", ui });
  assert.deepEqual(result.details.withdrawn, ["priority", "owner"], "the whole call goes");
  assert.match(result.content[0].text, /Withdrew priority, owner\. No answer will arrive for them\./);
  assert.match(result.content[0].text, /Not open: gone/);
  assert.deepEqual(sent, [], "a withdrawn call sends no message, so it cannot start a turn");
  assert.ok(ui.open, "the other call stays");
  assert.doesNotMatch(ui.render(80).join("\n"), /Priority|Owner/);
  await definition.execute("w", { questions: [], withdraw: ["scope"] }, undefined, undefined, { mode: "tui", ui });
  assert.ok(!ui.open);
  assert.deepEqual(sent, []);
});

test("the panel shows no key guide", async () => {
  const { ui } = await ask([question, { ...question, id: "two" }]);
  for (const keys of [[], ["\t"], ["\x1b", "\x1b[B", "\x1b[B", "\r"]]) {
    for (const key of keys) ui.press(key);
    assert.doesNotMatch(ui.render(80).join("\n"), /Enter|Esc|Ctrl\+C|Left\/Right|Up\/Down/);
  }
});

test("a one-question call answers at once beside a group that waits for its send tab", async () => {
  const sent = [];
  const definition = tool({ sendMessage: message => sent.push(message) });
  const ui = fakeUi();
  await ask([{ ...question, id: "a", label: "A" }, { ...question, id: "b", label: "B" }], { ui, sent, definition });
  await ask([{ ...question, id: "solo", label: "Solo" }], { ui, sent, definition });
  const bar = stripVTControlCharacters(ui.render(80)[1]);
  assert.match(bar, /^ *\( +A +B +✓ +\) +Solo *$/, "Solo stands outside the brackets, without a send tab");
  ui.press("\r");
  assert.deepEqual(sent, [], "page A is answered, its group waits for its send tab");
  ui.press("\x1b[C");
  ui.press("\x1b[C");
  ui.press("\r");
  assert.equal(sent.length, 1, "the one-question call answers at once");
  assert.deepEqual(sent[0].details.questions.map(q => q.id), ["solo"]);
  const review = stripVTControlCharacters(ui.render(80).join("\n"));
  assert.match(review, /A: Small/, "after Solo settles, its place goes to the send tab before it");
  assert.match(review, /Unanswered: B/);
  ui.press("\r");
  assert.equal(sent.length, 1, "Enter on the send tab of an incomplete group does nothing");
  ui.press("\x1b[D");
  ui.press("\r");
  ui.press("\r");
  assert.equal(sent.length, 2);
  assert.deepEqual(sent[1].details.answers.map(a => a.id), ["a", "b"], "one message with both answers");
  assert.ok(!ui.open);
});

test("each group has its own send tab: Enter and Ctrl+C affect only that group", async () => {
  const sent = [];
  const definition = tool({ sendMessage: message => sent.push(message) });
  const ui = fakeUi();
  await ask([{ ...question, id: "a", label: "A" }, { ...question, id: "b", label: "B" }], { ui, sent, definition });
  await ask([{ ...question, id: "c", label: "C" }, { ...question, id: "d", label: "D" }], { ui, sent, definition });
  assert.match(stripVTControlCharacters(ui.render(80)[1]), /^ *\( +A +B +✓ +\) *\( +C +D +✓ +\) *$/);
  for (let i = 0; i < 2; i++) ui.press("\r");
  ui.press("\x1b[C");
  ui.press("\r");
  ui.press("\r");
  assert.equal(sent.length, 0, "answering C and D sends nothing yet");
  ui.press("\x03");
  assert.equal(sent.length, 1);
  assert.equal(sent[0].details.cancelled, true);
  assert.deepEqual(sent[0].details.questions.map(q => q.id), ["c", "d"], "Ctrl+C on the second send tab cancels only that group");
  assert.match(stripVTControlCharacters(ui.render(80).join("\n")), /A: Small[\s\S]*B: Small/, "the first group stays, on its send tab");
  ui.press("\r");
  assert.equal(sent.length, 2);
  assert.deepEqual(sent[1].details.answers.map(a => a.id), ["a", "b"]);
  assert.ok(!ui.open);
});
