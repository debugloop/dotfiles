import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";

const LIVE_LIMIT = 500;

type Content = Array<{ type: string; text?: string }>;

export function clockTime(ms: number): string {
  const time = new Date(ms);
  return `${String(time.getHours()).padStart(2, "0")}:${String(time.getMinutes()).padStart(2, "0")}`;
}

/** `── HH:MM ───…` across the full width, in the given color. */
export function timeRule(ms: number, width: number, color: (text: string) => string): string {
  const label = `── ${clockTime(ms)} `;
  return color(label + "─".repeat(Math.max(0, width - label.length)));
}

/** The first text block of a final answer: an assistant message without tool calls. */
export function answerText(content: Content): string | undefined {
  if (content.some((block) => block.type === "toolCall")) return undefined;
  return content.find((block) => block.type === "text" && block.text?.trim())?.text?.trim();
}

export default function (pi: ExtensionAPI) {
  let ctx: ExtensionContext | undefined;
  // Live messages carry no timestamp; message_end runs before Pi renders the finished answer.
  const live = new Map<string, number>();

  pi.on("session_start", (_event, next) => {
    ctx = next.hasUI ? next : undefined;
  });

  pi.on("message_end", (event) => {
    if (event.message.role !== "assistant") return;
    const text = answerText(event.message.content as Content);
    if (!text) return;
    live.set(text, Date.now());
    if (live.size > LIVE_LIMIT) live.delete(live.keys().next().value!);
  });

  function answeredAt(markdown: string, messageId?: string, timestamp?: string): number | undefined {
    if (!messageId) return live.get(markdown);
    const entry = ctx?.sessionManager.getEntry(messageId);
    if (entry?.type !== "message" || entry.message.role !== "assistant") return undefined;
    if (answerText(entry.message.content as Content) !== markdown) return undefined;
    const at = Date.parse(timestamp ?? entry.timestamp);
    return Number.isFinite(at) ? at : undefined;
  }

  pi.registerMarkdownTransformer((markdown, { messageType, isStreaming, availableWidth, messageId, timestamp }) => {
    if (!ctx || messageType !== "assistant" || isStreaming) return markdown;
    const at = answeredAt(markdown.trim(), messageId, timestamp);
    if (at === undefined) return markdown;
    const { theme } = ctx.ui;
    const color = (text: string) => theme.fg("thinkingHigh", text);
    return `${timeRule(at, availableWidth, color)}\n\n${markdown}`;
  });
}
