import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, writeFile, rm, symlink, copyFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterEach, test } from "node:test";
import { SessionManager, initTheme } from "@earendil-works/pi-coding-agent";
import { compositeTuiLine, visibleWidth } from "@earendil-works/pi-tui";
import extension from "../index.ts";
import { model } from "./provider.ts";

const { KeybindingsManager } = await import(pathToFileURL(path.join(process.env.PI_PACKAGE_ROOT, "dist/core/keybindings.js")));
const here = path.dirname(fileURLToPath(import.meta.url));
const cleanups = [];
afterEach(async () => { while (cleanups.length) await cleanups.pop()(); });

async function harness(extraExtensions = []) {
  const root = await mkdtemp(path.join(tmpdir(), "local-subagents-test-"));
  cleanups.push(() => rm(root, { recursive: true, force: true }));
  const agentDir = path.join(root, "profile");
  await mkdir(agentDir);
  await writeFile(path.join(root, "package.json"), '{"type":"module"}');
  if (extraExtensions.length && process.env.PI_TELEMETRY_PLUGIN) {
    const original = process.env.PI_TELEMETRY_PLUGIN;
    const copy = path.join(root, "telemetry.ts");
    await copyFile(original, copy);
    process.env.PI_TELEMETRY_PLUGIN = copy;
    cleanups.push(() => { process.env.PI_TELEMETRY_PLUGIN = original; });
  }
  await writeFile(path.join(root, "sample.txt"), "fixture file content\n");
  const previous = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = agentDir;
  cleanups.push(() => { if (previous === undefined) delete process.env.PI_CODING_AGENT_DIR; else process.env.PI_CODING_AGENT_DIR = previous; });
  const bindings = JSON.parse(await readFile(path.join(here, "../../../keybindings.json"), "utf8"));
  const state = { held: new Map(), turns: [], requests: [], toolsets: [], keybindings: new KeybindingsManager(bindings) };
  globalThis[Symbol.for("local-subagent-tests")] = state;
  const tools = new Map(), handlers = new Map(), notifications = [], entries = [], widgets = new Map();
  const settings = {
    packages: [], extensions: [path.join(here, "provider.ts"), ...extraExtensions],
    compaction: { enabled: false }, retry: { enabled: false },
    defaultProvider: model.provider, defaultModel: model.id,
  };
  const sessionManager = SessionManager.create(root, path.join(root, "parent-sessions"));
  const context = { cwd: root, hasUI: true, model, sessionManager, isProjectTrusted: () => true, isIdle: () => state.busy !== true,
    modelRegistry: {
      getAvailable: () => [],
      find: (provider, id) => provider === model.provider ? [model, { ...model, id: "worker-two" }, { ...model, id: "no-auth" }].find(model => model.id === id) : undefined,
      getApiKeyAndHeaders: async model => ({ ok: model.id !== "no-auth" }),
    },
    ui: {
      setWidget: (key, value) => value === undefined ? widgets.delete(key) : widgets.set(key, value),
      onTerminalInput: handler => { state.key = handler; return () => { state.key = undefined; }; },
      getEditorText: () => state.editorText ?? "", notify: text => { throw new Error(text); },
      custom: factory => new Promise(resolve => {
        const done = () => { state.view?.dispose(); state.view = undefined; resolve(); };
        state.view = factory(state.tui, { fg: (_color, text) => text }, state.keybindings, done);
      }),
    } };
  const api = {
    registerTool: tool => tools.set(tool.name, tool),
    on: (name, handler) => { const list = handlers.get(name) ?? []; list.push(handler); handlers.set(name, list); },
    getSettings: () => settings, getThinkingLevel: () => "off",
    appendEntry: (customType, data) => entries.push({ type: "custom", customType, data }),
    sendMessage: message => notifications.push(message),
  };
  sessionManager.getBranch = () => entries;
  extension(api);
  const emit = async (name, event = {}) => { for (const handler of handlers.get(name) ?? []) await handler(event, context); };
  await emit("session_start");
  cleanups.push(() => emit("session_shutdown", { reason: "quit" }));
  const call = (name, args) => tools.get(name).execute("parent-tool", args, undefined, undefined, context);
  const start = async (prompt, args = {}) => {
    const result = await call("Agent", { prompt, description: "Fixture task", ...args });
    return { id: result.details.id, result };
  };
  const finish = id => call("get_subagent_result", { agent_id: id, wait: true });
  return { root, context, api, tools, settings, start, call, finish, state, notifications, entries, widgets, emit };
}

test("fresh SDK child inherits the current model and reads the live checkout", async () => {
  const h = await harness();
  const { id, result: started } = await h.start("read", { subagent_type: "Explore" });
  assert.equal(started.details.status, "running");
  const result = await h.finish(id);
  assert.equal(result.details.status, "completed");
  assert.match(result.content[0].text, /fixture file content/);
  assert.equal(result.details.model, "worker-fixture/worker");
  assert.equal(result.details.tokens, 52);
  for (const name of ["write", "edit"]) assert.ok(!h.state.toolsets[0].includes(name), name);
  assert.equal(result.usage, undefined);
  assert.equal(h.notifications.length, 0, "waiting must not also wake the parent");
  const child = SessionManager.open(result.details.sessionFile);
  assert.equal(child.getHeader().parentSession, h.context.sessionManager.getSessionFile());
  assert.equal(child.getHeader().cwd, h.root);
});

