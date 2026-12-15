import {
  copyToClipboard,
  type ExtensionAPI,
  type ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import { attachCodeButtons } from "./markdown.ts";

type Clipboard = (text: string) => Promise<void>;

export function createCodeCopy(
  clipboard: Clipboard = copyToClipboard,
): (pi: ExtensionAPI) => void {
  return (pi) => {
    let currentContext: ExtensionContext | undefined;
    const buttons = attachCodeButtons((id) => {
      if (currentContext) void copy(id, currentContext);
    });
    let active = true;

    pi.registerMarkdownTransformer((markdown, context) => {
      if (active && context.messageType === "assistant")
        buttons?.capture(markdown, context.isStreaming);
      return markdown;
    });
    pi.registerCommand("copy-code", {
      description: "Copy a code block by the number in its [copy:ID] button.",
      async handler(args, ctx) {
        const id = /^[1-9][0-9]*$/.test(args.trim())
          ? Number(args.trim())
          : NaN;
        if (!Number.isSafeInteger(id)) {
          ctx.ui.notify(
            "Usage: /copy-code <ID>. Use the number in [copy:ID].",
            "error",
          );
          return;
        }
        await copy(id, ctx);
      },
    });
    pi.on("session_start", (_event, ctx) => {
      if (ctx.mode !== "tui") stop();
      else {
        currentContext = ctx;
        if (!buttons)
          ctx.ui.notify(
            "Code-copy buttons are unavailable in this Pi version.",
            "warning",
          );
      }
    });
    pi.on("session_tree", () => buttons?.clear());
    pi.on("session_shutdown", stop);

    function stop(): void {
      active = false;
      currentContext = undefined;
      buttons?.dispose();
    }
    async function copy(id: number, ctx: ExtensionContext): Promise<void> {
      const text = buttons?.text(id);
      if (text === undefined) {
        ctx.ui.notify(
          `Unknown code block ${id}. Use a visible [copy:ID] button.`,
          "error",
        );
        return;
      }
      try {
        await clipboard(text);
        if (active) ctx.ui.notify(`Copied code ${id}.`, "info");
      } catch {
        if (active)
          ctx.ui.notify("Could not copy code to the clipboard.", "error");
      }
    }
  };
}

export default createCodeCopy();
