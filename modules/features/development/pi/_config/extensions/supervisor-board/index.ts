import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { renderTable, type Theme } from "../pinned-table/index.ts";
import { applyPatches, type Board, boardText, emptyBoard, restoreBoard, toTable, unseenSenders, visibleRows } from "./board.ts";
import { collectDrafts, collectHcom, type HcomFacts } from "./facts.ts";

// A supervisor's view of its hcom agents: one row per agent.
// The supervisor sets the item, note and PRs; the extension keeps the state and mode current.
const ENTRY = "supervisor-board";
const WIDGET = "supervisor-board";
export const HCOM_INTERVAL_MS = 30_000;
export const PR_INTERVAL_MS = 5 * 60_000;

export const BOARD_DESCRIPTION = [
	"Keep a pinned board of the hcom agents you supervise, one row per agent.",
	"Every live agent you launched gets a row by itself. Add an agent you took over by naming it. Exited agents drop off.",
	"The extension shows each agent's mode (window or headless), its state (working, needs you, in review when all its PRs left draft, or idle), and the time in that state.",
	"You set the item, a note such as 'waits on PR3', and the agent's PR or output links. Send only the agents that changed.",
	"An empty string or list clears a field. remove hides an agent until it is launched again; clear removes the whole board.",
	"The result shows the board as the user sees it.",
].join(" ");

export const PING_DESCRIPTION =
	"Ask every agent on your supervisor board for a short status update, with one hcom request. Update the board from the replies.";