test("children preserve the parent's project-trust decision", async () => {
  const h = await harness();
  const directory = path.join(h.root, ".pi/extensions");
  await mkdir(directory, { recursive: true });
  await writeFile(path.join(directory, "trust-check.ts"), 'export default function () { globalThis[Symbol.for("local-subagent-tests")].untrustedLoaded = true; }');
  h.context.isProjectTrusted = () => false;
  const first = await h.start("untrusted", { run_in_background: false });
  assert.equal(first.result.details.status, "completed");
  assert.equal(h.state.untrustedLoaded, undefined);
  h.context.isProjectTrusted = () => true;
  await h.start("trusted", { run_in_background: false });
  assert.equal(h.state.untrustedLoaded, true);
});

test("explicit models use exact IDs and request-time auth even with an empty availability snapshot", async () => {
  const h = await harness();
  const selected = await h.start("selected model", { model: "worker-fixture/worker-two", run_in_background: false });
  assert.equal(selected.result.details.model, "worker-fixture/worker-two");
  assert.equal(h.state.requests.at(-1).model, "worker-two");
  assert.equal(h.context.model.id, "worker");
  const calls = h.state.requests.length;
  for (const id of ["worker-two", "unknown/worker", "worker-fixture/missing", "worker-fixture/no-auth", ""]) {
    assert.equal((await h.call("Agent", { prompt: "no call", description: "invalid model", model: id })).isError, true);
  }
  assert.equal(h.state.requests.length, calls);
});

test("resume retains conversation, session identity, and Explore scope across reload", async () => {
  const h = await harness();
  const first = await h.start("original assignment", { subagent_type: "Explore", model: "worker-fixture/worker-two", run_in_background: false });
  const firstSession = SessionManager.open(first.result.details.sessionFile);
  await h.emit("session_start");
  const resumed = await h.call("resume_subagent", { agent_id: first.id, message: "follow-up question", run_in_background: false });
  assert.equal(resumed.details.id, first.id);
  assert.equal(resumed.details.sessionFile, first.result.details.sessionFile);
  assert.equal(resumed.details.model, "worker-fixture/worker", "resume defaults to the current parent model");
  assert.equal(resumed.details.status, "completed");
  assert.equal(resumed.details.tokens, 26, "run counters must not count old assistant messages again");
  assert.equal(resumed.usage, undefined);
  const users = h.state.requests.at(-1).messages.filter(message => message.role === "user");
  assert.deepEqual(users.map(message => typeof message.content === "string" ? message.content : message.content.filter(block => block.type === "text").map(block => block.text).join("\n")), ["original assignment", "follow-up question"]);
  assert.equal(SessionManager.open(resumed.details.sessionFile).getSessionId(), firstSession.getSessionId());
  assert.equal(SessionManager.open(resumed.details.sessionFile).getHeader().parentSession, h.context.sessionManager.getSessionFile());
  for (const tools of h.state.toolsets) for (const name of ["write", "edit", "Agent", "resume_subagent"]) assert.ok(!tools.includes(name), name);
  const again = await h.call("resume_subagent", { agent_id: first.id, message: "another follow-up", model: "worker-fixture/worker-two", run_in_background: false });
  assert.equal(again.details.model, "worker-fixture/worker-two");
  assert.equal(again.details.tokens, 26);
  assert.equal(h.state.requests.at(-1).messages.filter(message => message.role === "user").length, 3);
});

test("resume rejects running, missing, legacy, and cross-profile sessions without model calls", async () => {
  const h = await harness();
  assert.equal((await h.call("resume_subagent", { agent_id: "missing", message: "no call" })).isError, true);
  const ready = new Promise(resolve => { h.state.started = resolve; });
  const running = await h.start("hold:resume-busy");
  await ready;
  const calls = h.state.requests.length;
  assert.equal((await h.call("resume_subagent", { agent_id: running.id, message: "no call" })).isError, true);
  assert.equal(h.state.requests.length, calls);
  await h.call("cancel_subagent", { agent_id: running.id });
  const saved = await h.start("saved", { run_in_background: false });
  const snapshot = h.entries.at(-1).data;
  const original = { ...snapshot };
  delete snapshot.subagentType;
  await h.emit("session_start");
  assert.equal((await h.call("resume_subagent", { agent_id: saved.id, message: "no scope" })).isError, true);
  Object.assign(snapshot, original, { sessionFile: path.join(h.root, "sample.txt") });
  await h.emit("session_start");
  assert.equal((await h.call("resume_subagent", { agent_id: saved.id, message: "other profile" })).isError, true);
  Object.assign(snapshot, original);
  await rm(snapshot.sessionFile);
  await h.emit("session_start");
  const before = h.state.requests.length;
  assert.equal((await h.call("resume_subagent", { agent_id: saved.id, message: "missing file" })).isError, true);
  assert.equal(h.state.requests.length, before);
});

