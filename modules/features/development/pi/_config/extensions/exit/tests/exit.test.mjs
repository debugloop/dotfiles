import assert from "node:assert/strict";
import { test } from "node:test";
import exitExtension, { EXIT_DESCRIPTION } from "../index.ts";

function register() {
  const tools = [];
  exitExtension({ registerTool: (tool) => tools.push(tool) });
  return tools;
}

test("the exit tool requests a shutdown and takes no parameters", async () => {
  const [tool] = register();
  assert.equal(tool.name, "exit");
  assert.deepEqual(Object.keys(tool.parameters.properties ?? {}), []);
  let shutdowns = 0;
  const result = await tool.execute("call-1", {}, undefined, undefined, { shutdown: () => shutdowns++ });
  assert.equal(shutdowns, 1);
  assert.match(result.content[0].text, /quits when this turn ends/);
});

test("the description limits exit to an explicit ask", () => {
  assert.match(EXIT_DESCRIPTION, /only when the user, bigboss, or your supervisor asks/);
  assert.match(EXIT_DESCRIPTION, /final hcom message before/);
});
