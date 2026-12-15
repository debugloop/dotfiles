import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { promisify } from "node:util";
import { initTheme } from "@earendil-works/pi-coding-agent";
import { Container, Image, setCapabilities, Text } from "@earendil-works/pi-tui";
import present, { fit, sizeReport } from "../index.ts";

initTheme("dark");
const root = mkdtempSync(join(tmpdir(), "present-test-"));
after(() => rmSync(root, { recursive: true, force: true }));

const run = promisify(execFile);
const tools = [];
const handlers = new Map();
let active = ["read", "present"];
present({
	registerTool: (tool) => tools.push(tool),
	on: (name, handler) => handlers.set(name, handler),
	getActiveTools: () => active,
	setActiveTools: (names) => { active = names; },
	getSettings: () => ({ terminal: { imageWidthCells: 80 } }),
	async exec(command, args, options) {
		try {
			const { stdout, stderr } = await run(command, args, { signal: options?.signal });
			return { stdout, stderr, code: 0, killed: false, truncated: false };
		} catch (error) {
			return { stdout: error.stdout ?? "", stderr: error.stderr ?? String(error), code: error.code ?? 1, killed: false, truncated: false };
		}
	},
});
const tool = tools[0];
const ctx = {
	cwd: root,
	sessionManager: { getSessionFile: () => join(root, "s.jsonl"), getSessionId: () => "s" },
};
const theme = { fg: (_c, s) => s, bold: (s) => s };
const render = (result, args, extra = {}) =>
	tool.renderResult(result, { expanded: false, isPartial: false }, theme, {
		args, isError: false, showImages: true, lastComponent: undefined, ...extra,
	});

test("mermaid renders to a PNG beside the session and stays out of the model content", async () => {
	const result = await tool.execute("call-1", { mermaid: "flowchart LR\n  A --> B" }, undefined, undefined, ctx);
	assert.equal(result.details.path, join(root, "s.images", "call-1.png"));
	assert.ok(existsSync(result.details.path));
	assert.ok(result.details.width > 0 && result.details.height > 0);
	assert.deepEqual(result.content.map((block) => block.type), ["text"]);
	assert.match(result.content[0].text, /not in your context/);

	setCapabilities({ images: "kitty", trueColor: true, hyperlinks: true });
	const component = render(result, { mermaid: "x" });
	assert.ok(component instanceof Container);
	assert.ok(component.children[0] instanceof Image);
});

test("Mermaid keeps its natural width instead of fitting an 800 px page", async () => {
	const chain = Array.from({ length: 14 }, (_, i) => `N${i}[step ${i}]`).join(" --> ");
	const result = await tool.execute("wide", { mermaid: `flowchart LR\n  ${chain}` }, undefined, undefined, ctx);
	assert.match(result.content[0].text, /natural size (\d+)×/);
	assert.ok(Number(/natural size (\d+)×/.exec(result.content[0].text)[1]) > 800);
});

test("an image over 10000 px is shown smaller, so kitty can still draw it", async (t) => {
	const tree = `flowchart TD\n  root --> ${Array.from({ length: 40 }, (_, i) => `leaf${i}[leaf node ${i}]`).join(" & ")}`;
	const theme = new URL("../mermaid.json", import.meta.url).pathname;
	const source = join(root, "tree.mmd");
	const huge = join(root, "huge.png");
	await t.test("Mermaid renders at a lower scale and reports the same natural size", async () => {
		const result = await tool.execute("huge", { mermaid: tree }, undefined, undefined, ctx);
		assert.ok(Math.max(result.details.width, result.details.height) <= 10_000);
		const natural = Number(/natural size (\d+)×/.exec(result.content[0].text)[1]);
		assert.ok(natural > 3500, `natural width ${natural}`);
	});
	await t.test("an image file is downscaled", async () => {
		writeFileSync(source, tree);
		await run("mmdc", ["-q", "-i", source, "-o", huge, "-c", theme, "-b", "transparent", "-s", "3"]);
		const result = await tool.execute("huge-file", { path: huge }, undefined, undefined, ctx);
		assert.ok(Math.max(result.details.width, result.details.height) <= 10_000);
		assert.match(result.content[0].text, /The file is 25848×\d+ px; it is shown from a 10000×\d+ px copy/);
	});
});

test("an image path is copied, so the shown file survives the source", async () => {
	const first = await tool.execute("call-2", { mermaid: "graph TD; X-->Y" }, undefined, undefined, ctx);
	const result = await tool.execute("call-3", { path: first.details.path }, undefined, undefined, ctx);
	assert.notEqual(result.details.path, first.details.path);
	assert.deepEqual(readFileSync(result.details.path), readFileSync(first.details.path));
});

