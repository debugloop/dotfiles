import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { claudeWeb } from "./client.mjs";

export default function (pi: ExtensionAPI) {
  pi.registerTool({
    name: "web_search",
    label: "Web search",
    description: "Search the web through Claude Code. Returns findings and source URLs regardless of the conversation model.",
    parameters: Type.Object({ query: Type.String({ description: "Search query" }) }),
    async execute(_id, { query }, signal) {
      return { content: [{ type: "text", text: await claudeWeb("WebSearch", query, signal) }], details: {} };
    },
  });
  pi.registerTool({
    name: "web_fetch",
    label: "Web fetch",
    description: "Fetch and summarize a public URL through Claude Code. Supply a prompt to select the information to extract.",
    parameters: Type.Object({
      url: Type.String({ description: "HTTP or HTTPS URL" }),
      prompt: Type.Optional(Type.String({ description: "Information to extract" })),
    }),
    async execute(_id, { url, prompt }, signal) {
      if (!["http:", "https:"].includes(new URL(url).protocol)) throw new Error("Expected an HTTP or HTTPS URL");
      const request = JSON.stringify({ url, prompt: prompt || "Return the main content with relevant details and source URLs." });
      return { content: [{ type: "text", text: await claudeWeb("WebFetch", request, signal) }], details: {} };
    },
  });
}