export default function (pi: ExtensionAPI) {
	let board: Board = emptyBoard();
	let hcom: HcomFacts | undefined;
	let drafts = new Map<string, boolean>();
	let reminded = 0;
	let ctx: ExtensionContext | undefined;
	let timers: ReturnType<typeof setInterval>[] = [];

	function render() {
		if (!ctx?.hasUI) return;
		const table = toTable(board, hcom, drafts, Date.now());
		if (!table.rows.length && !board.title) {
			ctx.ui.setWidget(WIDGET, undefined);
			return;
		}
		ctx.ui.setWidget(WIDGET, (_tui: unknown, theme: Theme) => ({
			render: (width: number) => renderTable(table, width, theme, (text) => theme.fg("thinkingHigh", text)),
			invalidate: () => {},
		}));
	}

	async function refreshHcom() {
		if (!ctx) return;
		try {
			hcom = (await collectHcom(pi.exec.bind(pi), ctx.sessionManager.getSessionId(), Date.now())) ?? hcom;
		} catch {
			// Keep the last facts; the next poll tries again.
		}
		render();
	}

	async function refreshDrafts() {
		const urls = visibleRows(board, hcom).flatMap((row) => row.prs ?? []);
		if (!urls.length) return;
		try {
			drafts = await collectDrafts(pi.exec.bind(pi), urls);
		} catch {
			// Keep the last facts.
		}
		render();
	}

	function stopTimers() {
		for (const timer of timers) clearInterval(timer);
		timers = [];
	}

	pi.on("session_start", (_event, startCtx) => {
		stopTimers();
		ctx = startCtx;
		board = emptyBoard();
		hcom = undefined;
		drafts = new Map();
		for (const entry of startCtx.sessionManager.getEntries()) {
			if (entry.type === "custom" && entry.customType === ENTRY) board = restoreBoard(entry.data);
		}
		reminded = board.seenMessageId;
		if (!startCtx.hasUI) return;
		timers = [setInterval(() => void refreshHcom(), HCOM_INTERVAL_MS), setInterval(() => void refreshDrafts(), PR_INTERVAL_MS)];
		for (const timer of timers) (timer as { unref?: () => void }).unref?.();
		render();
		void refreshHcom().then(refreshDrafts);
	});

	pi.on("session_shutdown", () => {
		stopTimers();
		ctx = undefined;
	});

	// Remind the supervisor once per new message from an agent on the board that it has not put on the board yet.
	pi.on("before_agent_start", async () => {
		await refreshHcom();
		const fresh = unseenSenders(board, hcom).filter((name) => (hcom?.senders.get(name)?.id ?? 0) > reminded);
		if (!fresh.length) return;
		reminded = Math.max(reminded, ...fresh.map((name) => hcom!.senders.get(name)!.id));
		return {
			message: {
				customType: ENTRY,
				content: `Supervisor board: ${fresh.join(", ")} messaged you since your last board_update. Update their rows if the state changed.`,
				display: false,
			},
		};
	});

	pi.registerTool({
		name: "board_update",
		label: "Board update",
		description: BOARD_DESCRIPTION,
		executionMode: "sequential",
		parameters: Type.Object({
			rows: Type.Optional(
				Type.Array(
					Type.Object({
						agent: Type.String({ description: "hcom name of the agent. One row per agent." }),
						item: Type.Optional(Type.String({ description: "The agent's work in plain words." })),
						note: Type.Optional(Type.String({ description: "What blocks it or what comes next, such as 'waits on PR3'." })),
						prs: Type.Optional(Type.Array(Type.String(), { description: "The agent's PR URLs or other output links. Replaces the list." })),
						remove: Type.Optional(Type.Boolean({ description: "Hide this agent until it is launched again." })),
					}),
				),
			),
			title: Type.Optional(Type.String({ description: "One line above the board, such as the phase." })),
			footer: Type.Optional(Type.String({ description: "One dim line below the rows, such as later work." })),
			clear: Type.Optional(Type.Boolean({ description: "Remove the whole board and its rows." })),
		}),
		async execute(_toolCallId, params, _signal, _onUpdate, toolCtx) {
			ctx = toolCtx;
			await refreshHcom();
			const launchIds = new Map([...(hcom?.agents ?? [])].map(([name, fact]) => [name, fact.launchId ?? 0]));
			const knownPrs = new Set(board.rows.flatMap((row) => row.prs ?? []));
			let next = params.clear ? emptyBoard() : applyPatches(board, params.rows ?? [], Date.now(), launchIds);
			if (params.clear) next.hidden = Object.fromEntries(launchIds);
			if (params.title !== undefined) next = { ...next, title: params.title || undefined };
			if (params.footer !== undefined) next = { ...next, footer: params.footer || undefined };
			for (const message of hcom?.senders.values() ?? []) next.seenMessageId = Math.max(next.seenMessageId, message.id);
			board = next;
			reminded = Math.max(reminded, board.seenMessageId);
			pi.appendEntry(ENTRY, board);
			if (board.rows.some((row) => row.prs?.some((url) => !knownPrs.has(url)))) await refreshDrafts();
			render();
			const text = params.clear ? "Removed the supervisor board." : boardText(board, hcom, drafts, Date.now());
			return { content: [{ type: "text", text }], details: {} };
		},
	});

	pi.registerTool({
		name: "board_ping",
		label: "Board ping",
		description: PING_DESCRIPTION,
		executionMode: "sequential",
		parameters: Type.Object({
			message: Type.Optional(Type.String({ description: "The question. Default: a request for a short status update." })),
		}),
		async execute(_toolCallId, params, _signal, _onUpdate, toolCtx) {
			ctx = toolCtx;
			await refreshHcom();
			const agents = hcom ? visibleRows(board, hcom).map((row) => row.agent) : [];
			const text = (value: string) => ({ content: [{ type: "text" as const, text: value }], details: {} });
			if (!hcom?.self) return text("Not sent: this session has no hcom name.");
			if (!agents.length) return text("Not sent: no live agent on the board.");
			const question =
				params.message ??
				"Supervisor check-in: reply with a short status. What is done, what you do now, and what blocks you.";
			const result = await pi.exec(
				"hcom",
				["send", ...agents.map((agent) => `@${agent}`), "--intent", "request", "--name", hcom.self, "--", question],
				{ timeout: 15_000 },
			);
			if (result.code !== 0) return text(`hcom send failed: ${(result.stderr || result.stdout).trim()}`);
			return text(`Asked ${agents.join(", ")} for a status update. End your turn to receive the replies.`);
		},
	});
}
