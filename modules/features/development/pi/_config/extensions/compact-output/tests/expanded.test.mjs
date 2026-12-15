import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import {
  AGENT_DIR,
  createPi,
  host,
  loadExtension,
  makeTool,
  makeUi,
  runTests,
  strip,
  test,
  THEME,
  toolResult,
  tree,
  tui,
} from "./harness.mjs";

const install = await loadExtension();
const runtime = createPi();
install(runtime.api);
const ui = makeUi({ theme: THEME });
const cwd = "/tmp";
const background = THEME.bg("toolPendingBg", "x").split("x")[0];
const greenBackground = THEME.bg("toolSuccessBg", "x").split("x")[0];
const redBackground = THEME.bg("toolErrorBg", "x").split("x")[0];

async function expanded(name, args, result) {
  await runtime.emit("session_start", {}, { ui });
  await runtime.emit("before_agent_start", {}, { ui });
  const definitions = {
    read: host.createReadToolDefinition(cwd),
    bash: host.createBashToolDefinition(cwd),
    edit: host.createEditToolDefinition(cwd),
  };
  const tool = makeTool(ui, {
    cwd,
    resolvers: runtime.resolvers,
    native: definitions[name],
  });
  const call = tool(name, `expanded-${name}`, args);
  call.markExecutionStarted();
  call.updateResult(result);
  call.setExpanded(true);
  const box = tree();
  box.add(call);
  return Object.assign(box, { call });
}

function assertNeutralPanel(box) {
  const rows = box.container.render(80);
  assert.equal(rows[0], "", "the gap above the panel stays unpainted");
  assert.ok(rows.length > 1);
  for (const row of rows.slice(1)) {
    assert.ok(
      row.includes(background),
      "each expanded row has the neutral background",
    );
    assert.ok(
      !row.includes(greenBackground),
      "the panel does not use a success background",
    );
    assert.ok(
      !row.includes(redBackground),
      "the panel does not use an error background",
    );
    assert.equal(
      tui.visibleWidth(row),
      80,
      "the panel fills the available width",
    );
  }
}

test("expanded read output has a neutral panel", async () => {
  const box = await expanded("read", { path: "/tmp/demo.txt" }, toolResult());
  assertNeutralPanel(box);
});

test("expanded shell output has the same neutral panel", async () => {
  const box = await expanded("bash", { command: "printf demo" }, toolResult());
  assertNeutralPanel(box);
});

test("expanded edit output uses a neutral panel but keeps diff colors", async () => {
  const box = await expanded(
    "edit",
    { path: "/tmp/demo.txt" },
    toolResult({ details: { diff: "-1 old\n+1 new", firstChangedLine: 1 } }),
  );
  assertNeutralPanel(box);
  const raw = box.container.render(80).join("\n");
  assert.match(strip(raw), /old/);
  assert.match(strip(raw), /new/);
  assert.ok(raw.includes(THEME.fg("toolDiffAdded", "x").split("x")[0]));
  assert.ok(raw.includes(THEME.fg("toolDiffRemoved", "x").split("x")[0]));
});

test("failed edit output keeps error text without a red panel", async () => {
  const box = await expanded(
    "edit",
    { path: "/tmp/demo.txt" },
    toolResult({
      isError: true,
      content: [{ type: "text", text: "Edit failed" }],
    }),
  );
  assertNeutralPanel(box);
  assert.match(box.text(), /Edit failed/);
});

test("expanded panels fit narrow terminals and disappear when collapsed", async () => {
  const box = await expanded(
    "edit",
    { path: "/tmp/demo.txt" },
    toolResult({ details: { diff: "-1 old\n+1 new", firstChangedLine: 1 } }),
  );
  for (const width of [0, 1, 2, 3, 10, 80]) {
    for (const row of box.container.render(width))
      assert.ok(tui.visibleWidth(row) <= width);
  }
  box.call.setExpanded(false);
  for (const row of box.container.render(80))
    assert.ok(!row.includes(background));
});

test("questionnaire pairs each prompt with its answer with tools collapsed or expanded", async () => {
  const loader = new host.DefaultResourceLoader({
    cwd,
    agentDir: AGENT_DIR,
    settingsManager: host.SettingsManager.inMemory(),
    additionalExtensionPaths: [
      fileURLToPath(new URL("../../questionnaire/index.ts", import.meta.url)),
    ],
  });
  await loader.reload();
  const { extensions, errors } = loader.getExtensions();
  assert.deepEqual(errors, []);
  const native = extensions[0].tools.get("questionnaire").definition;
  const questions = [
    { id: "scope", prompt: "Which **scope**?", options: [] },
    { id: "timing", prompt: "When should I check it?", options: [] },
  ];
  const answer = {
    id: "scope",
    wasCustom: true,
    label: "Check **the checkout**.",
    context: "Use a new window.",
  };
  await runtime.emit("session_start", {}, { ui });
  await runtime.emit("before_agent_start", {}, { ui });
  const call = makeTool(ui, { cwd, resolvers: runtime.resolvers, native })(
    "questionnaire",
    "questionnaire-reply",
    { questions },
  );
  call.markExecutionStarted();
  call.updateResult(
    toolResult({
      details: {
        questions,
        answers: [{ id: "timing", label: "Now." }, answer],
        cancelled: false,
      },
    }),
  );
  const bash = makeTool(ui, { cwd, resolvers: runtime.resolvers })(
    "bash",
    "after-questionnaire",
    { command: "git status" },
  );
  bash.markExecutionStarted();
  bash.updateResult(toolResult());
  await runtime.emit("agent_before_settle", {}, { ui });

  const userBackground = THEME.bg("userMessageBg", "x").split("x")[0];
  for (const expanded of [false, true]) {
    call.setExpanded(expanded);
    const rows = call.render(80);
    const answerRows = rows.filter((row) =>
      strip(row).includes("Check the checkout."),
    );
    assert.equal(answerRows.length, 1);
    assert.ok(answerRows[0].includes(userBackground));
    assert.match(
      strip(rows.join("\n")),
      /Question\s+Which scope\?[\s\S]*Check the checkout\.[\s\S]*Use a new window\.[\s\S]*Question\s+When should I check it\?[\s\S]*Now\./,
    );
    assert.ok(!rows.find((row) => strip(row).includes("Which scope?")).includes(userBackground));
  }
});

await runTests("expanded");
