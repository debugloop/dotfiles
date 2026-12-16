// The board model: one row per agent. The supervisor sets the item, note and PRs; hcom and GitHub give the state.
import type { Row, Table, Tone } from "../pin-table/index.ts";
import type { AgentFact, HcomFacts } from "./facts.ts";

/** What the supervisor sets for one agent. The extension adds the facts when it renders. */
export interface BoardRow {
	agent: string;
	item?: string;
	note?: string;
	/** When the supervisor last changed the note, in ms. */
	noteAt?: number;
	/** Pull request URLs or other output links. */
	prs?: string[];
}

export interface Board {
	title?: string;
	footer?: string;
	rows: BoardRow[];
	/** Agents the supervisor removed, with the launch event id at that time. A new launch shows them again. */
	hidden: Record<string, number>;
	/** Highest hcom message id the supervisor had seen when it last called board_update. */
	seenMessageId: number;
}

export interface RowPatch {
	agent: string;
	item?: string;
	note?: string;
	prs?: string[];
	remove?: boolean;
}

export type State = "needs you" | "working" | "in review" | "idle";

/** Daniel's colour model: green working, yellow needs you, grey in review, white idle. */
export const STATE_TONES: Record<State, Tone> = {
	"needs you": "warning",
	working: "success",
	"in review": "muted",
	idle: "normal",
};

export function emptyBoard(): Board {
	return { rows: [], hidden: {}, seenMessageId: 0 };
}

/** Reads a saved board, including the v1 shape with one row per key and a single `pr`. */
export function restoreBoard(data: unknown): Board {
	const saved = (data ?? {}) as Partial<Board> & { rows?: Array<BoardRow & { pr?: string }> };
	const board: Board = { ...emptyBoard(), title: saved.title, footer: saved.footer, seenMessageId: saved.seenMessageId ?? 0 };
	board.hidden = { ...(saved.hidden ?? {}) };
	for (const old of saved.rows ?? []) {
		if (!old.agent) continue;
		let row = board.rows.find((candidate) => candidate.agent === old.agent);
		if (!row) {
			row = { agent: old.agent, item: old.item, note: old.note, noteAt: old.noteAt };
			board.rows.push(row);
		}
		const prs = [...(old.prs ?? []), ...(old.pr ? [old.pr] : [])].filter((url) => !row.prs?.includes(url));
		if (prs.length) row.prs = [...(row.prs ?? []), ...prs];
	}
	return board;
}

/**
 * Applies row patches by agent. A field given as an empty string or empty list clears it.
 * `remove` drops the row and hides the agent until hcom launches it again.
 */
export function applyPatches(board: Board, patches: RowPatch[], now: number, launchIds: Map<string, number> = new Map()): Board {
	const rows = board.rows.map((row) => ({ ...row }));
	const hidden = { ...board.hidden };
	for (const patch of patches) {
		const index = rows.findIndex((row) => row.agent === patch.agent);
		if (patch.remove) {
			if (index >= 0) rows.splice(index, 1);
			hidden[patch.agent] = launchIds.get(patch.agent) ?? 0;
			continue;
		}
		delete hidden[patch.agent];
		const row: BoardRow = index >= 0 ? rows[index] : { agent: patch.agent };
		if (patch.item !== undefined) {
			if (patch.item) row.item = patch.item;
			else delete row.item;
		}
		if (patch.prs !== undefined) {
			if (patch.prs.length) row.prs = [...new Set(patch.prs)];
			else delete row.prs;
		}
		if (patch.note !== undefined && patch.note !== row.note) {
			if (patch.note) {
				row.note = patch.note;
				row.noteAt = now;
			} else {
				delete row.note;
				delete row.noteAt;
			}
		}
		if (index < 0) rows.push(row);
	}
	return { ...board, rows, hidden };
}

/**
 * The rows on screen: set rows of live agents, then live agents the supervisor launched that have no row.
 * Exited agents drop off. A removed agent stays off until its next launch.
 */
export function visibleRows(board: Board, hcom: HcomFacts | undefined): BoardRow[] {
	if (!hcom) return board.rows;
	const shown = board.rows.filter((row) => hcom.agents.has(row.agent));
	const set = new Set(board.rows.map((row) => row.agent));
	const launched = [...hcom.agents]
		.filter(([name, fact]) => {
			if (!hcom.self || fact.launcher !== hcom.self || set.has(name)) return false;
			const hiddenAt = board.hidden[name];
			return hiddenAt === undefined || (fact.launchId ?? 0) > hiddenAt;
		})
		.sort(([, a], [, b]) => (a.launchId ?? 0) - (b.launchId ?? 0))
		.map(([agent]) => ({ agent }));
	return [...shown, ...launched];
}

