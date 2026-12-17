import assert from "node:assert/strict";
import { test } from "node:test";
import pinTable, { patchRows } from "../index.ts";

const row = (id, text) => ({ id, cells: [text] });

test("patchRows replaces, appends and removes rows by id and keeps rows without one", () => {
	const table = { columns: ["A"], rows: [row("1", "one"), { cells: ["plain"] }, row("2", "two")] };
	const next = patchRows(table, [row("2", "TWO"), row("3", "three")], ["1"]);
	assert.deepEqual(next.rows.map((r) => r.cells[0]), ["plain", "TWO", "three"]);
	assert.deepEqual(table.rows.map((r) => r.cells[0]), ["one", "plain", "two"], "the input stays unchanged");
});

function host() {
	const tools = new Map();
	const handlers = new Map();
	const entries = [];
	const widgets = new Map();
	pinTable({
		registerTool: (tool) => tools.set(tool.name, tool),
		on: (name, handler) => handlers.set(name, handler),
		appendEntry: (customType, data) => entries.push({ type: "custom", customType, data: structuredClone(data) }),
	});
	const ctx = {
		hasUI: true,
		ui: { setWidget: (key, factory) => (factory ? widgets.set(key, factory) : widgets.delete(key)) },
		sessionManager: { getEntries: () => entries },
	};
	const pin = (params) => tools.get("pin_table").execute("id", params, undefined, undefined, ctx);
	return { pin, handlers, entries, widgets, ctx };
}

test("pin_table updates single rows, restores them in a new session, and removes the table", async () => {
	const { pin, handlers, entries, widgets, ctx } = host();
	await assert.rejects(pin({ key: "t", upsert: [row("1", "x")] }), /No table t/);
	await pin({ key: "t", columns: ["A"], rows: [row("1", "one"), row("2", "two")], footer: "f" });
	const result = await pin({ key: "t", upsert: [row("1", "ONE")], remove: ["2"], footer: "" });
	assert.equal(result.content[0].text, "Updated table t: 1 rows.");
	assert.deepEqual(entries.at(-1).data.table.rows, [row("1", "ONE")]);
	assert.equal(entries.at(-1).data.table.footer, undefined);
	assert.equal(entries.at(-1).customType, "pinned-table", "the entry type stays readable by older sessions");
	widgets.clear();
	handlers.get("session_start")({}, ctx);
	assert.ok(widgets.get("pin-tables"), "restored after reload");
	await pin({ key: "t" });
	assert.equal(widgets.get("pin-tables"), undefined);
});

test("another extension shows and removes a table over the event bus, without a saved entry", () => {
	const listeners = new Map();
	const widgets = new Map();
	const entries = [];
	const handlers = new Map();
	pinTable({
		registerTool: () => {},
		on: (name, handler) => handlers.set(name, handler),
		appendEntry: (customType, data) => entries.push({ customType, data }),
		events: { on: (channel, handler) => listeners.set(channel, handler) },
	});
	const ctx = { hasUI: true, ui: { setWidget: (key, f) => (f ? widgets.set(key, f) : widgets.delete(key)) }, sessionManager: { getEntries: () => [] } };
	listeners.get("pin-table:show")({ key: "pr-board", table: { columns: ["A"], rows: [row("1", "x")] } });
	assert.equal(widgets.size, 0, "no UI before the session starts");
	handlers.get("session_start")({}, ctx);
	const emit = listeners.get("pin-table:show");
	const update = (key, title) => emit({ key, table: { title, columns: ["A"], rows: [row("1", "x")] } });
	const titles = () => {
		const theme = { fg: (_, text) => text, bold: (text) => text };
		return widgets.get("pin-tables")(null, theme).render(80).filter((line) => line.startsWith("Board"));
	};
	update("supervisor-board", "Board agents");
	update("generic", "Board generic");
	update("pr-board", "Board PRs");
	assert.deepEqual(titles(), ["Board generic", "Board PRs", "Board agents"]);
	update("supervisor-board", "Board agents updated");
	update("generic", "Board generic updated");
	assert.deepEqual(titles(), ["Board generic updated", "Board PRs", "Board agents updated"]);
	emit({ key: "supervisor-board" });
	emit({ key: "generic" });
	assert.deepEqual(titles(), ["Board PRs"]);
	listeners.get("pin-table:show")({ key: "pr-board" });
	assert.equal(widgets.get("pin-tables"), undefined);
	assert.equal(entries.length, 0);
});
