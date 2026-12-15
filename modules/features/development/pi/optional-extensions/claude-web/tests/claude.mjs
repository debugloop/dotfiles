import assert from "node:assert/strict";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { pathToFileURL } from "node:url";

const { claudeWeb } = await import(process.argv[2] ? pathToFileURL(process.argv[2]) : new URL("../client.mjs", import.meta.url));
const dir = await mkdtemp(join(tmpdir(), "pi-web-test-"));
try {
  const command = join(dir, "claude.mjs");
  await writeFile(command, `#!${process.execPath}
import assert from 'node:assert/strict';
const args = process.argv.slice(2);
const option = name => args[args.indexOf(name) + 1];
assert.equal(option('--tools'), process.env.EXPECT_TOOL);
assert.equal(option('--allowedTools'), process.env.EXPECT_TOOL);
assert.equal(option('--permission-mode'), 'dontAsk');
assert.equal(option('--setting-sources'), '');
assert.equal(option('--mcp-config'), '{"mcpServers":{}}');
assert.equal(option('--settings'), '{"disableAllHooks":true}');
assert.equal(process.env.ANTHROPIC_API_KEY, undefined);
assert.equal(process.env.CLAUDECODE, undefined);
assert.equal(process.env.CLAUDE_CONFIG_DIR, '/test/claude-profile');
assert.ok(process.cwd().includes('pi-claude-web-'));
assert.equal(args.at(-1), '-literal request');
assert.equal(args.at(-2), '--');
console.log(process.env.FAKE_RESULT);
`, { mode: 0o700 });
  process.env.PI_CLAUDE_CODE_COMMAND = command;
  process.env.PI_CLAUDE_CODE_CONFIG_DIR = "/test/claude-profile";
  process.env.ANTHROPIC_API_KEY = "test-key";
  process.env.CLAUDECODE = "1";
  for (const tool of ["WebSearch", "WebFetch"]) {
    process.env.EXPECT_TOOL = tool;
    process.env.FAKE_RESULT = JSON.stringify({ result: "Findings with https://example.com" });
    assert.equal(await claudeWeb(tool, "-literal request"), "Findings with https://example.com");
  }
  for (const result of [
    { is_error: true, result: "failed" },
    { result: "" },
    { result: "denied", permission_denials: [{ tool_name: "WebFetch" }] },
  ]) {
    process.env.FAKE_RESULT = JSON.stringify(result);
    await assert.rejects(claudeWeb("WebFetch", "-literal request"));
  }
  await assert.rejects(claudeWeb("Bash", "ignored"), /Unknown web tool/);
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(claudeWeb("WebFetch", "ignored", controller.signal));
} finally {
  await rm(dir, { recursive: true, force: true });
}
