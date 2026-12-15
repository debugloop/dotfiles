import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";

export default function (pi: ExtensionAPI) {
  pi.registerTool({
    name: "rename_session",
    label: "Rename session",
    description: "Set the display name of the current Pi session, like /name.",
    parameters: Type.Object({
      name: Type.String({ description: "New display name for this session" }),
    }),
    async execute(_toolCallId, { name }) {
      const sessionName = name.trim();
      if (!sessionName) {
        throw new Error("Enter a non-empty session name.");
      }

      pi.setSessionName(sessionName);
      return {
        content: [{ type: "text", text: `Renamed session to "${sessionName}".` }],
        details: { name: sessionName },
      };
    },
  });
}
