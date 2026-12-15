// Deterministic local provider: verifies Pi's actual idle/busy delivery without credentials.
import { writeFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { createAssistantMessageEventStream } from "@earendil-works/pi-ai";
import type { ExtensionAPI, ToolDefinition } from "@earendil-works/pi-coding-agent";

export default async function (pi: ExtensionAPI) {
  const { default: extension } = await import(process.env.PI_JOB_EXTENSION!);
  let start: ToolDefinition;
  let list: ToolDefinition;
  let ack: ToolDefinition;
  let fixtureContext: Parameters<ToolDefinition["execute"]>[4];
  extension(new Proxy(pi, {
    get(target, name) {
      if (name === "registerTool") return (tool: ToolDefinition) => {
        if (tool.name === "background_job") start = tool;
        if (tool.name === "background_job_list") list = tool;
        if (tool.name === "background_job_ack") ack = tool;
        pi.registerTool(tool);
      };
      return Reflect.get(target, name);
    },
  }));
  pi.registerProvider("job-test", {
    baseUrl: "http://localhost.invalid", apiKey: "test-only", api: "job-test-api",
    models: [{ id: "local", name: "Local job fixture", reasoning: false, input: ["text"],
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 100000, maxTokens: 1024 }],
    streamSimple(model, context) {
      const stream = createAssistantMessageEventStream();
      const output: any = {
        role: "assistant", api: model.api, provider: model.provider, model: model.id,
        content: [{ type: "text", text: "Local response" }], stopReason: "stop", timestamp: Date.now(),
        usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0,
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
      };
      stream.push({ type: "start", partial: output });
      void (async () => {
        if (context.messages.at(-1)?.role === "user") {
          const signal = new AbortController().signal;
          const jobs = async () => {
            const result = await list.execute("test", {}, signal, undefined, fixtureContext);
            return JSON.parse((result.content[0] as any).text).jobs.filter((job: any) => job.label.startsWith("busy-"));
          };
          const armed = (await jobs()).filter((job: any) => job.state !== "terminal");
          if (armed.length) {
            writeFileSync(`release-${armed[0].label.startsWith("busy-all-") ? "handled" : "busy"}`, "");
            while ((await jobs()).some((job: any) => job.state !== "terminal")) await delay(20);
            for (const job of armed.filter((job: any) => job.label.endsWith("-consumed"))) {
              await ack.execute("test", { id: job.id }, signal, undefined, fixtureContext);
            }
          }
        }
        stream.push({ type: "done", reason: "stop", message: output });
        stream.end();
      })().catch(error => stream.end(error));
      return stream;
    },
  });
  pi.registerCommand("test-job-inspect", {
    description: "Inspect saved records in a transport test",
    handler: async (_args, ctx) => {
      const result = await list.execute("test", {}, new AbortController().signal, undefined, ctx as any);
      pi.sendMessage({ customType: "test-job-inspect", content: (result.content[0] as any).text, display: false });
    },
  });
  pi.registerCommand("test-job-reload", {
    description: "Reload the runtime to test recovered job commands",
    handler: async (_args, ctx) => { await ctx.reload(); },
  });
  pi.registerCommand("test-job-arm", {
    description: "Arm a fixture job without a model call",
    handler: async (args, ctx) => {
      fixtureContext = ctx as any;
      const command = args.startsWith("busy-")
        ? `while [[ ! -e release-${args.startsWith("busy-all-") ? "handled" : "busy"} ]]; do sleep .02; done; echo BABYSIT_WAKE rpc; exit ${args === "busy-failure" ? 1 : 0}`
        : ["shutdown", "nonrestart"].includes(args) ? "sleep 60" : "sleep .2; echo BABYSIT_WAKE rpc";
      const response = await start.execute("test", {
        command,
        label: args || "idle", match: "^BABYSIT_WAKE", restartable: args === "shutdown",
      }, new AbortController().signal, undefined, ctx as any);
      pi.sendMessage({ customType: "test-job-armed", content: (response.content[0] as any).text, display: false });
    },
  });
}
