import { createAssistantMessageEventStream } from "@earendil-works/pi-ai";

export const model = {
  id: "worker", name: "Worker fixture", api: "worker-fixture", provider: "worker-fixture",
  baseUrl: "https://invalid.example", reasoning: false, input: ["text"],
  cost: { input: 1, output: 2, cacheRead: 0.1, cacheWrite: 0.2 },
  contextWindow: 128000, maxTokens: 4096,
};

export default function (pi) {
  pi.on("before_agent_start", event => {
    globalThis[Symbol.for("local-subagent-tests")].toolsets.push(event.systemPromptOptions.selectedTools);
  });
  pi.registerProvider("worker-fixture", {
    api: model.api, baseUrl: model.baseUrl, apiKey: "fixture-not-a-credential",
    models: [model, { ...model, id: "worker-two" }],
    streamSimple(currentModel, context, options) {
      const stream = createAssistantMessageEventStream();
      const state = globalThis[Symbol.for("local-subagent-tests")];
      state.requests.push({ model: currentModel.id, messages: structuredClone(context.messages) });
      const prompt = context.messages.findLast(message => message.role === "user")?.content;
      const text = typeof prompt === "string" ? prompt : prompt?.filter(block => block.type === "text").map(block => block.text).join("\n") ?? "";
      const message = {
        role: "assistant", api: model.api, provider: model.provider, model: currentModel.id,
        content: [], stopReason: "stop", timestamp: Date.now(),
        usage: state.usage ?? { input: 11, output: 3, cacheRead: 5, cacheWrite: 7, totalTokens: 26,
          cost: { input: 0.000011, output: 0.000006, cacheRead: 0.0000005, cacheWrite: 0.0000014, total: 0.0000189 } },
      };
      queueMicrotask(async () => {
        try {
          stream.push({ type: "start", partial: message });
          if (text.startsWith("hold:")) {
            await new Promise(resolve => {
              state.held.set(text, resolve);
              options?.signal?.addEventListener("abort", resolve, { once: true });
              state.started?.();
            });
          }
          if (options?.signal?.aborted) {
            message.stopReason = "aborted";
            message.content = [{ type: "text", text: "Interrupted fixture" }];
            stream.push({ type: "error", reason: "aborted", error: message });
          } else if (text === "fail") {
            message.stopReason = "error";
            message.errorMessage = "Fixture failure";
            stream.push({ type: "error", reason: "error", error: message });
          } else if ((text === "read" && !context.messages.some(message => message.role === "toolResult")) || text === "loop") {
            message.stopReason = "toolUse";
            message.content = [{ type: "toolCall", id: `read-${Date.now()}`, name: "read", arguments: { path: "sample.txt" } }];
            stream.push({ type: "done", reason: "toolUse", message });
          } else {
            const read = context.messages.findLast(message => message.role === "toolResult");
            message.content = [...(state.thinking ? [{ type: "thinking" as const, thinking: state.thinking }] : []), { type: "text", text: state.answer ?? (text === "read" ? JSON.stringify(read?.content) : `Result: ${text}`) }];
            stream.push({ type: "done", reason: "stop", message });
          }
        } catch (error) {
          message.stopReason = "error";
          message.errorMessage = String(error);
          stream.push({ type: "error", reason: "error", error: message });
        } finally { stream.end(); }
      });
      return stream;
    },
  });
}
