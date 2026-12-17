import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { StringEnum } from "@earendil-works/pi-ai";
import { hyperlink, truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import { Type } from "typebox";

// Pins tables above the editor, where they stay visible while the chat scrolls.
// The agent sends rows as data; this extension fits them to the terminal width on every render.
// Each table has its own key, so several skills can pin tables at the same time.
// Board extensions emit `pin-table:show` on pi.events
// with `{key, table}` (no table removes it). Those tables are not saved: the wrapper owns its state
// and emits again on session_start.
// The entry type keeps the old extension name, so tables saved before the rename still restore.
const STATE_ENTRY = "pinned-table";
const GAP = "  ";
export const TONES = ["normal", "accent", "muted", "success", "warning", "error"] as const;
export type Tone = (typeof TONES)[number];

export interface Row {
	/** Stable id for updates of single rows. Not shown. */
	id?: string;
	cells: string[];
	tone?: Tone;
	tones?: string[];
}

export interface Table {
	title?: string;
	columns: string[];
	rows: Row[];
	footer?: string;
	valueTones?: Record<string, string>;
	flex?: string;
	right?: string[];
}

export type Theme = {
	fg(color: string, text: string): string;
	bold(text: string): string;
	underline(text: string): string;
};

// Cells may hold `[text](url)` links and `**bold**`. Width counts the visible text only.
function cellText(cell: string): string {
	return cell.replace(/\[([^\]]*)\]\([^)]*\)/g, "$1").replace(/\*\*([^*]*)\*\*/g, "$1");
}

function renderCell(cell: string, width: number, theme: Theme, right = false): string {
	const plain = cellText(cell);
	if (visibleWidth(plain) > width) {
		const lead = /^\[([^\]]*)\]\(([^)]*)\)/.exec(cell);
		const rest = lead ? cellText(cell.slice(lead[0].length)) : "";
		if (lead && rest && visibleWidth(lead[1]) < width) {
			const tail = truncateToWidth(rest, width - visibleWidth(lead[1]), "…");
			const text = hyperlink(theme.fg("mdLink", lead[1]), lead[2]) + tail;
			return text + " ".repeat(Math.max(0, width - visibleWidth(lead[1]) - visibleWidth(tail)));
		}
		const short = truncateToWidth(plain, width, "…");
		return lead ? hyperlink(theme.fg("mdLink", short), lead[2]) : short;
	}
	const styled = cell
		.replace(/\[([^\]]*)\]\(([^)]*)\)/g, (_m, text: string, url: string) =>
			hyperlink(theme.fg("mdLink", text), url),
		)
		.replace(/\*\*([^*]*)\*\*/g, (_m, text: string) => theme.bold(text));
	const pad = " ".repeat(width - visibleWidth(plain));
	return right ? pad + styled : styled + pad;
}

const FLEX_MIN = 12;

// With a flex column, that column takes the spare width and shrinks first, down to FLEX_MIN.
// Then the widest columns shrink until the row fits.
function fitWidths(table: Table, width: number): number[] {
	const widths = table.columns.map((name, i) =>
		Math.max(visibleWidth(name), ...table.rows.map((row) => visibleWidth(cellText(row.cells[i] ?? "")))),
	);
	const total = () => widths.reduce((a, b) => a + b, 0) + GAP.length * (widths.length - 1);
	const flex = table.flex === undefined ? -1 : table.columns.indexOf(table.flex);
	if (flex >= 0) {
		const others = total() - widths[flex];
		widths[flex] = Math.max(Math.min(FLEX_MIN, widths[flex]), width - others);
	}
	while (total() > width) {
		const widest = widths.indexOf(Math.max(...widths));
		if (widths[widest] <= 3) break;
		widths[widest]--;
	}
	return widths;
}