test("resumed background jobs support steering and cancellation", async () => {
  const h = await harness();
  const first = await h.start("saved", { run_in_background: false });
  const ready = new Promise(resolve => { h.state.started = resolve; });
  const resumed = await h.call("resume_subagent", { agent_id: first.id, message: "hold:resumed" });
  assert.equal(resumed.details.status, "running");
  await ready;
  await h.call("steer_subagent", { agent_id: first.id, message: "queued follow-up" });
  const stopped = await h.call("cancel_subagent", { agent_id: first.id });
  assert.equal(stopped.details.status, "cancelled");
  assert.equal(h.notifications.length, 0);
  const recovered = await h.call("resume_subagent", { agent_id: first.id, message: "finish normally", run_in_background: false });
  assert.equal(recovered.details.status, "completed");
});

test("only one concurrent resume can start, and turn limits reset between runs", async () => {
  const h = await harness();
  const first = await h.start("saved", { run_in_background: false });
  const ready = new Promise(resolve => { h.state.started = resolve; });
  const attempts = await Promise.all([1, 2].map(() => h.call("resume_subagent", { agent_id: first.id, message: "hold:resume-race" })));
  assert.equal(attempts.filter(result => result.isError).length, 1);
  await ready;
  await h.call("cancel_subagent", { agent_id: first.id });
  const before = h.state.requests.length;
  const limited = await h.call("resume_subagent", { agent_id: first.id, message: "loop", max_turns: 2, run_in_background: false });
  assert.equal(limited.details.status, "error");
  assert.equal(h.state.requests.length - before, 2);
  const again = await h.call("resume_subagent", { agent_id: first.id, message: "loop", max_turns: 2, run_in_background: false });
  assert.equal(again.details.status, "error");
  assert.equal(h.state.requests.length - before, 4, "the prior turn limit must not carry into the next run");
  assert.equal((await h.call("resume_subagent", { agent_id: first.id, message: "recovered", run_in_background: false })).details.status, "completed");
});

test("session changes during model authentication prevent stale launches and resumes", async () => {
  for (const resume of [false, true]) {
    const h = await harness();
    const first = resume ? await h.start("saved", { run_in_background: false }) : undefined;
    let authenticated, started;
    const ready = new Promise(resolve => { started = resolve; });
    h.context.modelRegistry.getApiKeyAndHeaders = () => new Promise(resolve => { authenticated = resolve; started(); });
    const calls = h.state.requests.length;
    const pending = resume
      ? h.call("resume_subagent", { agent_id: first.id, message: "do not run", model: "worker-fixture/worker-two" })
      : h.call("Agent", { prompt: "do not run", description: "stale launch", model: "worker-fixture/worker-two" });
    await ready;
    await h.emit("session_before_tree"); await h.emit("session_tree");
    authenticated({ ok: true });
    assert.equal((await pending).isError, true);
    assert.equal(h.state.requests.length, calls);
  }
});

test("an open viewer refreshes after its completed child is resumed", async () => {
  initTheme("dark");
  const h = await harness();
  const first = await h.start("initial", { run_in_background: false });
  h.state.tui = { terminal: { rows: 40, columns: 120 }, requestRender() {}, hasOverlay: () => false,
    focusedComponent: { getText() {}, setText() {} } };
  h.widgets.get("subagents")(h.state.tui, { fg: (_color, text) => text }).render(120);
  h.state.key("\u001b[B"); h.state.key("\r");
  const viewer = h.state.view;
  assert.match(viewer.render(120).join("\n"), /Result: initial/);
  await h.call("resume_subagent", { agent_id: first.id, message: "continued", run_in_background: false });
  assert.equal(h.state.view, viewer);
  assert.match(viewer.render(120).join("\n"), /Result: continued/);
  viewer.handleInput("\u001b");
});

test("resuming and viewing a saved child uses the selected root branch's child history", async () => {
  initTheme("dark");
  const h = await harness();
  const first = await h.start("shared assignment", { run_in_background: false });
  const base = structuredClone(h.entries);
  await h.call("resume_subagent", { agent_id: first.id, message: "branch A", run_in_background: false });
  const branchA = structuredClone(h.entries);
  h.entries.splice(0, h.entries.length, ...base);
  await h.emit("session_start");
  await h.call("resume_subagent", { agent_id: first.id, message: "branch B", run_in_background: false });
  const input = JSON.stringify(h.state.requests.at(-1).messages.filter(message => message.role === "user"));
  assert.match(input, /shared assignment/);
  assert.match(input, /branch B/);
  assert.doesNotMatch(input, /branch A/, "another root branch's follow-up must not enter the resumed context");
  h.entries.splice(0, h.entries.length, ...branchA);
  await h.emit("session_start");
  const resumed = await h.call("resume_subagent", { agent_id: first.id, message: "branch A continues", run_in_background: false });
  assert.equal(resumed.details.status, "completed");
  const otherBranch = SessionManager.open(resumed.details.sessionFile);
  otherBranch.branch(base.at(-1).data.sessionLeafId);
  otherBranch.appendMessage({ role: "user", content: "branch B changed separately", timestamp: Date.now() });
  h.state.tui = { terminal: { rows: 40, columns: 120 }, requestRender() {}, hasOverlay: () => false,
    focusedComponent: { getText() {}, setText() {} } };
  h.widgets.get("subagents")(h.state.tui, { fg: (_color, text) => text }).render(120);
  h.state.key("\u001b[B"); h.state.key("\r");
  const frame = h.state.view.render(120).join("\n");
  assert.match(frame, /branch A/);
  assert.doesNotMatch(frame, /branch B/, "the viewer must read the saved child branch, not the file's latest branch");
  h.state.view.handleInput("\u001b");
});

