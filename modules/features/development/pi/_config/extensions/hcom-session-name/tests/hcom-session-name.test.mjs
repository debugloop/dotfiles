import assert from "node:assert/strict";
import { test } from "node:test";
import extension, { storedAgentName, taskLabel } from "../index.ts";

const ENTRY = "hcom-session-name";

function launched(t, value) {
  const before = process.env.HCOM_LAUNCHED;
  if (value === undefined) delete process.env.HCOM_LAUNCHED;
  else process.env.HCOM_LAUNCHED = value;
  t.after(() => {
    if (before === undefined) delete process.env.HCOM_LAUNCHED;
    else process.env.HCOM_LAUNCHED = before;
  });
}

function harness({ names, firstPrompt = "fix the flaky test", sessionName } = {}) {
  const handlers = {};
  const entries = firstPrompt ? [{ type: "message", message: { role: "user", content: firstPrompt } }] : [];
  const state = { sessionName, renames: [] };
  const queue = [...names];
  const pi = {
    on: (event, handler) => (handlers[event] = handler),
    exec: async () => ({ code: 0, stdout: JSON.stringify([{ name: queue.length > 1 ? queue.shift() : queue[0], session_id: "s-1" }]) }),
    appendEntry: (customType, data) => entries.push({ type: "custom", customType, data }),
    setSessionName: (name) => {
      state.sessionName = name;
      state.renames.push(name);
    },
  };
  const ctx = {
    hasUI: true,
    sessionManager: {
      getSessionId: () => "s-1",
      getEntries: () => entries,
      getSessionName: () => state.sessionName,
    },
  };
  extension(pi);
  const settle = () => new Promise((resolve) => setImmediate(resolve));
  return { handlers, ctx, entries, state, settle };
}

test("a retagged agent stores its new hcom name at its next turn", async (t) => {
  launched(t, "1");
  const { handlers, ctx, entries, settle } = harness({ names: ["nara", "mide-nara"] });

  handlers.session_start({}, ctx);
  await settle();
  assert.equal(storedAgentName(entries), "nara");

  handlers.agent_end({}, ctx);
  await settle();
  assert.equal(storedAgentName(entries), "mide-nara");
  assert.equal(entries.filter((entry) => entry.customType === ENTRY).length, 2);
});

test("the session name is the task, without the hcom name, and an agent's rename stays", async (t) => {
  launched(t, "1");
  const fresh = harness({ names: ["nara"] });
  fresh.handlers.session_start({}, fresh.ctx);
  await fresh.settle();
  assert.equal(fresh.state.sessionName, "fix the flaky test");

  const renamed = harness({ names: ["nara"], sessionName: "DEMO-42 update docs" });
  renamed.handlers.session_start({}, renamed.ctx);
  await renamed.settle();
  assert.deepEqual(renamed.state.renames, []);
});

test("a session that hcom did not launch gets no entry and no name", async (t) => {
  launched(t, undefined);
  const { handlers, ctx, entries, state, settle } = harness({ names: ["nara"] });
  handlers.session_start({}, ctx);
  await settle();
  assert.equal(storedAgentName(entries), undefined);
  assert.equal(state.sessionName, undefined);
});

test("the rename hint shows only while the name is still the first prompt", (t) => {
  launched(t, "1");
  const hint = (sessionName) => {
    const { handlers, ctx } = harness({ names: ["nara"], sessionName });
    const options = { selectedTools: ["rename_session"], promptGuidelines: [] };
    handlers.before_agent_start({ systemPromptOptions: options }, ctx);
    return options.promptGuidelines.length;
  };
  assert.equal(hint("fix the flaky test"), 1);
  assert.equal(hint(undefined), 1);
  assert.equal(hint("DEMO-42 update docs"), 0);
});

test("a skill start reads as the command the user typed", () => {
  assert.equal(taskLabel('<skill name="diff" location="x">body</skill> pr 42'), "/skill:diff pr 42");
});