// A cell tone wins over a value tone, and a value tone over the row tone. Link cells keep the link color.
// A detail in parentheses after plain text, such as `done ([hiro](url))`, stays out of the tone.
function toned(text: string, tone: string | undefined, theme: Theme): string {
	if (!tone || tone === "normal" || !(TONES as readonly string[]).includes(tone)) return text;
	const head = /^[^\x1b(\[*]+?(?= \()/.exec(text)?.[0];
	return head ? theme.fg(tone, head) + text.slice(head.length) : theme.fg(tone, text);
}

// Spreads the spare columns over the gaps, so the table spans the full width.
function gaps(widths: number[], width: number): string[] {
	const count = widths.length - 1;
	if (count <= 0) return [];
	const spare = Math.max(0, width - widths.reduce((a, b) => a + b, 0) - GAP.length * count);
	return Array.from({ length: count }, (_, i) =>
		" ".repeat(GAP.length + Math.floor(spare / count) + (i < spare % count ? 1 : 0)),
	);
}

/**
 * Replaces the rows whose id matches an upserted row, appends upserted rows with a new id, and drops
 * the rows with a removed id. Rows without an id stay. Returns a new table.
 */
export function patchRows(table: Table, upsert: Row[] = [], remove: string[] = []): Table {
	const gone = new Set(remove);
	const rows = table.rows.filter((row) => row.id === undefined || !gone.has(row.id));
	for (const row of upsert) {
		const index = row.id === undefined ? -1 : rows.findIndex((old) => old.id === row.id);
		if (index >= 0) rows[index] = row;
		else rows.push(row);
	}
	return { ...table, rows };
}

/** Renders a table to terminal lines at the given width. Wrappers such as supervisor-board reuse it. */
export function renderTable(table: Table, width: number, theme: Theme, border: (text: string) => string): string[] {
	const widths = fitWidths(table, width);
	const right = table.columns.map((name) => table.right?.includes(name) ?? false);
	const spacing = table.flex !== undefined && table.columns.includes(table.flex) ? [] : gaps(widths, width);
	const join = (cells: string[]) =>
		truncateToWidth(cells.map((cell, i) => cell + (spacing[i] ?? GAP)).join("").trimEnd(), width);
	const lines: string[] = [border("─".repeat(width))];
	if (table.title) lines.push(truncateToWidth(theme.bold(theme.fg("accent", table.title)), width));
	lines.push(theme.fg("muted", join(table.columns.map((name, i) => renderCell(name, widths[i], theme, right[i])))));
	for (const row of table.rows) {
		lines.push(
			join(
				row.cells.map((cell, i) =>
					toned(
						renderCell(cell, widths[i], theme, right[i]),
						row.tones?.[i] || table.valueTones?.[cellText(cell)] || row.tone,
						theme,
					),
				),
			),
		);
	}
	if (table.footer) lines.push(truncateToWidth(theme.fg("dim", table.footer), width));
	return lines;
}

// Pi moves a replaced widget to the end. Render all tables in one widget so polling
// either board cannot move it past the other one.
function tableWidget(tables: Table[]) {
	return (_tui: unknown, theme: Theme) => ({
		render: (width: number) => tables.flatMap((table) => renderTable(table, width, theme, (text) => theme.fg("thinkingHigh", text))),
		invalidate: () => {},
	});
}

const rowSchema = Type.Object({
	id: Type.Optional(Type.String({ description: "Stable row id, such as a PR or a ticket. Needed to update or remove the row later." })),
	cells: Type.Array(Type.String()),
	tone: Type.Optional(StringEnum(TONES)),
	tones: Type.Optional(
		Type.Array(Type.String(), {
			description: "Tone per cell, in column order, such as [\"success\"] for the first cell only. Empty strings for none.",
		}),
	),
});

export const SHOW_EVENT = "pin-table:show";

export default function (pi: ExtensionAPI) {
	const tables = new Map<string, Table>();
	const shown = new Map<string, Table>();
	let ui: { hasUI: boolean; ui: any } | undefined;

	function show(ctx: { hasUI: boolean; ui: any }) {
		if (!ctx.hasUI) return;
		const ordered = [...tables.values()];
		for (const [key, table] of shown) {
			if (key !== "pr-board" && key !== "supervisor-board") ordered.push(table);
		}
		for (const key of ["pr-board", "supervisor-board"]) {
			const table = shown.get(key);
			if (table) ordered.push(table);
		}
		ctx.ui.setWidget("pin-tables", ordered.length ? tableWidget(ordered) : undefined);
	}

	pi.events?.on(SHOW_EVENT, (data) => {
		const { key, table } = data as { key: string; table?: Table };
		if (table) shown.set(key, table);
		else shown.delete(key);
		if (ui) show(ui);
	});

	pi.on("session_start", (_event, ctx) => {
		ui = ctx;
		tables.clear();
		for (const entry of ctx.sessionManager.getEntries()) {
			if (entry.type !== "custom" || entry.customType !== STATE_ENTRY) continue;
			const { key, table } = entry.data as { key: string; table?: Table };
			if (table) tables.set(key, table);
			else tables.delete(key);
		}
		show(ctx);
	});

	pi.registerTool({
		name: "pin_table",
		label: "Pin table",
		description:
			"Pin a compact table above the editor. It stays visible while the chat scrolls and fits the terminal width. " +
			"Use it for a status board that changes over a long session, such as the PRs a supervisor watches. " +
			"Call it again with the same key and columns to replace the table. " +
			"To change single rows, give rows an id and later send only upsert and remove, without columns. " +
			"A call with neither columns nor upsert nor remove removes the table. " +
			"Cells may hold [text](url) links and **bold**. A row tone colors the whole row; tones color single cells of a row; " +
			"valueTones color cells by their text. " +
			"Keep it small: a few columns and one row per item. The table persists in the session.",
		parameters: Type.Object({
			key: Type.String({ description: "Table id, such as 'pr-babysit'. One table per key." }),
			title: Type.Optional(Type.String({ description: "One line above the header." })),
			columns: Type.Optional(Type.Array(Type.String(), { description: "Header cells. Omit to remove the table." })),
			rows: Type.Optional(Type.Array(rowSchema, { description: "All rows, with columns. Replaces the table." })),
			upsert: Type.Optional(
				Type.Array(rowSchema, { description: "Without columns: rows that replace the rows with the same id, or are appended." }),
			),
			remove: Type.Optional(Type.Array(Type.String(), { description: "Without columns: ids of rows to remove." })),
			footer: Type.Optional(Type.String({ description: "One dim line below the rows, such as 'Excluded: #N'." })),
			flex: Type.Optional(
				Type.String({
					description: "Name of one column, such as a title, that fills the spare width and is cut first when space runs out.",
				}),
			),
			right: Type.Optional(
				Type.Array(Type.String(), { description: "Names of columns whose cells align to the right." }),
			),
			valueTones: Type.Optional(
				Type.Record(Type.String(), StringEnum(TONES), {
					description: "Tone for every cell whose text equals the key, such as {\"red\": \"error\"}. Wins over the row tone.",
				}),
			),
		}),
		async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
			const patching = params.upsert !== undefined || params.remove !== undefined;
			if (!params.columns?.length && patching) {
				const old = tables.get(params.key);
				if (!old) throw new Error(`No table ${params.key} to update: send columns and rows first.`);
				let table = patchRows(old, params.upsert, params.remove);
				for (const field of ["title", "footer", "flex", "right", "valueTones"] as const) {
					if (params[field] !== undefined) table = { ...table, [field]: params[field] || undefined };
				}
				tables.set(params.key, table);
				pi.appendEntry(STATE_ENTRY, { key: params.key, table });
				show(ctx);
				return {
					content: [{ type: "text", text: `Updated table ${params.key}: ${table.rows.length} rows.` }],
					details: {},
				};
			}
			if (!params.columns?.length) {
				tables.delete(params.key);
				pi.appendEntry(STATE_ENTRY, { key: params.key });
				show(ctx);
				return { content: [{ type: "text", text: `Removed table ${params.key}.` }], details: {} };
			}
			const table: Table = {
				title: params.title,
				columns: params.columns,
				rows: params.rows ?? [],
				footer: params.footer,
				valueTones: params.valueTones,
				flex: params.flex,
				right: params.right,
			};
			tables.set(params.key, table);
			pi.appendEntry(STATE_ENTRY, { key: params.key, table });
			show(ctx);
			return {
				content: [{ type: "text", text: `Pinned table ${params.key}: ${table.rows.length} rows.` }],
				details: {},
			};
		},
	});
}