test("inspect also returns the image block, and the renderer leaves drawing to Pi", async () => {
	const result = await tool.execute("call-4", { mermaid: "graph TD; X-->Y", inspect: true }, undefined, undefined, ctx);
	assert.deepEqual(result.content.map((block) => block.type), ["text", "image"]);
	assert.ok(render(result, {}) instanceof Text);
});

test("inspect of a diagram over 2000 px returns a transparent PNG within 2000 px", async () => {
	const chain = Array.from({ length: 12 }, (_, i) => `N${i}[node ${i}]`).join(" --> ");
	const result = await tool.execute("call-5", { mermaid: `flowchart LR\n  ${chain}`, inspect: true }, undefined, undefined, ctx);
	assert.ok(result.details.width > 2000);
	const image = result.content[1];
	assert.equal(image.mimeType, "image/png");
	const png = Buffer.from(image.data, "base64");
	assert.ok(Math.max(png.readUInt32BE(16), png.readUInt32BE(20)) <= 2000);
	assert.equal(png[25], 6, "PNG colour type 6 is RGBA");
	assert.ok(!existsSync(result.details.path.replace(/\.png$/, ".inspect.png")));
});

test("invalid input fails with a message the agent can act on", async (t) => {
	const cases = [
		[{}, /exactly one/],
		[{ mermaid: "a", path: "b" }, /exactly one/],
		[{ mermaid: "flowchart LR\n  A -->" }, /mmdc failed/],
		[{ path: join(root, "s.jsonl") }, /Not a supported image|ENOENT/],
	];
	for (const [params, error] of cases) {
		await t.test(JSON.stringify(params), () =>
			assert.rejects(tool.execute("bad", params, undefined, undefined, ctx), error));
	}
});

test("a Mermaid parse error keeps the message and drops the stack trace", async () => {
	const error = await tool.execute("bad", { mermaid: "flowchart LR\n  A -->" }, undefined, undefined, ctx).catch((e) => e);
	assert.match(error.message, /Parse error on line \d+:[\s\S]*got .EOF./);
	assert.doesNotMatch(error.message, /puppeteer|^\s*at /m);
});

test("the size report gives the natural size, the window, and the rows the image takes", async (t) => {
	const screen = { columns: 190, rows: 68, cellWidth: 10, cellHeight: 20 };
	const cases = [
		// [width, height, expected text]
		[1200, 90, /natural size 400×30 px .* window is 1900×1360 px; at this width it takes 8 of 68 rows, at 470% of the natural size\./],
		[3204, 270, /natural size 1068×90 px .* at 176% of the natural size\./],
		[9000, 267, /natural size 3000×89 px .* at 63% of the natural size, text is smaller than comfortable; it reads well from a window 2810 px wide\./],
		[1077, 2172, /natural size 359×724 px .* it takes 94 rows, more than the 68-row screen, at 260% of the natural size\./],
	];
	for (const [width, height, expected] of cases) {
		await t.test(`${width}×${height}`, () => assert.match(sizeReport(width, height, { kind: "mermaid", scale: 3 }, screen, 1000), expected));
	}
	await t.test("imageWidthCells narrows the image", () => assert.equal(fit(2000, 1000, screen, 40).rows, 10));
	await t.test("no terminal: natural size only", () =>
		assert.equal(sizeReport(900, 450, { kind: "mermaid", scale: 3 }, undefined, 60), "It has a natural size 300×150 px (text readable at this size)."));
	await t.test("a file reports its own size and no readability advice", () => {
		const report = sizeReport(10000, 623, { kind: "file", width: 25848, height: 1611 }, screen, 1000);
		assert.match(report, /^The file is 25848×1611 px; it is shown from a 10000×623 px copy\. .* at 7% of the file size\.$/);
		assert.doesNotMatch(report, /natural|comfortable/);
	});
});

test("present stays active only in a terminal session the user watches", async (t) => {
	const cases = [
		// [mode, env, active]
		["tui", {}, true],
		["print", {}, false],
		["rpc", {}, false],
		["tui", { HCOM_LAUNCHED: "1", HCOM_BACKGROUND: "bg.log", HCOM_INSTANCE_NAME: "tuba" }, false],
	];
	for (const [mode, env, expected] of cases) {
		await t.test(`${mode} ${JSON.stringify(env)}`, async () => {
			const saved = { ...process.env };
			Object.assign(process.env, env);
			active = ["read", "present"];
			try {
				await handlers.get("session_start")({}, { mode });
			} finally {
				for (const key of Object.keys(env)) if (!(key in saved)) delete process.env[key];
			}
			assert.equal(active.includes("present"), expected);
			assert.ok(active.includes("read"));
		});
	}
});

test("a missing stored image renders a warning instead of throwing", () => {
	const details = { path: join(root, "gone.png"), width: 1, height: 1, inspect: false };
	const component = render({ content: [], details }, {});
	assert.match(component.render(80).join(""), /Image missing/);
});
