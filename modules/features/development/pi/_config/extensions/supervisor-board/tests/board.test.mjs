import assert from "node:assert/strict";
import { test } from "node:test";
import { age, agentState, applyPatches, boardText, emptyBoard, restoreBoard, toTable, unseenSenders, visibleRows } from "../board.ts";
import { collectDrafts, collectHcom, prQuery } from "../facts.ts";
import supervisorBoard from "../index.ts";

const NOW = Date.parse("2026-12-11T12:00:00Z");
const MIN = 60_000;
process.env.PI_PRIMARY_REPO = "project";
const PR = (n, repo = "project") => `https://github.com/example/${repo}/pull/${n}`;

function agent(fields = {}) {
	return { status: "listening", context: "", headless: false, children: 0, ...fields };
}

function facts(agents, { senders = {}, self = "kale" } = {}) {
	return { self, agents: new Map(Object.entries(agents)), senders: new Map(Object.entries(senders)) };
}

test("patches change one row per agent, keep other fields, and clear with empty values", () => {
	let board = applyPatches(emptyBoard(), [{ agent: "rose", item: "Schema", note: "draft", prs: [PR(1)] }], NOW);
	board = applyPatches(board, [{ agent: "logo", item: "Mappers" }, { agent: "rose", prs: [PR(1), PR(2), PR(1)] }], NOW + MIN);
	assert.deepEqual(board.rows.map((row) => row.agent), ["rose", "logo"]);
	assert.deepEqual(board.rows[0].prs, [PR(1), PR(2)]);
	assert.equal(board.rows[0].noteAt, NOW, "an unchanged note keeps its age");
	board = applyPatches(board, [{ agent: "rose", note: "waits on PR3", item: "" }, { agent: "logo", remove: true }], NOW + 2 * MIN, new Map([["logo", 7]]));
	assert.deepEqual(board.rows.map((row) => row.agent), ["rose"], "remove applies, so the count drops");
	assert.equal(board.rows[0].item, undefined);
	assert.equal(board.rows[0].noteAt, NOW + 2 * MIN);
	assert.deepEqual(board.hidden, { logo: 7 });
	assert.deepEqual(applyPatches(board, [{ agent: "logo", item: "back" }], NOW).hidden, {}, "setting a row unhides the agent");
});

test("a v1 board restores as one row per agent, with its PRs merged", () => {
	const board = restoreBoard({
		title: "Wave 2",
		seenMessageId: 9,
		rows: [
			{ key: "pr1", item: "A", agent: "suki", pr: PR(1), tone: "muted", labels: ["full"] },
			{ key: "pr2", item: "B", agent: "suki", pr: PR(2) },
			{ key: "later", item: "Later" },
		],
	});
	assert.deepEqual(board.rows, [{ agent: "suki", item: "A", note: undefined, noteAt: undefined, prs: [PR(1), PR(2)] }]);
	assert.equal(board.seenMessageId, 9);
	assert.deepEqual(board.hidden, {});
});

test("ages are short", () => {
	assert.deepEqual([age(30_000), age(4 * MIN), age(75 * MIN), age(120 * MIN), age(50 * 60 * MIN)], ["0m", "4m", "1h15m", "2h", "2d"]);
});

const stateCases = [
	{ name: "a running turn is working", fact: agent({ status: "active" }), prs: [], state: "working" },
	{ name: "blocked needs you", fact: agent({ status: "blocked" }), prs: [], state: "needs you" },
	{ name: "an open questionnaire needs you", fact: agent({ status: "active", context: "tool:questionnaire" }), prs: [], state: "needs you" },
	{ name: "idle without PRs is idle", fact: agent(), prs: [], state: "idle" },
	{ name: "idle with a draft is idle", fact: agent(), prs: [PR(1), PR(2)], drafts: [[PR(1), false], [PR(2), true]], state: "idle" },
	{ name: "idle with all PRs out of draft is in review", fact: agent(), prs: [PR(1), PR(2)], drafts: [[PR(1), false], [PR(2), false]], state: "in review" },
	{ name: "an unknown draft flag is not in review", fact: agent(), prs: [PR(1)], drafts: [], state: "idle" },
	{ name: "a non-PR link does not count", fact: agent(), prs: [PR(1), "/tmp/report.md"], drafts: [[PR(1), false]], state: "in review" },
	{ name: "review feedback wakes it to working", fact: agent({ status: "active" }), prs: [PR(1)], drafts: [[PR(1), false]], state: "working" },
];

