import assert from "node:assert/strict";
import { test } from "node:test";
import extension from "../index.ts";

const model = { provider: "openai", id: "test", api: "openai-responses" };
function load(existing = []) {
  const tools = new Map(existing.map(name => [name, { name }]));
  const handlers = [];
  extension({
    registerTool: tool => tools.set(tool.name, tool),
    getAllTools: () => [...tools.values()],
    getSettings: () => ({ defaultProvider: "openai", defaultModel: "test" }),
    on: (event, handler) => { if (event === "session_start") handlers.push(handler); },
  });
  for (const handler of handlers) handler();
  return tools;
}
function context({ action = { type: "search" }, configured = true, failure } = {}) {
  return {
    model,
    modelRegistry: {
      find: () => model,
      hasConfiguredAuth: () => configured,
      async complete(selected, transcript, options) {
        assert.equal(selected, model);
        assert.equal(transcript.messages.length, 2);
        const payload = options.onPayload({ store: true });
        assert.deepEqual(payload.tools, [{ type: "web_search", search_context_size: "high" }]);
        assert.equal(payload.store, false);
        options.onProviderStreamEvent({ type: "response.output_item.done", item: { type: "web_search_call", status: "completed", action } });
        options.onProviderStreamEvent({ type: "response.output_item.done", item: {
          content: [{ annotations: [{ type: "url_citation", url: "https://example.com/", title: "Example" }] }],
        } });
        return { stopReason: failure ? "error" : "stop", errorMessage: failure, content: [{ type: "text", text: "Findings" }], usage: { totalTokens: 1 } };
      },
    },
  };
}
const execute = (name, args, ctx) => load().get(name).execute("test", args, undefined, undefined, ctx);

test("base supplies missing tools but preserves installed overrides", () => {
  assert.deepEqual([...load().keys()], ["web_search", "web_fetch"]);
  const tools = load(["web_search", "web_fetch"]);
  assert.equal(tools.get("web_search").execute, undefined);
  assert.equal(tools.get("web_fetch").execute, undefined);
  assert.equal(typeof load(["web_search"]).get("web_fetch").execute, "function");
});

test("OpenAI search returns findings, citations, and usage", async () => {
  const result = await execute("web_search", { query: "public query" }, context());
  assert.match(result.content[0].text, /Findings/);
  assert.match(result.content[0].text, /https:\/\/example.com\//);
  assert.equal(result.usage.totalTokens, 1);
});

test("OpenAI auth and service errors fail without another backend", async () => {
  await assert.rejects(execute("web_search", { query: "query" }, context({ configured: false })), /auth/i);
  await assert.rejects(execute("web_search", { query: "query" }, context({ failure: "Search unavailable" })), /Search unavailable/);
});

test("fetch requires the requested canonical URL, not search results", async () => {
  const input = { url: "https://example.com" };
  const result = await execute("web_fetch", input, context({ action: { type: "open_page", url: "https://example.com/" } }));
  assert.match(result.content[0].text, /Findings/);
  await assert.rejects(execute("web_fetch", input, context()), /requested URL/);
  await assert.rejects(execute("web_fetch", { url: "file:///private" }, context()), /HTTP/);
});
