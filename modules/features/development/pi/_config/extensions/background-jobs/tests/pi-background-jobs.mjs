import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, existsSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { spawn } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";

const source = resolve(process.argv[2] ?? fileURLToPath(new URL("..", import.meta.url)));
const { JobManager } = await import(pathToFileURL(join(source, "manager.mjs")));
const { validateMatch, tail } = await import(pathToFileURL(join(source, "protocol.mjs")));
const root = mkdtempSync(join(tmpdir(), "pi-job-test-"));
const managers = [];
let sequence = 0;
function manager(options = {}) {
  const wakes = [];
  const instance = new JobManager({ agentDir: root, sessionId: `test-${++sequence}`, cwd: root, notify: wake => wakes.push(wake), ...options });
  managers.push(instance);
  return { instance, wakes };
}
async function waitFor(test, timeout = 7000) {
  const end = Date.now() + timeout;
  while (!test()) {
    if (Date.now() > end) throw new Error("Timed out waiting for test condition");
    await delay(20);
  }
}
async function terminal(instance, id) {
  await waitFor(() => instance.read(id).state === "terminal" && !instance.jobs.get(id).child);
  return instance.read(id);
}
const missing = pid => {
  try { process.kill(pid, 0); return false; } catch (error) { if (error.code === "ESRCH") return true; throw error; }
};
try {
  for (const regex of ["^BABYSIT_WAKE", "^hello.*$", "^[a-z]+$"]) validateMatch(regex);
  for (const regex of ["(a+)+", "(?=a)", "a.*", "^a*a*", "^\\d", "["]) assert.throws(() => validateMatch(regex));
  assert.equal(tail("a😀b", 5), "😀b");
  assert.equal(tail("a😀b", 4), "b");

  const { instance, wakes } = manager();
  const start = Date.now();
  const job = await instance.start({ command: "sleep 1; printf 'noise\\nBABYSIT_WAKE {\"ok\":true}\\n'; printf 'diagnostic' >&2", label: "first", match: "^BABYSIT_WAKE", key: "pr:one" });
  assert.ok(Date.now() - start < 1000, "start should return before command completion");
  await assert.rejects(instance.start({ command: "sleep 2", label: "duplicate", key: "pr:one" }), /Duplicate key.*existing job/);
  const complete = await terminal(instance, job.id);
  assert.equal(wakes.length, 1);
  assert.equal(complete.wake.stdout, 'BABYSIT_WAKE {"ok":true}\n');
  assert.equal(complete.wake.stderr, "diagnostic");
  assert.equal(complete.wake.reason, "completed");
  assert.equal(complete.delivery, "queued");
  assert.equal(JSON.parse(readFileSync(complete.record_path)).wake.event_id, complete.wake.event_id);
  instance.replay(job.id);
  assert.equal(wakes[0].event_id, wakes[1].event_id);
  instance.ack(job.id);
  await instance.shutdown();
  assert.equal(existsSync(complete.record_path), false);
  assert.equal(existsSync(instance.runtimeDirectory), false);

  const { instance: more } = manager();
  const noMatch = await more.start({ command: "printf 'nothing\\r\\n'", label: "no match", match: "^BABYSIT_WAKE" });
  assert.equal((await terminal(more, noMatch.id)).wake.reason, "no-match");
  const failure = await more.start({ command: "printf bad >&2; exit 7", label: "failure" });
  assert.equal((await terminal(more, failure.id)).wake.exit_code, 7);
  assert.equal(more.read(failure.id).wake.reason, "failed");
  await assert.rejects(more.start({ command: "true", label: "bad cwd", cwd: "/path-does-not-exist-pi-job" }), /ENOENT/);

  const bytes = await more.start({ command: "printf '\\360\\237'; sleep .05; printf '\\230\\200\\r\\nEND'", label: "utf8" });
  assert.equal((await terminal(more, bytes.id)).wake.stdout, "😀\nEND");
  const flood = await more.start({ command: "head -c 1200000 /dev/zero | tr '\\0' x >&2; printf 'noise\\nBABYSIT_WAKE final'", label: "flood", match: "^BABYSIT_WAKE" });
  const flooded = await terminal(more, flood.id);
  assert.equal(flooded.wake.stdout, "BABYSIT_WAKE final\n");
  assert.equal(flooded.wake.truncated, true);
  assert.ok(Buffer.byteLength(flooded.wake.stderr) <= 8192);
  assert.ok(flooded.discarded_bytes > 0);

  const timeout = await more.start({ command: "trap '' TERM; sleep 60 & wait", label: "timeout", timeout_seconds: 1 });
  const timeoutPid = more.jobs.get(timeout.id).pid;
  assert.equal((await terminal(more, timeout.id)).wake.reason, "timed-out");
  assert.ok(missing(timeoutPid));
  const held = await more.start({ command: "sleep 60 & echo $!", label: "held pipes" });
  const heldOutput = await terminal(more, held.id);
  const descendant = Number(heldOutput.wake.stdout.trim());
  // A child may briefly remain a zombie until the container's init reaps it.
  if (!missing(descendant)) assert.match(readFileSync(`/proc/${descendant}/stat`, "utf8"), /\) Z /);

  const { instance: stopped, wakes: stoppedWakes } = manager();
  const sleeping = await stopped.start({ command: "sleep 60", label: "cancel" });
  const cancelled = await stopped.cancel(sleeping.id);
  assert.equal(cancelled.wake.reason, "cancelled");
  assert.equal(stoppedWakes.length, 0);
  assert.equal((await stopped.cancel(sleeping.id)).id, sleeping.id);
  const shutdownWatch = await stopped.start({ command: "sleep 60", label: "owner ends" });
  await Promise.all([stopped.shutdown(), stopped.shutdown()]);
  assert.equal(stopped.read(shutdownWatch.id).wake.reason, "owner-ended");
  assert.equal(stoppedWakes.length, 0);

  const { instance: failedDelivery } = manager({ notify: () => { throw new Error("delivery unavailable"); } });
  const retained = await failedDelivery.start({ command: "echo wake", label: "retain" });
  const pending = await terminal(failedDelivery, retained.id);
  assert.equal(pending.delivery, "pending");
  await failedDelivery.shutdown();
  const { instance: reopened, wakes: restoredWakes } = manager({ sessionId: failedDelivery.owner.id });
  assert.equal(reopened.read(retained.id).wake.stdout, "wake\n");
  assert.equal(restoredWakes.length, 0, "recovery must not start a model turn automatically");
  reopened.replay(retained.id);
  assert.equal(restoredWakes.length, 1);

  const { instance: beforeRestart } = manager();
  const stoppedForRestart = await beforeRestart.start({ command: "sleep 60", label: "restart me", key: "restart-key", match: "^WAKE", timeout_seconds: 120, restartable: true });
  await beforeRestart.shutdown();
  const { instance: afterRestart, wakes: restartWakes } = manager({ sessionId: beforeRestart.owner.id });
  const replacement = await afterRestart.restart(stoppedForRestart.id);
  assert.notEqual(replacement.id, stoppedForRestart.id);
  assert.notEqual(replacement.event_id, stoppedForRestart.event_id);
  assert.notEqual(replacement.owner.runtime_id, stoppedForRestart.owner.runtime_id);
  assert.equal(replacement.owner.id, stoppedForRestart.owner.id);
  assert.equal(replacement.restarted_from, stoppedForRestart.id);
  for (const field of ["command", "label", "key", "match", "cwd", "timeout_seconds", "restartable"]) assert.equal(replacement[field], stoppedForRestart[field]);
  assert.equal(afterRestart.read(stoppedForRestart.id).delivery, "acknowledged");
  assert.equal(afterRestart.read(stoppedForRestart.id).restarted_as, replacement.id);
  await assert.rejects(afterRestart.restart(stoppedForRestart.id), /already restarted/);
  await assert.rejects(afterRestart.restart(replacement.id), /confirmed stopped/);
  assert.equal(restartWakes.length, 0, "restart should not trigger a model turn until its command wakes");
  await afterRestart.shutdown();

  const { instance: failedRestart } = manager();
  const removedCwd = join(root, "removed-cwd");
  mkdirSync(removedCwd);
  const cannotRestart = await failedRestart.start({ command: "sleep 60", label: "removed directory", cwd: removedCwd, restartable: true });
  await failedRestart.shutdown();
  rmSync(removedCwd, { recursive: true });
  const { instance: reopenedFailure } = manager({ sessionId: failedRestart.owner.id });
  await assert.rejects(reopenedFailure.restart(cannotRestart.id), /ENOENT/);
  assert.equal(reopenedFailure.read(cannotRestart.id).delivery, "pending");
  assert.equal(reopenedFailure.read(cannotRestart.id).restarted_as, undefined);

  const unconsumed = await reopened.start({ command: "echo again", label: "result preserved", restartable: true });
  await terminal(reopened, unconsumed.id);
  const repeated = await reopened.restart(unconsumed.id);
  await terminal(reopened, repeated.id);
  assert.equal(reopened.read(unconsumed.id).delivery, "queued", "restart must preserve an unconsumed normal result");

  const { instance: optOut } = manager();
  const once = await optOut.start({ command: "sleep 60", label: "default is safe" });
  assert.equal(once.restartable, false);
  await optOut.shutdown();
  const { instance: safeRecovery } = manager({ sessionId: optOut.owner.id });
  assert.deepEqual(safeRecovery.restartCandidates(), []);
  await assert.rejects(safeRecovery.restart(once.id), /did not opt into restart/);
  const explicitCancel = await safeRecovery.start({ command: "sleep 60", label: "cancel means stop", restartable: true });
  await safeRecovery.cancel(explicitCancel.id);
  assert.deepEqual(safeRecovery.restartCandidates(), []);
  const completedOptIn = await safeRecovery.start({ command: "true", label: "no auto repeat on success", restartable: true });
  await terminal(safeRecovery, completedOptIn.id);
  assert.deepEqual(safeRecovery.restartCandidates(), []);

  // Records made before the rename are readable but never implicitly opted in.
  const { writeRecord } = await import(pathToFileURL(join(source, "protocol.mjs")));
  const legacySession = "legacy-session";
  const legacyPath = join(root, "background-watches", legacySession, "old-runtime", "legacy.json");
  writeRecord(legacyPath, { ...once, id: "legacy", state: "terminal", delivery: "pending", restartable: undefined,
    owner: { ...once.owner, id: legacySession }, record_path: legacyPath, wake: { reason: "owner-ended" } });
  const { instance: legacy } = manager({ sessionId: legacySession });
  assert.equal(legacy.read("legacy").label, once.label);
  assert.deepEqual(legacy.restartCandidates(), []);
  await assert.rejects(legacy.restart("legacy"), /did not opt into restart/);

  const { instance: parallel } = manager();
  const arms = await Promise.allSettled([
    parallel.start({ command: "sleep 60", label: "a", key: "same" }),
    parallel.start({ command: "sleep 60", label: "b", key: "same" }),
  ]);
  assert.equal(arms.filter(item => item.status === "fulfilled").length, 1);
  await parallel.shutdown();

  const { instance: spawnFailure } = manager();
  const originalPath = process.env.PATH;
  try {
    process.env.PATH = root;
    await assert.rejects(spawnFailure.start({ command: "true", label: "missing shell" }), /ENOENT/);
  } finally { process.env.PATH = originalPath; }
  assert.equal(spawnFailure.list()[0].wake.reason, "spawn-error");

  const { instance: supervisorFailure, wakes: supervisorWakes } = manager();
  const supervised = await supervisorFailure.start({ command: "echo diagnostic; sleep 60", label: "supervisor crash" });
  await delay(100);
  const supervisedItem = supervisorFailure.jobs.get(supervised.id);
  supervisedItem.child.kill("SIGKILL");
  const failedSupervisor = await terminal(supervisorFailure, supervised.id);
  assert.equal(failedSupervisor.wake.reason, "failed");
  assert.match(failedSupervisor.wake.stdout, /diagnostic/);
  assert.ok(missing(supervisedItem.pid));
  assert.equal(supervisorWakes.length, 1);

  const { instance: diskFailure, wakes: diskWakes } = manager();
  const disk = await diskFailure.start({ command: "sleep .3; echo wake", label: "disk failure" });
  rmSync(disk.record_path);
  mkdirSync(disk.record_path);
  await terminal(diskFailure, disk.id);
  assert.equal(diskWakes.length, 0, "do not send before durable persistence succeeds");
  assert.ok(diskFailure.errors.some(error => error.includes("Recovery:")));
  const recovery = join(diskFailure.runtimeDirectory, disk.id, "pending.json");
  assert.equal(JSON.parse(readFileSync(recovery)).wake.stdout, "wake\n");
  await diskFailure.shutdown();
  assert.ok(existsSync(recovery), "failed persistence must preserve recovery output");
  rmSync(diskFailure.runtimeDirectory, { recursive: true, force: true });

  // Stream mode: matched lines wake in batches while the command runs; the rest waits for exit.
  await assert.rejects(manager().instance.start({ command: "true", label: "no match", stream: true }), /stream needs match/);
  const { instance: streamer, wakes: streamWakes } = manager();
  const streamed = await streamer.start({
    command: "echo 'WAKE a'; echo noise; echo 'WAKE b'; sleep 1.5; echo 'WAKE c'; sleep 1.5; echo 'WAKE d'",
    label: "stream", match: "^WAKE", stream: true, batch_seconds: 1, restartable: true,
  });
  await waitFor(() => streamWakes.length >= 1);
  assert.equal(streamWakes[0].reason, "stream");
  assert.equal(streamWakes[0].stdout, "WAKE a\nWAKE b\n", "one batch for lines within the window");
  assert.equal(streamer.read(streamed.id).state, "running", "a stream wake does not end the job");
  await waitFor(() => streamWakes.length >= 2);
  assert.equal(streamWakes[1].stdout, "WAKE c\n");
  const streamEnd = await terminal(streamer, streamed.id);
  assert.equal(streamEnd.wake.reason, "completed");
  assert.equal(streamEnd.wake.stdout, "WAKE d\n", "lines not streamed yet go with the exit wake");
  assert.equal(streamEnd.stream, true);
  assert.equal(streamEnd.batch_seconds, 1);

  // Kill a Pi-like owner abruptly, bypassing shutdown. IPC loss must kill its shell.
  const ownerScript = join(root, "owner.mjs");
  const { writeFileSync } = await import("node:fs");
  writeFileSync(ownerScript, `import { JobManager } from ${JSON.stringify(pathToFileURL(join(source, "manager.mjs")).href)};
const manager = new JobManager({ agentDir: ${JSON.stringify(root)}, sessionId: 'crash', cwd: ${JSON.stringify(root)} });
const record = await manager.start({ command: 'sleep 60', label: 'crash' });
process.stdout.write(JSON.stringify({ path: record.record_path, pid: manager.jobs.get(record.id).pid }) + String.fromCharCode(10));`);
  const owner = spawn(process.execPath, [ownerScript], { stdio: ["ignore", "pipe", "inherit"] });
  let output = "";
  owner.stdout.on("data", chunk => { output += chunk; });
  try { await waitFor(() => output.includes(String.fromCharCode(10))); }
  catch (error) { owner.kill("SIGKILL"); throw new Error(`${error.message}; owner exit=${owner.exitCode}, output=${JSON.stringify(output)}, script=${readFileSync(ownerScript, "utf8")}`); }
  const crashed = JSON.parse(output);
  owner.kill("SIGKILL");
  await waitFor(() => JSON.parse(readFileSync(crashed.path)).state === "terminal");
  assert.equal(JSON.parse(readFileSync(crashed.path)).wake.reason, "owner-lost");
  assert.ok(missing(crashed.pid));

  // A record left "running" by a runner that died without a terminal record: a later runtime
  // closes it when its PID is gone, and keeps it uncertain while the PID lives.
  const stale = (id, pid) => {
    const path = join(root, "background-jobs", "stale", "old-runtime", `${id}.json`);
    mkdirSync(join(root, "background-jobs", "stale", "old-runtime"), { recursive: true });
    writeRecord(path, { id, label: id, key: null, command: "true", owner: { kind: "pi", id: "stale" }, state: "running", pid, delivery: "none", restartable: true });
    return path;
  };
  const gonePath = stale("gone", 2 ** 22 - 3);
  stale("live", process.pid);
  const later = new JobManager({ agentDir: root, sessionId: "stale", cwd: root });
  managers.push(later);
  assert.equal(later.read("gone").state, "terminal");
  assert.equal(later.read("gone").wake.reason, "vanished");
  assert.equal(JSON.parse(readFileSync(gonePath)).delivery, "acknowledged");
  assert.equal(later.read("live").state, "running");
  assert.deepEqual(later.restartCandidates(), [], "a vanished job does not restart");
  assert.equal((await later.cancel("gone")).state, "terminal", "cancel of a vanished job no longer fails");

  console.log("background-jobs process, lifecycle, output and recovery tests passed");
} finally {
  await Promise.all(managers.map(instance => instance.shutdown()));
  rmSync(root, { recursive: true, force: true });
}