export function agentState(fact: AgentFact | undefined, prs: string[] | undefined, drafts: Map<string, boolean>): State {
	if (fact?.status === "blocked" || fact?.context === "tool:questionnaire") return "needs you";
	if (fact?.status === "active") return "working";
	const pulls = (prs ?? []).filter((url) => /\/pull\/\d+/.test(url));
	if (pulls.length && pulls.every((url) => drafts.get(url) === false)) return "in review";
	return "idle";
}

/** Short age such as `4m`, `1h15m` or `2d`. */
export function age(ms: number): string {
	const minutes = Math.max(0, Math.floor(ms / 60_000));
	if (minutes < 60) return `${minutes}m`;
	const hours = Math.floor(minutes / 60);
	if (hours < 24) return minutes % 60 ? `${hours}h${minutes % 60}m` : `${hours}h`;
	return `${Math.floor(hours / 24)}d`;
}

function linkLabel(url: string): string {
	const pr = /github\.com\/[^/]+\/([^/]+)\/pull\/(\d+)/.exec(url);
	if (pr) return pr[1] === process.env.PI_PRIMARY_REPO ? `#${pr[2]}` : `${pr[1]}#${pr[2]}`;
	return url.replace(/[?#].*$/, "").replace(/\/+$/, "").split("/").pop() || url;
}

interface Line {
	agent: string;
	/** The agent name without its hcom tag, which names the supervisor and repeats on every row. */
	label: string;
	children: number;
	mode: string;
	state: State;
	since: string;
	item: string;
	note: string;
	links: Array<{ label: string; url: string }>;
}

function lines(board: Board, hcom: HcomFacts | undefined, drafts: Map<string, boolean>, now: number): Line[] {
	return visibleRows(board, hcom).map((row) => {
		const fact = hcom?.agents.get(row.agent);
		return {
			agent: row.agent,
			label: fact?.baseName ?? row.agent,
			children: fact?.children ?? 0,
			mode: fact ? (fact.headless ? "headless" : "window") : "?",
			state: agentState(fact, row.prs, drafts),
			since: fact?.since === undefined ? "" : age(now - fact.since),
			item: row.item ?? "",
			note: row.note ? `${row.note} · ${age(now - (row.noteAt ?? now))}` : "",
			links: (row.prs ?? []).map((url) => ({ label: linkLabel(url), url })),
		};
	});
}

export const COLUMNS = ["Agent", "Mode", "State", "Since", "Item", "Note", "PRs"];

export function toTable(board: Board, hcom: HcomFacts | undefined, drafts: Map<string, boolean>, now: number): Table {
	const rows: Row[] = lines(board, hcom, drafts, now).map((line) => ({
		cells: [
			`[${line.label}](hcom-focus://${line.agent})${line.children ? ` (${line.children})` : ""}`,
			line.mode,
			line.state,
			line.since,
			line.item,
			line.note,
			line.links.map((link) => `[${link.label}](${link.url})`).join(" "),
		],
		tone: STATE_TONES[line.state],
	}));
	return { title: board.title, columns: COLUMNS, rows, footer: board.footer, flex: "Note" };
}

/** The board as plain text, so the supervisor sees what the user sees. */
export function boardText(board: Board, hcom: HcomFacts | undefined, drafts: Map<string, boolean>, now: number): string {
	const rows = lines(board, hcom, drafts, now);
	if (!rows.length) return "Supervisor board: no rows.";
	const text = rows.map((line) =>
		[
			`${line.label}${line.children ? ` (${line.children})` : ""}`,
			line.mode,
			line.since ? `${line.state} ${line.since}` : line.state,
			line.item,
			line.note,
			line.links.map((link) => link.label).join(" "),
		]
			.filter(Boolean)
			.join(" | "),
	);
	const attention = rows.filter((line) => line.state === "needs you").map((line) => line.label);
	return [
		`Supervisor board${board.title ? ` "${board.title}"` : ""}: ${rows.length} rows.`,
		...text.map((line) => `- ${line}`),
		...(attention.length ? [`Needs the user: ${attention.join(", ")}.`] : []),
		...(board.footer ? [`Footer: ${board.footer}`] : []),
	].join("\n");
}

/** Agents on the board that sent the supervisor a message after its last board_update. */
export function unseenSenders(board: Board, hcom: HcomFacts | undefined): string[] {
	if (!hcom) return [];
	const agents = new Set(visibleRows(board, hcom).map((row) => row.agent));
	return [...hcom.senders]
		.filter(([name, message]) => agents.has(name) && message.id > board.seenMessageId)
		.map(([name]) => name)
		.sort();
}