for (const { name, fact, prs, drafts = [], state } of stateCases) {
	test(`state: ${name}`, () => assert.equal(agentState(fact, prs, new Map(drafts)), state));
}

test("a row shows mode, state word and colour, time in state, launched agents, and PR links", () => {
	const board = applyPatches(emptyBoard(), [{ agent: "kale", item: "Add examples", note: "PR2 next", prs: [PR(7), PR(12, "docs")] }], NOW - 5 * MIN);
	const table = toTable(board, facts({ kale: agent({ status: "active", since: NOW - 4 * MIN, children: 3, headless: true }) }, { self: "mivu" }), new Map(), NOW);
	assert.deepEqual(table.rows[0].cells, [
		"[kale](hcom-focus://kale) (3)",
		"headless",
		"working",
		"4m",
		"Add examples",
		"PR2 next · 5m",
		`[#7](${PR(7)}) [docs#12](${PR(12, "docs")})`,
	]);
	assert.equal(table.rows[0].tone, "success");
});

test("a tagged agent shows without its tag, and its focus link keeps the full name", () => {
	const board = applyPatches(emptyBoard(), [{ agent: "mide-nara", item: "Update docs" }], NOW);
	const hcom = facts({ "mide-nara": agent({ baseName: "nara", status: "blocked" }) }, { self: "mide" });
	assert.equal(toTable(board, hcom, new Map(), NOW).rows[0].cells[0], "[nara](hcom-focus://mide-nara)");
	assert.equal(boardText(board, hcom, new Map(), NOW).split("\n").slice(1).join("\n"), "- nara | window | needs you | Update docs\nNeeds the user: nara.");
});

test("each state has Daniel's colour", () => {
	const board = applyPatches(emptyBoard(), ["a", "b", "c", "d"].map((agent) => ({ agent, prs: [PR(1)] })), NOW);
	const hcom = facts({ a: agent({ status: "active" }), b: agent({ status: "blocked" }), c: agent(), d: agent() });
	hcom.agents.get("d").context = "";
	const drafts = new Map([[PR(1), false]]);
	const table = toTable(applyPatches(board, [{ agent: "d", prs: [] }], NOW), hcom, drafts, NOW);
	assert.deepEqual(table.rows.map((row) => [row.cells[2], row.tone]), [
		["working", "success"],
		["needs you", "warning"],
		["in review", "muted"],
		["idle", "normal"],
	]);
});

test("rows: launched agents appear by themselves, exited agents drop off, removed agents return on relaunch", () => {
	let board = applyPatches(emptyBoard(), [{ agent: "rilo", item: "taken over" }, { agent: "gone", item: "exited" }], NOW);
	const hcom = facts({
		rilo: agent({ launcher: "user", launchId: 1 }),
		rose: agent({ launcher: "kale", launchId: 3 }),
		puma: agent({ launcher: "kale", launchId: 2 }),
		pr: agent({ launcher: "user", launchId: 4 }),
	});
	assert.deepEqual(visibleRows(board, hcom).map((row) => row.agent), ["rilo", "puma", "rose"]);
	board = applyPatches(board, [{ agent: "rose", remove: true }], NOW, new Map([["rose", 3]]));
	assert.deepEqual(visibleRows(board, hcom).map((row) => row.agent), ["rilo", "puma"]);
	hcom.agents.set("rose", agent({ launcher: "kale", launchId: 9 }));
	assert.deepEqual(visibleRows(board, hcom).map((row) => row.agent), ["rilo", "puma", "rose"]);
	assert.deepEqual(visibleRows(board, undefined).map((row) => row.agent), ["rilo", "gone"], "without hcom facts, keep the set rows");
});

test("board text shows the supervisor what the user sees", () => {
	const board = { ...applyPatches(emptyBoard(), [{ agent: "rose", item: "Schema", prs: [PR(1)] }, { agent: "logo" }], NOW), title: "Wave 2", footer: "Later: TCP" };
	const hcom = facts({ rose: agent({ status: "blocked", since: NOW - 2 * MIN }), logo: agent({ headless: true }) });
	assert.equal(
		boardText(board, hcom, new Map(), NOW),
		[
			'Supervisor board "Wave 2": 2 rows.',
			"- rose | window | needs you 2m | Schema | #1",
			"- logo | headless | idle",
			"Needs the user: rose.",
			"Footer: Later: TCP",
		].join("\n"),
	);
	assert.equal(boardText(emptyBoard(), facts({}), new Map(), NOW), "Supervisor board: no rows.");
});

