import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { after, test } from "node:test";
import sharedAgents, { withSharedAgents } from "../index.ts";

const { buildSystemPrompt } = await import(
	pathToFileURL(join(process.env.PI_PACKAGE_ROOT, "dist/core/system-prompt.js")).href
);

const root = mkdtempSync(join(tmpdir(), "shared-agents-"));
after(() => rmSync(root, { recursive: true, force: true }));
const sharedPath = join(root, "AGENTS.md");
const overlay = { path: "/home/user/.pi/agent/AGENTS.md", content: "Overlay rules apply first." };

function handler() {
	const handlers = [];
	sharedAgents({ on: (name, fn) => name === "before_agent_start" && handlers.push(fn) });
	assert.equal(handlers.length, 1);
	return handlers[0];
}

async function promptWith(contextFiles) {
	const options = { cwd: root, contextFiles, skills: [], selectedTools: [] };
	await handler()({ systemPromptOptions: options }, {});
	return { options, prompt: buildSystemPrompt(options) };
}

test("the shared AGENTS.md reaches the system prompt ahead of the overlay file", async () => {
	process.env.PI_SHARED_CONFIG_ROOT = root;
	writeFileSync(sharedPath, "Shared guidance for every profile.\n");
	const { options, prompt } = await promptWith([overlay]);
	assert.deepEqual(options.contextFiles.map((file) => file.path), [sharedPath, overlay.path]);
	const shared = prompt.indexOf("Shared guidance for every profile.");
	assert.ok(shared >= 0, "shared text is in the prompt");
	assert.ok(shared < prompt.indexOf("Overlay rules apply first."), "shared text comes before the overlay rules");
	assert.match(prompt, new RegExp(`<project_instructions path="${sharedPath}">`));
});

test("an edit to the shared file applies on the next run", async () => {
	process.env.PI_SHARED_CONFIG_ROOT = root;
	writeFileSync(sharedPath, "Edited shared guidance.");
	const { prompt } = await promptWith([overlay]);
	assert.match(prompt, /Edited shared guidance\./);
	assert.doesNotMatch(prompt, /Shared guidance for every profile\./);
});

test("the context files stay unchanged when the shared file is absent or already loaded", async (t) => {
	const loaded = { path: sharedPath, content: "x" };
	const cases = [
		// [name, shared file, context files, expected paths]
		["no shared file", undefined, [overlay], [overlay.path]],
		["already loaded", loaded, [loaded, overlay], [sharedPath, overlay.path]],
	];
	for (const [name, shared, files, expected] of cases) {
		await t.test(name, () => assert.deepEqual(withSharedAgents(files, shared).map((file) => file.path), expected));
	}
	await t.test("unset root", async () => {
		delete process.env.PI_SHARED_CONFIG_ROOT;
		const { options } = await promptWith([overlay]);
		assert.deepEqual(options.contextFiles.map((file) => file.path), [overlay.path]);
	});
	await t.test("missing file", async () => {
		process.env.PI_SHARED_CONFIG_ROOT = join(root, "missing");
		const { options } = await promptWith([overlay]);
		assert.deepEqual(options.contextFiles.map((file) => file.path), [overlay.path]);
	});
});
