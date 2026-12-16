import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import extension from "../index.ts";

const settings = JSON.parse(readFileSync(new URL("../../../settings.json", import.meta.url), "utf8"));

function harness(provider, branch = []) {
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
      getEntries: () => branch,
      getLeafId: () => "leaf",
      getHeader: () => ({}),
      getBranch: () => branch,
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

function claudeReply(used, overage = false) {
  return {
    type: "message",
    message: {
      role: "assistant", provider: "claude-code", usage: { cost: { total: 0.25 } },
      diagnostics: used ? [{
        type: "claude-code.rate-limit",
        details: {
          isUsingOverage: overage,
          unifiedWindows: { seven_day: { utilization: used[1] }, five_hour: { utilization: used[0] } },
        },
      }] : [],
    },
  };
}

test("Claude restores both windows, updates on replies and keeps Codex usage separate", () => {
  const branch = [claudeReply([0.3, 0.33])];
  const h = harness("claude-code", branch);
  assert.match(h.render(), /30%\/33%/);
  branch.push(claudeReply([0.45, 0.36], true), claudeReply());
  assert.match(h.render(), /45%\/36%/);
  assert.match(h.render(), /\$0\.50\+\$0\.25/);
  reportLimits(h);
  assert.doesNotMatch(h.render(), /42%\/17%/);
  h.ctx.model.provider = "openai-codex";
  assert.match(h.render(), /42%\/17%/);
  assert.doesNotMatch(h.render(), /45%\/36%/);
  h.ctx.model.provider = "claude-code";
  assert.match(h.render(), /45%\/36%/);
  branch.length = 0;
  assert.doesNotMatch(h.render(), /45%\/36%/);
});