test("tracked senders after the last update are unseen", () => {
	const board = { ...applyPatches(emptyBoard(), [{ agent: "rose" }], NOW), seenMessageId: 10 };
	const hcom = facts({ rose: agent(), puma: agent() }, { senders: { rose: { id: 11, at: NOW }, puma: { id: 12, at: NOW } } });
	assert.deepEqual(unseenSenders(board, hcom), ["rose"]);
	assert.deepEqual(unseenSenders({ ...board, seenMessageId: 11 }, hcom), []);
});

function line(event) {
	return JSON.stringify(event);
}

function fakeHcom() {
	const calls = [];
	const exec = async (command, args) => {
		calls.push([command, ...args]);
		if (command === "gh") return { code: 0, stdout: JSON.stringify({ data: { r0: { p1: { isDraft: false } } } }), stderr: "" };
		if (args[0] === "send") return { code: 0, stdout: "", stderr: "" };
		if (args[0] === "list") {
			return {
				code: 0,
				stdout: JSON.stringify([
					{ name: "kale", session_id: "s-kale", status: "active", status_context: "tool:bash" },
					{ name: "rose", base_name: "rose", session_id: "s-rose", status: "listening", headless: true },
					{ name: "logo", session_id: "s-logo", status: "active", status_context: "tool:questionnaire" },
					{ name: "suki", session_id: "s-suki", status: "listening" },
				]),
				stderr: "",
			};
		}
		const sql = args[args.indexOf("--sql") + 1];
		const status = (id, instance, ts) => line({ id, ts, type: "status", instance, data: {} });
		if (sql.startsWith("id in (select max")) return { code: 0, stdout: status(5, "rose", "2026-12-11T11:50:00+00:00"), stderr: "" };
		if (sql.startsWith("id in (select min")) return { code: 0, stdout: status(6, "logo", "2026-12-11T11:30:00+00:00"), stderr: "" };
		if (args.includes("life")) {
			const ready = (id, instance, by) => line({ id, ts: "2026-12-11T10:00:00+00:00", type: "life", instance, data: { by } });
			return { code: 0, stdout: [ready(1, "rose", "kale"), ready(2, "logo", "kale"), ready(3, "suki", "kale"), ready(4, "suki", "user"), ready(5, "kale", "user")].join("\n"), stderr: "" };
		}
		const message = (id, from) => line({ id, ts: "2026-12-11T11:00:00+00:00", type: "message", instance: from, data: { from, text: "" } });
		return { code: 0, stdout: [message(20, "rose"), message(21, "[hcom-events]"), message(25, "logo")].join("\n"), stderr: "" };
	};
	return { exec, calls };
}

test("hcom facts: launcher, launched-agent count, mode, and the start of the current state", async () => {
	const { exec, calls } = fakeHcom();
	const hcom = await collectHcom(exec, "s-kale", NOW);
	assert.equal(hcom.self, "kale");
	assert.equal(hcom.agents.get("kale").children, 2, "suki was relaunched by the user");
	assert.deepEqual([hcom.agents.get("rose").launcher, hcom.agents.get("rose").launchId], ["kale", 1]);
	assert.equal(hcom.agents.get("rose").headless, true);
	assert.equal(hcom.agents.get("rose").baseName, "rose");
	assert.equal(hcom.agents.get("rose").since, Date.parse("2026-12-11T11:50:00+00:00"), "idle: since the last idle event");
	assert.equal(hcom.agents.get("logo").since, Date.parse("2026-12-11T11:30:00+00:00"), "working: since the turn started");
	assert.deepEqual([...hcom.senders.keys()].sort(), ["logo", "rose"]);
	assert.ok(calls.slice(1).every((call) => call.at(-2) === "--name" && call.at(-1) === "kale"));
});

test("hcom facts are undefined when hcom fails", async () => {
	assert.equal(await collectHcom(async () => ({ code: 1, stdout: "", stderr: "down" }), "s", NOW), undefined);
});

