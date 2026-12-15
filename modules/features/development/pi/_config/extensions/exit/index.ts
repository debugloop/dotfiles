import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";

export const EXIT_DESCRIPTION = [
  "Quit this Pi session once the current turn ends.",
  "Use it only when the user, bigboss, or your supervisor asks you to exit, or a rule they gave you allows it.",
  "Send any final hcom message before you call it. An hcom-managed window closes when Pi quits.",
].join(" ");

export default function (pi: ExtensionAPI) {
  pi.registerTool({
    name: "exit",
    label: "Exit",
    description: EXIT_DESCRIPTION,
    parameters: Type.Object({}),
    async execute(_toolCallId, _params, _signal, _onUpdate, ctx) {
      ctx.shutdown();
      return {
        content: [{ type: "text", text: "Pi quits when this turn ends. Finish the turn without further tool calls." }],
        details: {},
      };
    },
  });
}