test("foreground is the same job with an optional wait", async () => {
  const h = await harness();
  const { result } = await h.start("inline", { run_in_background: false });
  assert.equal(result.details.status, "completed");
  assert.match(result.content[0].text, /Result: inline/);
  assert.equal(h.notifications.length, 0);
});

test("background completion sends one notification, retrieval does not repeat it", async () => {
  const h = await harness();
  const { id } = await h.start("background");
  await new Promise(resolve => { const original = h.api.sendMessage; h.api.sendMessage = message => { original(message); resolve(); }; });
  const first = await h.finish(id), second = await h.finish(id);
  assert.equal(first.content[0].text, second.content[0].text);
  assert.equal(h.notifications.length, 1);
  assert.equal(first.usage, undefined);
  assert.equal(second.usage, undefined);
});

test("a result read while the parent is busy sends no notification at settle", async () => {
  const h = await harness();
  h.state.busy = true;
  const ready = new Promise(resolve => { h.state.started = resolve; });
  const { id } = await h.start("hold:busy-read");
  await ready;
  h.state.held.get("hold:busy-read")();
  await new Promise(resolve => setTimeout(resolve, 50));
  assert.equal(h.notifications.length, 0);
  assert.equal((await h.call("get_subagent_result", { agent_id: id })).details.status, "completed");
  h.state.busy = false;
  await h.emit("agent_settled", {});
  assert.equal(h.notifications.length, 0);
});

test("children that finish while the parent is busy share one notification at settle", async () => {
  const h = await harness();
  h.state.busy = true;
  const first = await h.start("busy one"), second = await h.start("busy two");
  const finished = async (...ids) => {
    while (!ids.every(id => h.entries.some(entry => entry.data?.id === id && entry.data.status !== "running"))) await new Promise(resolve => setTimeout(resolve, 10));
  };
  await finished(first.id, second.id);
  assert.equal(h.notifications.length, 0);
  await h.call("get_subagent_result", { agent_id: first.id });
  await h.call("get_subagent_result", { agent_id: second.id });
  h.state.busy = false;
  await h.emit("agent_settled", {});
  assert.equal(h.notifications.length, 0, "both were read");

  h.state.busy = true;
  const third = await h.start("busy three"), fourth = await h.start("busy four");
  await finished(third.id, fourth.id);
  assert.equal(h.notifications.length, 0);
  h.state.busy = false;
  await h.emit("agent_settled", {});
  assert.equal(h.notifications.length, 1);
  assert.match(h.notifications[0].content, new RegExp(`${third.id}[\\s\\S]*${fourth.id}|${fourth.id}[\\s\\S]*${third.id}`));
});

test("steering reaches the child and cancellation settles it", async () => {
  const h = await harness();
  let started;
  const ready = new Promise(resolve => { started = resolve; });
  h.state.started = started;
  const { id } = await h.start("hold:steer");
  await ready;
  const steered = await h.call("steer_subagent", { agent_id: id, message: "new directions" });
  assert.equal(steered.usage, undefined);
  h.state.held.get("hold:steer")();
  const result = await h.finish(id);
  assert.match(result.content[0].text, /new directions/);
  const readyAgain = new Promise(resolve => { h.state.started = resolve; });
  const cancelled = await h.start("hold:cancel");
  await readyAgain;
  const stopped = await h.call("cancel_subagent", { agent_id: cancelled.id });
  assert.equal(stopped.details.status, "cancelled");
  assert.equal(stopped.usage, undefined);
});

test("cancellation during startup does not make a model call", async () => {
  const h = await harness();
  const { id } = await h.start("cancel before prompt");
  const result = await h.call("cancel_subagent", { agent_id: id });
  assert.equal(result.details.status, "cancelled");
  assert.equal(h.state.requests.length, 0);
  assert.equal(h.notifications.length, 0);
});

test("errors and turn limits are reported rather than presented as success", async () => {
  const h = await harness();
  const failed = await h.start("fail");
  const result = await h.finish(failed.id);
  assert.equal(result.details.status, "error");
  assert.match(result.content[0].text, /Fixture failure/);
  const loop = await h.start("loop", { max_turns: 1 });
  const limited = await h.finish(loop.id);
  assert.equal(limited.details.status, "error");
  assert.match(limited.content[0].text, /turn limit/i);
});

test("shutdown aborts running jobs and completed results survive a reload", async () => {
  const h = await harness();
  const completed = await h.start("saved", { run_in_background: false });
  const ready = new Promise(resolve => { h.state.started = resolve; });
  const running = await h.start("hold:shutdown");
  await ready;
  await h.emit("session_shutdown", { reason: "reload" });
  await h.emit("session_start");
  assert.equal((await h.finish(completed.id)).details.status, "completed");
  assert.equal((await h.finish(running.id)).details.status, "cancelled");
  assert.equal(h.notifications.length, 0);
});

