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
import questionnaire from "../index.ts";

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
/** A TUI context with the question panel's surface: widgets, focus, raw input and the editor text. */
function fakeUi() {
  const editor = { getText: () => ui.editorText };
  const ui = {
    editorText: "",
    widget: undefined,
    listeners: new Set(),
    focused: editor,
    editor,
    tui: {
      requestRender() {},
      terminal: { rows: 40, columns: 80 },
      getFocusedComponent: () => ui.focused,
      setFocus(component) {
        if (ui.focused && "focused" in ui.focused) ui.focused.focused = false;
        ui.focused = component;
        if (component && "focused" in component) component.focused = true;
      },
    },
    setWidget(_key, factory) { ui.widget = factory ? factory(ui.tui, theme) : undefined; },
    onTerminalInput(handler) { ui.listeners.add(handler); return () => ui.listeners.delete(handler); },
    getEditorText: () => ui.editorText,
    /** Sends a key the way the terminal does: raw listeners first, then the focused component. */
    press(data) {
      for (const listener of ui.listeners) if (listener(data)?.consume) return;
      ui.focused?.handleInput?.(data);
    },
  };
  return ui;
}
async function interact(questions, run) {
  const ui = fakeUi();
  const pending = tool().execute("test", { questions, wait: true }, undefined, undefined, { mode: "tui", ui });
  assert.equal(ui.focused, ui.widget, "a blocking call focuses the panel");
  run(ui.widget);
  const result = await pending;
  assert.equal(ui.widget, undefined, "the panel closes with its last batch");
  assert.equal(ui.focused, ui.editor, "focus returns to the editor");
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
      assert.doesNotMatch(lines.join("\n"), /[─━]/);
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

test("questionnaire status and edit indicators use plain text", async () => {
  const glyphs = /[✎■□✓←→↑↓•]/;
  const result = await interact([question, { ...question, id: "other" }], component => {
    assert.doesNotMatch(component.render(80).join("\n"), glyphs);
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
    assert.ok(component.render(80).some(line => line.includes("Ready to submit")));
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
  assert.equal(ui.focused, ui.widget, "the panel takes focus");
  assert.deepEqual(sent, []);
  ui.press("\x1b[B");
  ui.press("\r");
  assert.equal(ui.widget, undefined);
  assert.equal(ui.focused, ui.editor);
  assert.equal(sent.length, 1);
  assert.deepEqual(sent[0].options, { deliverAs: "steer", triggerTurn: true });
  assert.equal(sent[0].message.customType, "questionnaire-answer");
  assert.match(sent[0].message.content, /user selected: 2\. Large/);
  assert.equal(sent[0].message.details.answers[0].value, "large");
});

test("without focus the panel shows one line per question; Left enters it only from an empty editor", async () => {
  const sent = [];
  const definition = tool({ sendMessage: message => sent.push(message) });
  const ui = fakeUi();
  ui.editorText = "draft";
  await ask([question], { ui, sent, definition });
  await ask([{ ...question, id: "priority", label: "Priority", prompt: "## Which priority?\n\nLong explanation." }], { ui, sent, definition });
  assert.equal(ui.focused, ui.editor, "a typing user keeps the editor");
  const compact = ui.widget.render(40).map(line => stripVTControlCharacters(line));
  assert.deepEqual(compact.map(line => line.trimEnd()), [" [?] Q1 Which scope?", " [?] Priority Which priority?", " Left in an empty editor answers"]);
  for (const line of compact) assert.ok(visibleWidth(line) <= 40, line);
  ui.press("\x1b[D");
  assert.equal(ui.focused, ui.editor);
  ui.press("\x1b[A");
  ui.editorText = "";
  ui.press("\x1b[A");
  assert.equal(ui.focused, ui.editor, "Up keeps the prompt history");
  ui.press("\x1b[D");
  assert.equal(ui.focused, ui.widget);
  assert.match(ui.widget.render(80).join("\n"), /Which scope\?[\s\S]*1\. Small/);
  ui.press("\x1b");
  assert.equal(ui.widget.render(80).length, 3, "Escape shrinks the panel again");
  ui.press("\x1b[D");
  ui.press("\x1b[C");
  assert.match(ui.widget.render(80).join("\n"), /Which priority\?/);
  ui.press("\x1b[D");
  assert.equal(ui.focused, ui.widget, "Left on a later page goes back one page");
  ui.press("\x1b[D");
  assert.equal(ui.focused, ui.editor, "Left on the first page returns to the editor");
  assert.deepEqual(sent, []);
});

test("text fields have a label and no rules", async () => {
  const { ui } = await ask([question]);
  ui.press("\t");
  ui.press("note");
  const context = stripVTControlCharacters(ui.widget.render(80).join("\n"));
  assert.match(context, /^ {5}Context: note/m);
  ui.press("\x1b");
  ui.press("\x1b[B");
  ui.press("\x1b[B");
  ui.press("\r");
  ui.press("free");
  const lines = ui.widget.render(80).map(line => stripVTControlCharacters(line));
  const other = lines.findIndex(line => line.includes("3. Type something."));
  assert.match(lines[other + 1], /^ {5}Answer: free/);
  for (const text of [context, lines.join("\n")]) assert.doesNotMatch(text, /[─━]/);
});

test("Escape returns to the editor and keeps the question open; Down stops at the last choice", async () => {
  const { ui, sent } = await ask([question]);
  for (let i = 0; i < 4; i++) ui.press("\x1b[B");
  assert.equal(ui.focused, ui.widget);
  assert.ok(ui.widget.render(80).some(line => line.includes("> 3. Type something.")));
  ui.press("\x1b");
  assert.equal(ui.focused, ui.editor);
  assert.ok(ui.widget);
  assert.deepEqual(sent, []);
});

test("Ctrl+C clears a text field first and cancels only when it is empty", async () => {
  for (const enter of [["\t"], ["\x1b[B", "\x1b[B", "\r"]]) {
    const { ui, sent } = await ask([question]);
    for (const key of enter) ui.press(key);
    ui.press("draft");
    ui.press("\x03");
    assert.deepEqual(sent, [], "the first Ctrl+C clears the text");
    assert.doesNotMatch(ui.widget.render(80).join("\n"), /draft/);
    ui.press("\x03");
    assert.equal(sent.length, 1);
    assert.equal(sent[0].message.details.cancelled, true);
    assert.equal(ui.widget, undefined);
    assert.equal(ui.focused, ui.editor);
  }
});

test("a later call adds pages to the open panel and each call gets its own answer", async () => {
  const sent = [];
  const definition = tool({ sendMessage: (message, options) => sent.push({ message, options }) });
  const ui = fakeUi();
  await ask([question], { ui, sent, definition });
  const panel = ui.widget;
  await ask([{ ...question, id: "priority", label: "Priority", prompt: "Which priority?" }], { ui, sent, definition });
  assert.equal(ui.widget, panel, "one panel for both calls");
  assert.match(panel.render(80).join("\n"), /Q1[\s\S]*Priority/);
  ui.press("\x1b[C");
  assert.match(panel.render(80).join("\n"), /Which priority\?/);
  ui.press("\r");
  assert.equal(sent.length, 1);
  assert.equal(sent[0].message.details.questions[0].id, "priority");
  assert.ok(ui.widget, "the first call is still open");
  assert.match(panel.render(80).join("\n"), /Which scope\?/);
  ui.press("\r");
  assert.equal(sent.length, 2);
  assert.equal(sent[1].message.details.answers[0].value, "small");
  assert.equal(ui.widget, undefined);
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
  assert.ok(ui.widget);
});

test("an aborted blocking call cancels its batch", async () => {
  const ui = fakeUi();
  const controller = new AbortController();
  const pending = tool().execute("test", { questions: [question], wait: true }, controller.signal, undefined, { mode: "tui", ui });
  controller.abort();
  const result = await pending;
  assert.equal(result.details.cancelled, true);
  assert.equal(ui.widget, undefined);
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
  handlers.get("tool_call")({ toolName: "questionnaire" }, { hasUI: true });
  assert.equal(process.stdout.write.mock.callCount(), 1);
  assert.deepEqual(process.stdout.write.mock.calls[0].arguments, ["\x07"]);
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
