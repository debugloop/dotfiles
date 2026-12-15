import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { setTimeout as delay } from "node:timers/promises";

const root = mkdtempSync(join(tmpdir(), "pi-job-rpc-"));
const binary = process.argv[2] ?? "pi";
const fixture = resolve(process.argv[3] ?? fileURLToPath(new URL("./pi-background-jobs-rpc.ts", import.meta.url)));
const extension = resolve(process.argv[4] ?? fileURLToPath(new URL("../index.ts", import.meta.url)));
const child = spawn(binary, ["--offline", "--no-extensions", "--no-skills", "--no-context-files", "--no-session", "-e", fixture,
  "--mode", "rpc", "--provider", "job-test", "--model", "local", "--thinking", "off"], {
  cwd: root, env: { ...process.env, HOME: root, PI_CODING_AGENT_DIR: join(root, "agent"), PI_JOB_EXTENSION: extension },
  stdio: ["pipe", "pipe", "pipe"],
});
let partial = "", stderr = "", sequence = 0;
const events = [];
const pending = new Map();
child.stderr.on("data", chunk => { stderr += chunk; });
child.stdout.on("data", chunk => {
  partial += chunk.toString();
  let index;
  while ((index = partial.indexOf("\n")) >= 0) {
    const line = partial.slice(0, index);
    partial = partial.slice(index + 1);
    const event = JSON.parse(line);
    events.push(event);
    if (event.type === "response" && pending.has(event.id)) {
      pending.get(event.id)(event);
      pending.delete(event.id);
    }
  }
});
async function waitFor(predicate, timeout = 15000) {
  const deadline = Date.now() + timeout;
  while (!predicate()) {
    assert.ok(Date.now() < deadline, `RPC condition timed out; exit=${child.exitCode}; partial=${JSON.stringify(partial)}; stderr=${stderr}; events=${JSON.stringify(events.slice(-5))}`);
    await delay(20);
  }
}
async function request(type, args = {}) {
  const id = String(++sequence);
  let response;
  pending.set(id, event => { response = event; });
  child.stdin.write(JSON.stringify({ type, id, ...args }) + "\n");
  await waitFor(() => response);
  assert.ok(response.success, JSON.stringify(response));
  return response.data;
}
const wakeMessages = () => events.filter(event => event.type === "message_end" && event.message?.customType === "background-jobs");
const settled = () => events.filter(event => event.type === "agent_settled").length;
async function lastArmed() {
  const { messages } = await request("get_messages");
  return JSON.parse(messages.filter(message => message.customType === "test-job-armed").at(-1).content);
}
try {
  await request("get_state");
  await request("prompt", { message: "/test-job-arm idle" });
  await waitFor(() => settled() >= 1);
  assert.equal(wakeMessages().length, 1);
  assert.equal(wakeMessages()[0].message.details.label, "idle");

  const startIndex = events.length;
  for (const label of ["busy-success", "busy-failure", "busy-consumed"]) {
    await request("prompt", { message: `/test-job-arm ${label}` });
  }
  await request("prompt", { message: "Let the jobs finish while Pi is busy." });
  await waitFor(() => settled() >= 3);
  const busy = events.slice(startIndex);
  const firstSettled = busy.findIndex(event => event.type === "agent_settled");
  const wake = busy.findIndex(event => event.type === "message_end" && event.message?.customType === "background-jobs");
  assert.ok(firstSettled >= 0 && wake > firstSettled, "do not deliver busy completions before Pi settles");
  assert.equal(wakeMessages().length, 2, "unhandled results share one wake");
  assert.deepEqual(wakeMessages()[1].message.details.wakes.map(({ label, exit_code }) => [label, exit_code]).sort(),
    [["busy-failure", 1], ["busy-success", 0]], "skip acknowledgments and include both exit codes");
  assert.equal(busy.filter(event => event.type === "turn_end" && event.message?.role === "assistant").length, 2,
    "one wake starts only one extra turn");

  await request("prompt", { message: "/test-job-arm busy-all-consumed" });
  await request("prompt", { message: "Handle the last result before settling." });
  await waitFor(() => settled() >= 4);

  await request("prompt", { message: "/test-job-arm shutdown" });
  const stoppedByReload = await lastArmed();
  await request("prompt", { message: "/test-job-arm nonrestart" });
  const nonRestartable = await lastArmed();
  await request("prompt", { message: "/test-job-reload" });
  await request("prompt", { message: "/test-job-inspect" });
  const inspected = (await request("get_messages")).messages;
  const records = JSON.parse(inspected.filter(message => message.customType === "test-job-inspect").at(-1).content).jobs;
  const replaced = records.find(record => record.restarted_from === stoppedByReload.id);
  assert.equal(replaced.state, "running");
  assert.equal(replaced.restartable, true);
  assert.equal(replaced.owner.id, stoppedByReload.owner.id);
  assert.notEqual(replaced.owner.runtime_id, stoppedByReload.owner.runtime_id);
  assert.equal(records.filter(record => !record.recovered && record.state === "running").length, 1);
  assert.equal(JSON.parse(readFileSync(stoppedByReload.record_path, "utf8")).delivery, "acknowledged");
  assert.equal(records.find(record => record.id === nonRestartable.id).restarted_as, undefined);
  await request("new_session");
  assert.equal(JSON.parse(readFileSync(replaced.record_path, "utf8")).wake.reason, "owner-ended");
  assert.equal(wakeMessages().length, 2, "session replacement must not wake the replacement session");
  await request("prompt", { message: "/test-job-arm shutdown" });
  const armed = await lastArmed();
  assert.notEqual(armed.owner.id, replaced.owner.id);
  const exit = new Promise(resolve => child.once("exit", resolve));
  child.stdin.end();
  await exit;
  assert.equal(JSON.parse(readFileSync(armed.record_path, "utf8")).wake.reason, "owner-ended");
  assert.equal(stderr, "");
  console.log("background-jobs RPC idle wake, batch, acknowledgment and shutdown passed");
} finally {
  if (child.exitCode === null) {
    child.stdin.end();
    await Promise.race([new Promise(resolve => child.once("exit", resolve)), delay(5000).then(() => child.kill("SIGKILL"))]);
  }
  rmSync(root, { recursive: true, force: true });
}