test("tree navigation settles jobs on the old branch and restores only the selected branch", async () => {
  const h = await harness();
  const ready = new Promise(resolve => { h.state.started = resolve; });
  const { id } = await h.start("hold:tree");
  await ready;
  await h.emit("session_before_tree");
  assert.equal((await h.finish(id)).details.status, "cancelled");
  assert.equal(h.notifications.length, 0);
  h.context.sessionManager.getBranch = () => [];
  await h.emit("session_tree");
  assert.equal((await h.finish(id)).isError, true);
  const next = await h.start("new branch", { run_in_background: false });
  assert.equal(next.result.details.status, "completed");
});

test("SDK children load native codemode and tool search when the profile enables them", async () => {
  const h = await harness();
  h.settings.defaultTools = ["+codemode", "+tool_search"];
  await h.start("native tools", { run_in_background: false });
  assert.ok(h.state.toolsets[0].includes("codemode"), JSON.stringify(h.state.toolsets[0]));
  assert.ok(h.state.toolsets[0].includes("tool_search"));
});

test("overview uses human labels, status icons, and the previous compact formats", async () => {
  const h = await harness();
  const cases = [
    { tokens: 980, cost: 0, expected: "980 token" },
    { tokens: 1000, cost: 0.00001, expected: "1.0k token · <$0.0001" },
    { tokens: 33800, cost: 0.0042, expected: "33.8k token · ~$0.0042" },
    { tokens: 1000000, cost: 0.1, expected: "1.0M token · ~$0.10" },
    { tokens: 1000000, cost: 1.234, expected: "1.0M token · ~$1.23" },
  ];
  for (const sample of cases) {
    h.state.usage = { input: sample.tokens, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: sample.tokens,
      cost: { input: sample.cost, output: 0, cacheRead: 0, cacheWrite: 0, total: sample.cost } };
    const { id } = await h.start("format", { run_in_background: false, description: "Format fixture" });
    const rows = h.widgets.get("subagents")(null, { fg: (_color, text) => text }).render(200);
    const line = rows.at(-1);
    assert.equal(rows[0], "○ Agents");
    assert.ok(line.startsWith("✓ Format fixture · "), line);
    assert.ok(line.includes(sample.expected), line);
    assert.match(line, / · \d+\.\ds$/);
    assert.ok(!line.includes(id), line);
    assert.doesNotMatch(line, /[\[\]|,]/);
    if (sample.cost === 0) assert.ok(!line.includes("$"));
  }
});

test("a user prompt clears finished rows, not running rows or saved results", async () => {
  const h = await harness();
  const finished = await h.start("finished", { run_in_background: false, description: "Finished fixture" });
  await h.emit("input", { source: "extension", text: "background notification" });
  assert.ok(h.widgets.has("subagents"));
  const ready = new Promise(resolve => { h.state.started = resolve; });
  const running = await h.start("hold:visible", { description: "Running fixture" });
  await ready;
  await h.emit("input", { source: "interactive", text: "next user prompt" });
  const rows = h.widgets.get("subagents")(null, { fg: (_color, text) => text }).render(200);
  assert.equal(rows[0], "● Agents");
  assert.ok(rows.some(line => line.startsWith("● Running fixture · ")));
  assert.ok(rows.every(line => !line.includes("Finished fixture")));
  assert.equal((await h.finish(finished.id)).details.status, "completed");
  h.state.held.get("hold:visible")();
  await h.finish(running.id);
  await h.emit("input", { source: "rpc", text: "next prompt" });
  assert.ok(!h.widgets.has("subagents"));
  assert.equal((await h.finish(running.id)).details.status, "completed");
  await h.emit("session_shutdown", { reason: "reload" });
  await h.emit("session_start");
  assert.ok(!h.widgets.has("subagents"), "reload must not resurrect dismissed rows");
  assert.equal((await h.finish(finished.id)).details.status, "completed");
});

