import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import extension from "../index.ts";

const settings = JSON.parse(readFileSync(new URL("../../../settings.json", import.meta.url), "utf8"));

function harness(provider) {
  const handlers = new Map();
  let footer;
  const model = { provider, id: settings.defaultModel, contextWindow: 500000 };
  const ctx = {
    hasUI: true,
    model,
    ui: {
      setFooter(factory) {
        footer = factory(
          { requestRender() {} },
          { fg: (_, text) => text },
          { onBranchChange: () => () => {}, getExtensionStatuses: () => new Map() },
        );
      },
    },
    sessionManager: {
      getEntries: () => [],
      getLeafId: () => "leaf",
      getHeader: () => ({}),
      getBranch: () => [],
      getCwd: () => "/etc/nixos",
      getSessionName: () => "Usage test",
    },
    getContextUsage: () => ({ tokens: 1000, contextWindow: model.contextWindow }),
  };
  extension({
    on(name, handler) {
      const list = handlers.get(name) ?? [];
      list.push(handler);
      handlers.set(name, list);
    },
    getSettings: () => ({ defaultThinkingLevel: settings.defaultThinkingLevel }),
    getThinkingLevel: () => settings.defaultThinkingLevel,
  });
  const emit = (name, event = {}) => {
    for (const handler of handlers.get(name) ?? []) handler(event, ctx);
  };
  emit("session_start");
  return { ctx, emit, render: () => footer.render(150).join("\n") };
}

function reportLimits(h) {
  h.emit("provider_stream_event", {
    provider: "openai-codex",
    data: {
      type: "codex.rate_limits",
      rate_limits: {
        primary: { used_percent: 42, window_minutes: 300 },
        secondary: { used_percent: 17, window_minutes: 10080 },
      },
    },
  });
}

test("the personal default provider shows subscription usage from Codex", () => {
  const h = harness(settings.defaultProvider);
  reportLimits(h);
  assert.match(h.render(), /42%\/17%/, "The personal default must support numeric Codex plan usage");
});

test("the explicit Codex provider keeps both subscription windows", () => {
  const h = harness("openai-codex");
  reportLimits(h);
  assert.match(h.render(), /42%\/17%/);
});

test("Codex limits stay hidden for other providers and reset with the session", () => {
  const h = harness("openai-codex");
  reportLimits(h);
  h.ctx.model.provider = "openai";
  assert.doesNotMatch(h.render(), /42%\/17%/);
  h.ctx.model.provider = "openai-codex";
  h.emit("session_start", { reason: "reload" });
  assert.doesNotMatch(h.render(), /42%\/17%/);
});
