// Separate supervisor: regex/output work stays off Pi's event loop. IPC closure
// kills the cooperative command group even when Pi exits without its hooks.
import { spawn } from "node:child_process";
import { appendFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { StringDecoder } from "node:string_decoder";
import { clean, envelope, limits, LINE_LIMIT, OUTPUT_LIMIT, tail, writeRecord } from "./protocol.mjs";

let child, record, logDir, deadline, killTimer, drainTimer;
let reason, finishing = false, started = false, discarded = 0, logged = 0;
let storageError;
const buffers = { stdout: "", stderr: "" };
const selected = { stdout: "", stderr: "" };
const partial = { stdout: "", stderr: "" };
const oversized = { stdout: false, stderr: false };
const decoders = { stdout: new StringDecoder("utf8"), stderr: new StringDecoder("utf8") };
let truncated = false, matched = 0;
let regex;
// Stream mode: matched lines go to the owner in batches while the command runs.
let batchTimer;
function flush() {
  clearTimeout(batchTimer);
  batchTimer = undefined;
  if (!selected.stdout) return;
  send({ type: "stream", stdout: clean(selected.stdout), at: new Date().toISOString() });
  selected.stdout = "";
}

function send(message) { if (process.connected) process.send(message, () => {}); }
function signalGroup(signal) {
  if (!child?.pid) return;
  try { process.kill(-child.pid, signal); } catch (error) { if (error.code !== "ESRCH") storageError = String(error); }
}
function stop(why) {
  if (finishing) return;
  reason ??= why;
  signalGroup("SIGTERM");
  if (!killTimer) killTimer = setTimeout(() => signalGroup("SIGKILL"), 3000);
}
function line(stream, value, overlong) {
  if (overlong) { truncated = true; return; }
  if (stream === "stdout" && regex?.test(value.replace(/\r$/, ""))) {
    matched++;
    const next = selected.stdout + value + "\n";
    if (Buffer.byteLength(next) > limits.stdout) truncated = true;
    selected.stdout = tail(next, limits.stdout);
    if (record.stream && !finishing && !batchTimer) batchTimer = setTimeout(flush, record.batch_seconds * 1000);
  }
}
function consume(stream, text, final = false) {
  const previous = buffers[stream] + text;
  if (Buffer.byteLength(previous) > limits[stream]) truncated = true;
  buffers[stream] = tail(previous, limits[stream]);
  const pieces = text.split("\n");
  for (let i = 0; i < pieces.length; i++) {
    partial[stream] += pieces[i];
    if (Buffer.byteLength(partial[stream]) > LINE_LIMIT) {
      oversized[stream] = true;
      partial[stream] = tail(partial[stream], LINE_LIMIT);
    }
    if (i < pieces.length - 1 || final) {
      if (partial[stream] || i < pieces.length - 1) line(stream, partial[stream], oversized[stream]);
      partial[stream] = "";
      oversized[stream] = false;
    }
  }
}
function data(stream, chunk) {
  const allowance = Math.max(0, OUTPUT_LIMIT - logged);
  const keep = chunk.subarray(0, allowance);
  logged += keep.length;
  discarded += chunk.length - keep.length;
  if (keep.length) {
    try { appendFileSync(join(logDir, `${stream}.log`), keep, { mode: 0o600 }); }
    catch (error) { storageError = String(error); stop("failed"); }
  }
  consume(stream, decoders[stream].write(chunk));
}
async function finish(code, signal, spawnError) {
  if (finishing) return;
  finishing = true;
  clearTimeout(deadline);
  clearTimeout(killTimer);
  // The shell can exit while descendants still hold its pipes. Clean its group
  // without waiting indefinitely on ChildProcess 'close'.
  signalGroup("SIGTERM");
  await new Promise(resolve => setTimeout(resolve, 100));
  signalGroup("SIGKILL");
  for (const stream of ["stdout", "stderr"]) {
    child?.[stream]?.destroy();
    consume(stream, decoders[stream].end(), true);
  }
  clearTimeout(drainTimer);
  // Lines not yet streamed go with the terminal wake instead.
  clearTimeout(batchTimer);
  const outcome = reason ?? (spawnError ? "spawn-error" : code !== 0 || signal ? "failed" : regex && !matched ? "no-match" : "completed");
  const wake = envelope(record, {
    reason: outcome, exit_code: code, signal, matched_lines: matched,
    stdout: clean(regex && matched ? selected.stdout : buffers.stdout),
    stderr: clean(spawnError ? String(spawnError) : buffers.stderr),
    truncated: truncated || discarded > 0,
  });
  const terminal = { ...record, state: "terminal", delivery: "pending", wake, discarded_bytes: discarded, storage_error: storageError ?? null };
  try {
    writeRecord(record.record_path, terminal);
    send({ type: "terminal", record: terminal });
  } catch (error) {
    // Keep a second copy on the runtime filesystem if the durable spool fails.
    try { writeRecord(join(logDir, "pending.json"), terminal); } catch { /* Report both paths even if neither filesystem is writable. */ }
    send({ type: "persistence-error", record: terminal, error: String(error), recovery_path: join(logDir, "pending.json") });
  }
  if (process.connected) process.disconnect();
}
process.on("disconnect", () => stop("owner-lost"));
process.on("SIGTERM", () => stop("owner-ended"));
process.on("message", message => {
  if (message.type === "cancel") { stop(message.reason ?? "cancelled"); return; }
  if (message.type !== "start" || started) return;
  started = true;
  ({ record, logDir } = message);
  regex = record.match === null ? null : new RegExp(record.match);
  try {
    mkdirSync(logDir, { recursive: true, mode: 0o700 });
    // A restarted command learns it is one, so it can drop a catch-up window it already reported.
    const env = record.restarted_from ? { ...process.env, BACKGROUND_JOB_RESTARTED_FROM: record.restarted_from } : process.env;
    child = spawn("bash", ["-c", record.command], { cwd: record.cwd, env, detached: true, stdio: ["ignore", "pipe", "pipe"] });
  } catch (error) { void finish(null, null, error); return; }
  child.once("error", error => { void finish(null, null, error); });
  child.once("spawn", () => {
    try { writeRecord(record.record_path, { ...record, state: "running", pid: child.pid }); }
    catch (error) { storageError = String(error); stop("failed"); }
    send({ type: "started", pid: child.pid });
    deadline = setTimeout(() => stop("timed-out"), record.timeout_seconds * 1000);
  });
  child.stdout.on("data", chunk => data("stdout", chunk));
  child.stderr.on("data", chunk => data("stderr", chunk));
  child.once("exit", (code, signal) => {
    // Allow queued pipe data to drain, but never wait on detached descendants.
    drainTimer = setTimeout(() => { void finish(code, signal); }, 50);
    child.once("close", () => { void finish(code, signal); });
  });
});