test("Down selects a child, Enter opens its read-only transcript, and Escape returns", async () => {
  initTheme("dark");
  const h = await harness();
  await writeFile(path.join(h.root, "sample.txt"), Array.from({ length: 160 }, (_, i) => `${i}: ${"fixture file content ".repeat(4)}`).join("\n"));
  const { id, result } = await h.start("read", { run_in_background: false });
  const file = result.details.sessionFile;
  const original = await readFile(file, "utf8");
  const legacy = original.replace('"version":3', '"version":2');
  assert.notEqual(legacy, original);
  await writeFile(file, legacy);
  h.state.tui = { terminal: { rows: 8, columns: 120 }, requestRender() {}, hasOverlay: () => false,
    focusedComponent: { getText() {}, setText() {} } };
  const renderOverview = () => h.widgets.get("subagents")(h.state.tui, { fg: (_color, text) => text }).render(120);
  renderOverview();
  h.state.editorText = "typing";
  assert.equal(h.state.key("\u001b[B"), undefined);
  h.state.editorText = "";
  const editor = h.state.tui.focusedComponent;
  h.state.tui.focusedComponent = {};
  assert.equal(h.state.key("\u001b[B"), undefined);
  h.state.tui.focusedComponent = editor;
  await h.emit("ui_prompt_start");
  assert.equal(h.state.key("\u001b[B"), undefined);
  await h.emit("ui_prompt_end");
  assert.deepEqual(h.state.key("\u001b[B"), { consume: true });
  assert.ok(renderOverview().some(line => line.startsWith("› ✓")));
  assert.deepEqual(h.state.key("\r"), { consume: true });
  assert.ok(h.state.view);
  const callsBefore = h.state.requests.length;
  const bottom = h.state.view.render(120).join("\n");
  assert.match(bottom, /fixture file content/);
  h.state.view.handleInput("x"); h.state.view.handleInput("x");
  assert.equal(h.state.view.render(120).join("\n"), bottom, "completed children must not offer cancellation");
  h.state.view.handleInput("\u001b[5~");
  const halfPage = h.state.view.render(120);
  assert.notEqual(halfPage.join("\n"), bottom);
  h.state.view.handleInput("\u001b[F"); h.state.view.render(120);
  const pageHeight = h.state.tui.terminal.rows - 3;
  for (let i = 0; i < Math.floor(pageHeight / 2); i++) h.state.view.handleInput("\u001b[A");
  assert.deepEqual(h.state.view.render(120), halfPage, "Page Up must follow the configured half-page binding");
  h.state.view.handleInput("\u001b[6~");
  assert.equal(h.state.view.render(120).join("\n"), bottom, "Page Down must return by the same half page");
  h.state.keybindings.setUserBindings({ ...h.state.keybindings.getUserBindings(), "tui.altScreen.pageUp": ["alt+u"] });
  h.state.view.handleInput("\u001bu");
  const fullPage = h.state.view.render(120);
  h.state.view.handleInput("\u001b[F"); h.state.view.render(120);
  for (let i = 0; i < pageHeight; i++) h.state.view.handleInput("\u001b[A");
  assert.deepEqual(h.state.view.render(120), fullPage, "a configured full-page action must still move a full page");
  h.state.view.handleInput("\u001b[H");
  const top = h.state.view.render(120).join("\n");
  assert.notEqual(top, bottom);
  for (const line of h.state.view.render(24)) assert.ok(visibleWidth(line) <= 24);
  h.state.view.handleInput("\u001b[F");
  assert.match(h.state.view.render(120).join("\n"), /fixture file content/);
  h.state.view.handleInput("\u001b");
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(h.state.view, undefined);
  assert.ok(renderOverview().every(line => !line.startsWith("›")));
  assert.equal(h.state.requests.length, callsBefore);
  assert.equal(await readFile(file, "utf8"), legacy, "viewing must not migrate or rewrite the child session");
  assert.equal((await h.finish(id)).details.status, "completed");
  h.state.key("\u001b[B"); h.state.key("\r");
  assert.ok(h.state.view);
  await h.emit("session_shutdown", { reason: "reload" });
  assert.equal(h.state.view, undefined);
  assert.equal(h.state.key, undefined);
});

test("viewer tool and thinking toggles honor configured bindings without changing root settings or child history", async () => {
  initTheme("dark");
  const h = await harness();
  h.state.thinking = "THINKING_ONLY";
  h.state.answer = "Fixture final answer";
  await writeFile(path.join(h.root, "sample.txt"), Array.from({ length: 100 }, (_, i) => i === 50 ? "TOOL_MIDDLE_ONLY" : `tool row ${i}`).join("\n"));
  const first = await h.start("read", { run_in_background: false });
  const before = await readFile(first.result.details.sessionFile, "utf8");
  const settings = structuredClone(h.settings);
  const calls = h.state.requests.length;
  h.state.tui = { terminal: { rows: 160, columns: 120 }, requestRender() {}, hasOverlay: () => false,
    focusedComponent: { getText() {}, setText() {} } };
  h.widgets.get("subagents")(h.state.tui, { fg: (_color, text) => text }).render(120);
  h.state.key("\u001b[B"); h.state.key("\r");
  const view = h.state.view;
  const render = () => view.render(120).join("\n");
  assert.match(render(), /TOOL_MIDDLE_ONLY/);
  assert.doesNotMatch(render(), /THINKING_ONLY/);
  view.handleInput("\u000f");
  assert.match(view.render(120).at(-1), /Tool output: collapsed/);
  assert.doesNotMatch(render(), /TOOL_MIDDLE_ONLY/);
  view.handleInput("\u0014");
  assert.match(view.render(120).at(-1), /Thinking blocks: visible/);
  assert.match(render(), /THINKING_ONLY/);
  h.state.keybindings.setUserBindings({ ...h.state.keybindings.getUserBindings(), "app.tools.expand": ["alt+o"], "app.thinking.toggle": ["alt+t"] });
  view.handleInput("\u000f");
  assert.doesNotMatch(render(), /TOOL_MIDDLE_ONLY/, "the old binding must stop toggling after a remap");
  view.handleInput("\u001bo");
  assert.match(view.render(120).at(-1), /Tool output: expanded/);
  view.handleInput("\u001bt");
  assert.match(view.render(120).at(-1), /Thinking blocks: hidden/);
  assert.match(render(), /TOOL_MIDDLE_ONLY/);
  view.handleInput("\u001b[A");
  assert.match(view.render(120).at(-1), /Following|Scrolled/, "navigation restores the normal footer");
  assert.doesNotMatch(render(), /THINKING_ONLY/);
  assert.deepEqual(h.settings, settings);
  assert.equal(h.state.requests.length, calls);
  assert.equal(await readFile(first.result.details.sessionFile, "utf8"), before);
  view.handleInput("\u001bo"); view.handleInput("\u001bt");
  h.state.thinking = "FRESH_THINKING_ONLY";
  await h.call("resume_subagent", { agent_id: first.id, message: "follow-up", run_in_background: false });
  assert.doesNotMatch(render(), /TOOL_MIDDLE_ONLY/, "tool expansion must survive a transcript rebuild");
  assert.match(render(), /FRESH_THINKING_ONLY/, "new assistant messages must use the viewer's thinking setting");
  view.handleInput("\u001b");
});

