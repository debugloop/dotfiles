import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { registerRenderer } from "./pi-renderer.js";
import { ActivitySession } from "./session.js";
import { SUMMARY_ENTRY } from "./summary.js";
import { hideThinkingPlaceholder } from "./thinking.js";

export default function install(pi: ExtensionAPI): void {
  // Read the setting once per render pass: every tool row asks, and getSettings() copies all settings.
  let hidden: boolean | undefined;
  const thinkingHidden = (): boolean => {
    if (hidden === undefined) {
      hidden = pi.getSettings?.().hideThinkingBlock === true;
      queueMicrotask(() => (hidden = undefined));
    }
    return hidden;
  };
  const session = new ActivitySession(thinkingHidden);
  registerRenderer(pi, session);
  hideThinkingPlaceholder(pi);

  pi.on("session_start", (_event, ctx) => session.start(ctx));
  pi.on("session_shutdown", () => session.shutdown());
  pi.on("session_tree", (_event, ctx) => session.start(ctx));
  pi.on("before_agent_start", (event, ctx) => {
    if (ctx.mode === "tui") session.prompt(event.messageType);
  });
  pi.on("agent_start", (_event, ctx) => {
    if (ctx.mode === "tui") session.reopen();
  });
  pi.on("message_update", (event, ctx) => {
    if (ctx.mode !== "tui") return;
    const kind = event.assistantMessageEvent.type;
    if (kind === "thinking_start" || kind === "thinking_delta")
      session.thinking("start");
    if (kind === "thinking_end") session.thinking("end");
  });
  pi.on("message_end", (event, ctx) => {
    if (ctx.mode !== "tui") return;
    session.thinking("end");
    if (event.message.role !== "assistant") return;
    session.announce(
      event.message.content.filter((block) => block.type === "toolCall"),
    );
  });
  pi.on("turn_end", () => session.thinking("end"));
  pi.on("tool_execution_start", (event, ctx) => {
    if (ctx.mode === "tui") session.nestedStart(event, ctx.cwd);
  });
  pi.on("tool_execution_end", (event, ctx) => {
    if (ctx.mode === "tui") session.nestedEnd(event);
  });
  pi.on("agent_before_settle", (event, ctx) => {
    if (ctx.mode !== "tui") return;
    const timings = session.settle();
    if (timings)
      return {
        entries: [
          ...event.entries,
          { type: "custom", customType: SUMMARY_ENTRY, data: timings },
        ],
      };
  });
  pi.on("agent_settled", (_event, ctx) => {
    if (ctx.mode !== "tui") return;
    const timings = session.settle();
    if (timings) pi.appendEntry(SUMMARY_ENTRY, timings);
  });
}
