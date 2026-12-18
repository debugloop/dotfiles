import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { StringEnum } from "@earendil-works/pi-ai";
import { Type } from "typebox";

// Ring the terminal bell when the agent finishes or asks a question.
// The terminal turns the bell into a window-urgency hint.
// PI_BELL=0 turns the bell off, for example for an agent that reports to an integrator.
// The bell tool lets a session turn off the end-of-turn bell and ring by hand instead.
const STATE_ENTRY = "bell-state";

export default function (pi: ExtensionAPI) {
	let ringOnTurnEnd = true;

	function ringBell(ctx: { hasUI: boolean }) {
		if (!ctx.hasUI || process.env.PI_BELL === "0") return;
		process.stdout.write("\x07");
	}

	pi.on("session_start", (_event, ctx) => {
		ringOnTurnEnd = true;
		for (const entry of ctx.sessionManager.getEntries()) {
			if (entry.type === "custom" && entry.customType === STATE_ENTRY) {
				ringOnTurnEnd = (entry.data as { ringOnTurnEnd: boolean }).ringOnTurnEnd;
			}
		}
	});

	pi.on("agent_end", (_event, ctx) => {
		if (ringOnTurnEnd) ringBell(ctx);
	});
	// A questionnaire call that only withdraws questions asks nothing, so it does not ring.
	pi.on("tool_call", (event, ctx) => {
		if (event.toolName !== "questionnaire") return;
		const questions = (event.input as { questions?: unknown[] } | undefined)?.questions;
		if (Array.isArray(questions) && questions.length > 0) ringBell(ctx);
	});

	pi.registerTool({
		name: "bell",
		label: "Bell",
		description:
			"Control the terminal bell, which marks this window as urgent for the user. " +
			"By default the bell rings at the end of every turn and when questionnaire runs. " +
			"Use 'auto_off' when most turns do not need the user, for example in a supervisor that wakes on background jobs. " +
			"Then use 'ring' only when the user must act. questionnaire always rings. " +
			"'auto_on' restores the default. The setting persists in this session.",
		parameters: Type.Object({
			action: StringEnum(["ring", "auto_off", "auto_on"] as const, {
				description: "ring: ring the bell now. auto_off: no bell at the end of a turn. auto_on: bell at the end of every turn.",
			}),
		}),
		async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
			if (params.action === "ring") {
				ringBell(ctx);
				return { content: [{ type: "text", text: "Bell rung." }], details: {} };
			}
			ringOnTurnEnd = params.action === "auto_on";
			pi.appendEntry(STATE_ENTRY, { ringOnTurnEnd });
			return {
				content: [{ type: "text", text: `End-of-turn bell is ${ringOnTurnEnd ? "on" : "off"}.` }],
				details: {},
			};
		},
	});
}