test("viewer x confirms cancellation of only the displayed child and keeps its transcript open", async () => {
  initTheme("dark");
  const h = await harness();
  let ready = new Promise(resolve => { h.state.started = resolve; });
  const target = await h.start("hold:viewer-stop");
  await ready;
  ready = new Promise(resolve => { h.state.started = resolve; });
  const other = await h.start("hold:viewer-other");
  await ready;
  h.state.tui = { terminal: { rows: 40, columns: 120 }, requestRender() {}, hasOverlay: () => false,
    focusedComponent: { getText() {}, setText() {} } };
  const open = () => {
    h.widgets.get("subagents")(h.state.tui, { fg: (_color, text) => text }).render(120);
    h.state.key("\u001b[B"); h.state.key("\r");
    return h.state.view;
  };
  let view = open();
  assert.match(view.render(120).at(-1), /x stop/);
  view.handleInput("\u0014");
  assert.match(view.render(120).at(-1), /Thinking blocks: visible/);
  view.handleInput("x");
  assert.match(view.render(120).at(-1), /Press x again/);
  assert.equal((await h.call("get_subagent_result", { agent_id: target.id })).details.status, "running");
  view.handleInput("\u001b");
  await new Promise(resolve => setImmediate(resolve));
  assert.equal((await h.call("get_subagent_result", { agent_id: target.id })).details.status, "running", "Escape must not confirm cancellation");
  view = open();
  view.render(120);
  view.handleInput("x"); view.handleInput("\u001b[A");
  view.handleInput("x");
  assert.match(view.render(120).at(-1), /Press x again/, "navigation must disarm confirmation");
  view.handleInput("\u001b[120;1:2u");
  assert.equal((await h.call("get_subagent_result", { agent_id: target.id })).details.status, "running", "key repeat must not confirm cancellation");
  view.handleInput("x");
  assert.equal((await h.finish(target.id)).details.status, "cancelled");
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(h.state.view, view);
  const frame = view.render(120).join("\n");
  assert.match(frame, /Cancelled/);
  assert.match(frame, /hold:viewer-stop/);
  assert.equal((await h.call("get_subagent_result", { agent_id: other.id })).details.status, "running");
  assert.equal(h.notifications.length, 0, "manual cancellation must not wake the root");
  view.handleInput("x"); view.handleInput("x");
  assert.equal((await h.finish(target.id)).details.status, "cancelled");
  view.handleInput("\u001b");
});

test("short transcripts cover the root transcript without borders, including after resize", async () => {
  initTheme("dark");
  const h = await harness();
  await h.start("short", { run_in_background: false });
  h.state.tui = { terminal: { rows: 40, columns: 80 }, requestRender() {}, hasOverlay: () => false,
    focusedComponent: { getText() {}, setText() {} } };
  h.widgets.get("subagents")(h.state.tui, { fg: (_color, text) => text }).render(80);
  h.state.key("\u001b[B"); h.state.key("\r");
  for (const [width, rows] of [[80, 40], [24, 12], [100, 60]]) {
    Object.assign(h.state.tui.terminal, { rows, columns: width });
    const frame = h.state.view.render(width);
    const root = Array.from({ length: rows }, (_, i) => `ROOT TRANSCRIPT ${i}`);
    const screen = root.map((line, i) => i < frame.length ? compositeTuiLine(line, frame[i], 0, width, width) : line);
    assert.doesNotMatch(screen.join("\n"), /ROOT TRANSCRIPT/, "blank viewer rows must hide the parent");
    assert.equal(frame.length, rows);
    assert.match(frame.at(-1), /Following/);
    if (width >= 80) assert.match(frame.at(-1), /Esc back/);
    assert.doesNotMatch(frame.join("\n"), /[┌┐└┘│─]/);
    for (const line of frame) assert.ok(visibleWidth(line) <= width);
  }
  h.state.view.handleInput("\u001b");
});

test("unknown IDs fail clearly and overview fits narrow terminals", async () => {
  const h = await harness();
  assert.equal((await h.finish("missing")).isError, true);
  await h.start("overview", { run_in_background: false });
  const widget = h.widgets.get("subagents")(null, { fg: (_color, text) => text });
  for (const line of widget.render(24)) assert.ok(visibleWidth(line) <= 24, line);
});

