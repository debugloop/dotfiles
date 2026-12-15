import { truncateHead, type ExtensionAPI, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { openaiWeb } from "./client.mjs";

export default function (pi: ExtensionAPI) {
  async function execute(kind: "search" | "fetch", input: { query?: string; url?: string; prompt?: string }, ctx: ExtensionContext, signal?: AbortSignal) {
    const result = await openaiWeb(kind, input, ctx, pi.getSettings(), signal);
    const output = truncateHead(result.text);
    const text = output.content + (output.truncated ? "\n\n[Web result truncated. Narrow the query or extraction prompt.]" : "");
    return { content: [{ type: "text" as const, text }], details: {}, usage: result.usage };
  }
  // Fill missing tools after all extensions load, so installed overrides take precedence.
  pi.on("session_start", () => {
    const existing = new Set(pi.getAllTools().map(tool => tool.name));
    if (!existing.has("web_search")) pi.registerTool({
      name: "web_search",
      label: "Web search",
      description: "Search the public web through OpenAI with source URLs. Output limit: 2,000 lines or 50 KiB.",
      parameters: Type.Object({ query: Type.String({ description: "Search query" }) }),
      execute: (_id, input, signal, _onUpdate, ctx) => execute("search", input, ctx, signal),
    });
    if (!existing.has("web_fetch")) pi.registerTool({
      name: "web_fetch",
      label: "Web fetch",
      description: "Read and summarize a public URL through OpenAI web access. Output limit: 2,000 lines or 50 KiB.",
      parameters: Type.Object({
        url: Type.String({ description: "HTTP or HTTPS URL" }),
        prompt: Type.Optional(Type.String({ description: "Information to extract" })),
      }),
      execute: (_id, input, signal, _onUpdate, ctx) => execute("fetch", input, ctx, signal),
    });
  });
}
