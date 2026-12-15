import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

export function hideThinkingPlaceholder(pi: ExtensionAPI): void {
  pi.on("session_start", (_event, ctx) => {
    if (ctx.mode === "tui") ctx.ui.setHiddenThinkingLabel("");
  });
  pi.on("session_shutdown", (_event, ctx) => {
    if (ctx.mode === "tui") ctx.ui.setHiddenThinkingLabel();
  });
}