test("one GraphQL query reads the draft flags of all PRs", async () => {
	const urls = [PR(1), PR(2), PR(1, "other"), "not a pr"];
	const { query, aliases } = prQuery(urls);
	assert.equal(aliases.size, 3);
	assert.match(query, /r0: repository\(owner: "example", name: "project"\) \{ p1: pullRequest\(number: 1\) \{ isDraft \} p2: /);
	const calls = [];
	const drafts = await collectDrafts(async (command) => {
		calls.push(command);
		return { code: 0, stdout: JSON.stringify({ data: { r0: { p1: { isDraft: true }, p2: { isDraft: false } }, r1: { p1: null } } }), stderr: "" };
	}, urls);
	assert.deepEqual(calls, ["gh"]);
	assert.deepEqual([...drafts], [[PR(1), true], [PR(2), false]]);
});

function host() {
	const tools = new Map();
	const handlers = new Map();
	const entries = [];
	const widgets = new Map();
	const { exec, calls } = fakeHcom();
	supervisorBoard({
		events: { emit: (channel, { key, table }) => { assert.equal(channel, "pin-table:show"); widgets.set(key, table); } },
		registerTool: (tool) => tools.set(tool.name, tool),
		on: (name, handler) => handlers.set(name, handler),
		appendEntry: (customType, data) => entries.push({ type: "custom", customType, data: structuredClone(data) }),
		exec,
	});
	const ctx = {
		hasUI: true,
		ui: {},
		sessionManager: { getEntries: () => entries, getSessionId: () => "s-kale" },
	};
	return { tools, handlers, entries, widgets, ctx, calls };
}

test("board_update returns the board, saves it, and a new session restores it", async () => {
	const { tools, handlers, entries, widgets, ctx } = host();
	assert.equal(tools.get("board_update").executionMode, "sequential");
	const result = await tools.get("board_update").execute("1", { title: "Wave 2", rows: [{ agent: "rose", item: "Mappers", prs: [PR(1)] }] }, undefined, undefined, ctx);
	assert.match(
		result.content[0].text,
		/^Supervisor board "Wave 2": 2 rows\.\n- rose \| headless \| in review \S+ \| Mappers \| #1\n- logo \| window \| needs you \S+\nNeeds the user: logo\.$/,
	);
	assert.equal(entries.at(-1).data.seenMessageId, 25);
	widgets.clear();
	handlers.get("session_start")({}, ctx);
	handlers.get("session_shutdown")();
	assert.ok(widgets.get("supervisor-board"), "restored after reload");
	const removed = await tools.get("board_update").execute("2", { rows: [{ agent: "rose", remove: true }, { agent: "logo", remove: true }] }, undefined, undefined, ctx);
	assert.equal(removed.content[0].text, "Supervisor board: no rows.");
	assert.equal(widgets.get("supervisor-board"), undefined, "a saved title alone does not keep the board visible");
	await tools.get("board_update").execute("3", { clear: true }, undefined, undefined, ctx);
	assert.equal(widgets.get("supervisor-board"), undefined);
});

test("the next turn reminds the supervisor of unseen messages once", async () => {
	const { handlers, entries, ctx } = host();
	entries.push({ type: "custom", customType: "supervisor-board", data: { rows: [{ agent: "rose" }], hidden: {}, seenMessageId: 0 } });
	handlers.get("session_start")({}, { ...ctx, hasUI: false });
	const first = await handlers.get("before_agent_start")({}, ctx);
	assert.match(first.message.content, /logo, rose messaged you/);
	assert.equal(await handlers.get("before_agent_start")({}, ctx), undefined);
});

test("board_ping sends one request to the agents on the board", async () => {
	const { tools, ctx, calls } = host();
	await tools.get("board_update").execute("1", { rows: [{ agent: "rose" }, { agent: "gone" }] }, undefined, undefined, ctx);
	const result = await tools.get("board_ping").execute("2", {}, undefined, undefined, ctx);
	assert.match(result.content[0].text, /Asked rose, logo/);
	const send = calls.find((call) => call[1] === "send");
	assert.deepEqual(send.slice(0, 8), ["hcom", "send", "@rose", "@logo", "--intent", "request", "--name", "kale"]);
});