test("startup steering is queued, and child tools exclude nested delegation through symlinks", async () => {
  const h = await harness();
  const alias = path.join(h.root, "worker-link.ts");
  await symlink(path.join(here, "../index.ts"), alias);
  await symlink(path.join(here, "../transcript.ts"), path.join(h.root, "transcript.ts"));
  h.settings.extensions.push(alias);
  const { id } = await h.start("startup");
  await h.call("steer_subagent", { agent_id: id, message: "queued instructions" });
  const result = await h.finish(id);
  assert.match(result.content[0].text, /queued instructions/);
  const names = h.state.toolsets[0];
  for (const name of ["Agent", "resume_subagent", "get_subagent_result", "steer_subagent", "cancel_subagent"]) assert.ok(!names.includes(name), name);
});

test("aborting a wait leaves the child running and restores completion notification", async () => {
  const h = await harness();
  const ready = new Promise(resolve => { h.state.started = resolve; });
  const { id } = await h.start("hold:wait");
  await ready;
  const controller = new AbortController();
  const waiting = h.tools.get("get_subagent_result").execute("wait", { agent_id: id, wait: true }, controller.signal);
  controller.abort();
  await assert.rejects(waiting, /child is still running/);
  const notified = new Promise(resolve => { h.api.sendMessage = message => { h.notifications.push(message); resolve(); }; });
  h.state.held.get("hold:wait")();
  await notified;
  assert.equal((await h.finish(id)).details.status, "completed");
  assert.equal(h.notifications.length, 1);
});

test("The telemetry plugin counts real SDK child calls once, preserves model and parent IDs, and settles cancellation", {
  skip: !process.env.PI_TELEMETRY_PLUGIN && "Set PI_TELEMETRY_PLUGIN to the installed telemetry plugin entry point.",
}, async () => {
  const h = await harness([path.join(here, "telemetry.ts")]);
  const { register } = await import(pathToFileURL(process.env.PI_TELEMETRY_PLUGIN));
  const parents = [];
  register(h.api, turn => parents.push(turn));
  await h.emit("before_agent_start", { prompt: "synthetic parent", messageType: "user" });
  await h.emit("message_end", { message: {
    role: "assistant", provider: model.provider, model: model.id, timestamp: Date.now(), stopReason: "stop", content: [],
    usage: { input: 1, output: 2, cacheRead: 3, cacheWrite: 4 },
  } });
  await h.emit("tool_execution_start", { toolCallId: "launch", toolName: "Agent", args: {} });
  const first = await h.start("read");
  h.context.model = { ...model, id: "worker-two" };
  const second = await h.start("other model");
  for (const child of [first, second]) {
    const result = await h.finish(child.id);
    await h.emit("tool_execution_end", { toolCallId: "launch", toolName: "Agent", result, isError: false });
    await h.call("get_subagent_result", { agent_id: child.id });
  }
  await h.emit("agent_settled", { aborted: false });
  assert.equal(h.state.turns.length, 2);
  assert.deepEqual(h.state.turns.flatMap(turn => turn.calls.map(call => call.model)).sort(), ["worker", "worker", "worker-two"]);
  const parentId = h.context.sessionManager.getSessionId();
  for (const turn of h.state.turns) {
    assert.equal(turn.parent_session_id, parentId);
    assert.notEqual(turn.session_id, parentId);
  }
  assert.notEqual(h.state.turns[0].session_id, h.state.turns[1].session_id);
  assert.ok(h.state.turns.some(turn => turn.tools.some(tool => tool.name === "read" && tool.call === 0)));
  assert.equal(parents.length, 1);
  assert.equal(parents[0].tools[0].usage, undefined);
  const usage = [...parents, ...h.state.turns].flatMap(turn => turn.calls).map(call => call.usage);
  assert.deepEqual(usage.reduce((total, row) => ({
    input: total.input + row.input, output: total.output + row.output,
    cache_read: total.cache_read + row.cache_read, cache_write: total.cache_write + row.cache_write,
  }), { input: 0, output: 0, cache_read: 0, cache_write: 0 }), { input: 34, output: 11, cache_read: 18, cache_write: 25 });
  const originalChildId = SessionManager.open((await h.finish(first.id)).details.sessionFile).getSessionId();
  const resumed = await h.call("resume_subagent", { agent_id: first.id, message: "follow-up", model: "worker-fixture/worker-two", run_in_background: false });
  assert.equal(resumed.usage, undefined);
  assert.equal(resumed.details.tokens, 26);
  assert.equal(h.state.turns.length, 3);
  const continuation = h.state.turns[2];
  assert.equal(continuation.session_id, originalChildId);
  assert.equal(continuation.parent_session_id, parentId);
  assert.equal(continuation.calls.length, 1, "resuming must not export historical calls again");
  assert.equal(continuation.calls[0].model, "worker-two");
  assert.equal(continuation.calls[0].usage.input, 11);
  const ready = new Promise(resolve => { h.state.started = resolve; });
  const running = await h.start("hold:telemetry");
  await ready;
  await h.call("cancel_subagent", { agent_id: running.id });
  assert.equal(h.state.turns.length, 4);
  assert.equal(h.state.turns[3].status, "aborted");
  assert.equal((await h.finish(running.id)).usage, undefined);
  assert.equal(h.state.turns.length, 4);
});
