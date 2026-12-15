import assert from "node:assert/strict";
import { test } from "node:test";
import { headlessAgent, headlessQuestion, headlessSection, PROMOTE_SCRIPT } from "../index.ts";
import questionnaire from "../../questionnaire/index.ts";

const env = { HCOM_LAUNCHED: "1", HCOM_BACKGROUND: "background_1.log", HCOM_INSTANCE_NAME: "tuba" };

test("only a headless hcom agent counts as headless", () => {
  assert.deepEqual(headlessAgent({ ...env, HCOM_LAUNCHED_BY: "poke" }), { name: "tuba", launcher: "poke" });
  for (const by of [undefined, "user", "tuba"]) assert.deepEqual(headlessAgent({ ...env, HCOM_LAUNCHED_BY: by }), { name: "tuba" });
  assert.equal(headlessAgent({ ...env, HCOM_BACKGROUND: undefined }), undefined);
  assert.equal(headlessAgent({ ...env, HCOM_LAUNCHED: undefined }), undefined);
});

test("an agent with a launcher reports to it and promotes only when needed", () => {
  const section = headlessSection({ name: "tuba", launcher: "poke" });
  assert.match(section, /hcom send @poke --intent request --name tuba/);
  assert.match(section, /critically need the user's attention/);
  assert.match(section, /brief or skill explicitly tells you to ask the user/);
  assert.ok(section.includes(`${PROMOTE_SCRIPT} --name tuba --notify poke`));
});

test("an agent without a launcher promotes whenever it needs input", () => {
  const section = headlessSection({ name: "tuba" });
  assert.match(section, /Whenever you need the user's input/);
  assert.ok(section.includes(`${PROMOTE_SCRIPT} --name tuba\``));
});

test("questionnaire routes to the launcher without promoting", async () => {
  const calls = [];
  const result = await headlessQuestion({ name: "tuba", launcher: "poke" }, async (...args) => (calls.push(args), { code: 0, stdout: "", stderr: "" }), {});
  assert.deepEqual(calls, []);
  assert.match(result.content[0].text, /Send the question to poke over hcom/);
});

test("questionnaire without a launcher schedules the promotion and ends the turn", async () => {
  const calls = [];
  const result = await headlessQuestion({ name: "tuba" }, async (...args) => (calls.push(args), { code: 0, stdout: "", stderr: "" }), {});
  assert.deepEqual(calls.map(([command, args]) => [command, args]), [[PROMOTE_SCRIPT, ["--name", "tuba"]]]);
  assert.match(result.content[0].text, /End your turn now/);
  const failed = await headlessQuestion({ name: "tuba" }, async () => ({ code: 1, stdout: "", stderr: "no running hcom agent named tuba" }), {});
  assert.match(failed.content[0].text, /no running hcom agent named tuba/);
});

test("the questionnaire tool never opens its UI while headless", async t => {
  const saved = { ...process.env };
  t.after(() => { process.env = saved; });
  Object.assign(process.env, env, { HCOM_LAUNCHED_BY: "poke" });
  const tools = [];
  questionnaire({ registerTool: definition => tools.push(definition), exec: async () => assert.fail("no promotion") });
  const result = await tools[0].execute("t", { questions: [{ id: "a", prompt: "?", options: [] }] }, undefined, undefined, {
    mode: "tui", ui: { custom: () => assert.fail("UI opened") },
  });
  assert.equal(result.details.cancelled, true);
  assert.match(result.content[0].text, /poke/);
});

test("the section is added only with a UI and while headless", async t => {
  const saved = { ...process.env };
  t.after(() => { process.env = saved; });
  const { default: extension } = await import("../index.ts");
  const handlers = {};
  extension({ on: (name, handler) => { handlers[name] = handler; } });
  const run = hasUI => {
    const event = { systemPromptOptions: { sections: {} } };
    handlers.before_agent_start(event, { hasUI });
    return event.systemPromptOptions.sections.hcom_headless;
  };
  for (const key of Object.keys(env)) delete process.env[key];
  assert.equal(run(true), undefined);
  Object.assign(process.env, env);
  assert.match(run(true), /no agent launched you/);
  assert.equal(run(false), undefined);
});
