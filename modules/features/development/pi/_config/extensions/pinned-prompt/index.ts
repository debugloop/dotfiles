import { parseSkillBlock, type ExtensionAPI, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import { isViewportTUI, stripTerminalSequences, truncateToWidth, VStack, type Component } from "@earendil-works/pi-tui";

type Content = string | readonly { type: string; text?: string }[];

function promptLine(content: Content): string | undefined {
  const text = typeof content === "string" ? content : content
    .filter(part => part.type === "text").map(part => part.text).join(" ");
  if (text.trimStart().startsWith("<hcom>")) return undefined;
  const skill = parseSkillBlock(text);
  const prompt = skill ? `/skill:${skill.name} ${skill.userMessage ?? ""}` : text;
  const line = stripTerminalSequences(prompt).replace(/[\s\p{Cc}]+/gu, " ").trim();
  return line || (typeof content !== "string" && content.some(part => part.type === "image") ? "[Image]" : undefined);
}

function latestPrompt(ctx: ExtensionContext): string | undefined {
  for (const entry of ctx.sessionManager.getBranch().toReversed()) {
    if (entry.type !== "message" || entry.message.role !== "user") continue;
    const line = promptLine(entry.message.content);
    if (line) return line;
  }
}

export default function (pi: ExtensionAPI) {
  let prompt: string | undefined;
  let redraw: (() => void) | undefined;

  pi.on("session_start", (_event, ctx) => {
    if (!ctx.hasUI) return;
    prompt = latestPrompt(ctx);
    // The empty widget gives the pinned row the same lifetime as Pi's other widgets.
    ctx.ui.setWidget("pinned-prompt", (tui, theme) => {
      const empty = { render: () => [], invalidate() {} };
      if (!isViewportTUI(tui)) return empty;

      // Pi exposes setLayoutRoot but only a protected getter for the current layout.
      const viewport = tui as typeof tui & { getMountedRoots?(): readonly Component[] };
      const original = viewport.getMountedRoots?.()[0];
      if (!original) return empty;

      const row = {
        invalidate() {},
        render(width: number) {
          if (!prompt || tui.terminal.rows < 6) return [];
          const line = truncateToWidth(` › ${prompt}`, width, "…", true);
          return [theme.bg("userMessageBg", theme.fg("userMessageText", line))];
        },
      };
      const layout = new VStack([row, { component: original, basis: 0, grow: 1 }]);
      tui.setLayoutRoot(layout);
      redraw = () => tui.requestRender();
      return {
        ...empty,
        dispose() {
          redraw = undefined;
          if (viewport.getMountedRoots?.()[0] === layout) tui.setLayoutRoot(original);
        },
      };
    }, { placement: "belowEditor" });
  });

  pi.on("message_start", ({ message }) => {
    if (!redraw || message.role !== "user") return;
    const line = promptLine(message.content);
    if (!line) return;
    prompt = line;
    redraw();
  });

  pi.on("session_tree", (_event, ctx) => {
    if (!redraw) return;
    prompt = latestPrompt(ctx);
    redraw();
  });
}
