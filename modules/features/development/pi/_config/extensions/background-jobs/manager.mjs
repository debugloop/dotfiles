import { fork } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { clean, envelope, limits, tail, validate, writeRecord } from "./protocol.mjs";

function alive(pid) {
  try { process.kill(pid, 0); return true; }
  catch (error) { return error.code === "EPERM"; }
}

export class JobManager {
  /** @param {{agentDir: string, sessionId: string, cwd: string, notify?: (wake: any) => void, changed?: () => void}} options */
  constructor({ agentDir, sessionId, cwd, notify = () => {}, changed = () => {} }) {
    this.owner = { kind: "pi", id: sessionId, runtime_id: randomUUID() };
    this.cwd = cwd;
    this.directory = join(agentDir, "background-jobs", sessionId);
    this.runtimeDirectory = null;
    this.jobs = new Map();
    this.notify = notify;
    this.changed = changed;
    this.closing = false;
    this.errors = [];
    // Recover records only, never signal a PID from a previous runtime.
    for (const source of [this.directory, join(agentDir, "background-watches", sessionId)]) {
      if (!existsSync(source)) continue;
      for (const runtime of readdirSync(source)) {
        const directory = join(source, runtime);
        if (!statSync(directory).isDirectory()) continue;
        for (const filename of readdirSync(directory).filter(name => name.endsWith(".json"))) {
          try {
            const record = JSON.parse(readFileSync(join(directory, filename), "utf8"));
            if (record.owner?.id !== sessionId || record.id + ".json" !== filename) continue;
            if (this.jobs.has(record.id)) continue;
            record.record_path = join(directory, filename);
            const item = { record, recovered: true };
            if (record.state !== "terminal" && record.pid && !alive(record.pid)) this.vanish(item);
            this.jobs.set(record.id, item);
          } catch (error) { this.errors.push(`Unreadable job record ${filename}: ${error.message}`); }
        }
      }
    }
  }

  /**
   * Closes a recovered record whose process is gone: its runner died before it could write a
   * terminal record, for example after a hard kill. The record is acknowledged at once, so it
   * neither wakes nor restarts. A live PID stays uncertain: it may be the job or a reused PID.
   */
  vanish(item) {
    item.record = {
      ...item.record, state: "terminal", delivery: "acknowledged",
      wake: envelope(item.record, { reason: "vanished", exit_code: null, signal: null, matched_lines: 0,
        stdout: "", stderr: `Process ${item.record.pid} was gone when a later runtime read this record`, truncated: false }),
    };
    try { this.save(item); }
    catch (error) { this.errors.push(`Cannot close vanished job ${item.record.id}: ${error.message}`); }
  }

  list() { return [...this.jobs.values()].map(item => ({ ...item.record, recovered: item.recovered ?? false })); }
  read(id) {
    const item = this.jobs.get(id);
    if (!item) throw new Error(`Unknown job: ${id}`);
    return { ...item.record, recovered: item.recovered ?? false };
  }
  save(item) { writeRecord(item.record.record_path, item.record); }
  async start(params, signal, restartedFrom = undefined) {
    if (this.closing) throw new Error("Session is closing");
    if (signal?.aborted) throw new Error("Job start cancelled");
    const config = validate(params, this.cwd);
    config.cwd = realpathSync(config.cwd);
    if (!statSync(config.cwd).isDirectory()) throw new Error("cwd is not a directory");
    const active = [...this.jobs.values()].filter(item => item.child && item.record.state !== "terminal");
    const duplicate = config.key && active.find(item => item.record.key === config.key);
    if (duplicate) throw new Error(`Duplicate key ${config.key}; existing job ${duplicate.record.id}`);
    if (active.length >= 32) throw new Error("At most 32 running jobs per runtime");
    const id = randomUUID();
    const path = join(this.directory, this.owner.runtime_id, `${id}.json`);
    const record = {
      ...config, id, event_id: randomUUID(), owner: this.owner, state: "starting", delivery: "none",
      started_at: new Date().toISOString(), record_path: path, restarted_from: restartedFrom,
    };
    const item = { record };
    // Synchronous reservation before the first await makes concurrent tool calls atomic.
    this.save(item);
    this.jobs.set(id, item);
    if (!this.runtimeDirectory) {
      this.runtimeDirectory = mkdtempSync(join(tmpdir(), "pi-background-jobs-"));
    }
    item.logDir = join(this.runtimeDirectory, id);
    mkdirSync(item.logDir, { mode: 0o700 });
    let child;
    try {
      child = fork(fileURLToPath(new URL("./runner.mjs", import.meta.url)), [], {
        stdio: ["ignore", "ignore", "ignore", "ipc"], execArgv: [],
      });
    } catch (error) {
      this.fallback(item, "spawn-error", error.message);
      throw error;
    }
    item.child = child;
    item.done = new Promise(resolve => { item.resolveDone = resolve; });
    const startup = new Promise((resolve, reject) => {
      item.resolveStart = resolve;
      item.rejectStart = reject;
    });
    child.on("message", message => {
      if (message.type === "started") {
        item.pid = message.pid;
        item.record = { ...item.record, state: item.record.state === "stopping" ? "stopping" : "running" };
        item.resolveStart(this.read(id));
        this.changed();
      } else if (message.type === "stream") {
        // A stream wake needs no ack and is not saved: the job keeps running and reports again.
        if (this.closing) return;
        item.record.streamed = (item.record.streamed ?? 0) + 1;
        try {
          this.notify(envelope({ ...item.record, event_id: randomUUID() }, { reason: "stream", exit_code: null, signal: null,
            stdout: message.stdout, stderr: "", truncated: false, at: message.at }));
        } catch (error) { this.errors.push(`Job ${id} stream wake failed: ${error.message}`); }
        this.changed();
      } else if (message.type === "terminal" || message.type === "persistence-error") {
        item.record = message.record;
        if (message.type === "persistence-error") {
          item.persistenceError = true;
          this.errors.push(`Job ${id}: ${message.error}. Recovery: ${message.recovery_path}`);
        }
        item.terminal = true;
        if (message.record.wake.reason === "spawn-error") item.rejectStart(new Error(message.record.wake.stderr));
        else if (!item.pid) item.rejectStart(new Error("Job ended during startup"));
        this.deliver(item);
      }
    });
    child.once("error", error => {
      item.rejectStart(error);
      this.fallback(item, "spawn-error", error.message);
      item.child = null;
      item.resolveDone();
    });
    child.once("exit", () => {
      clearTimeout(item.deadline);
      clearTimeout(item.forceTimer);
      signal?.removeEventListener("abort", abort);
      if (!item.terminal) {
        if (item.pid) {
          try { process.kill(-item.pid, "SIGKILL"); } catch (error) { if (error.code !== "ESRCH") this.errors.push(String(error)); }
        }
        this.fallback(item, this.closing ? "owner-ended" : "failed", "Job supervisor exited without a terminal record");
      }
      item.child = null;
      item.resolveDone();
      this.changed();
    });
    const abort = () => { void this.cancel(id); };
    signal?.addEventListener("abort", abort, { once: true });
    // An external deadline also bounds a supervisor stuck evaluating a regex.
    item.deadline = setTimeout(() => { void this.cancel(id, "timed-out"); }, config.timeout_seconds * 1000);
    child.send({ type: "start", record, logDir: item.logDir }, error => {
      if (error) { item.rejectStart(error); void this.cancel(id); }
    });
    this.changed();
    try { return await startup; }
    finally { signal?.removeEventListener("abort", abort); }
  }

  fallback(item, reason, error) {
    if (item.terminal) return;
    item.terminal = true;
    const diagnostic = stream => {
      try { return clean(tail(readFileSync(join(item.logDir, `${stream}.log`), "utf8"), limits[stream])); }
      catch { return ""; }
    };
    item.record = {
      ...item.record, state: "terminal", delivery: "pending",
      wake: envelope(item.record, { reason, exit_code: null, signal: null, matched_lines: 0,
        stdout: diagnostic("stdout"), stderr: tail(diagnostic("stderr") + "\n" + error, limits.stderr), truncated: true }),
    };
    try { this.save(item); }
    catch (failure) {
      item.persistenceError = true;
      this.errors.push(`Cannot save ${item.record.id}: ${failure.message}; recovery directory: ${item.logDir}`);
      try { writeRecord(join(item.logDir, "pending.json"), item.record); } catch { /* In-memory error remains visible. */ }
    }
    item.rejectStart?.(new Error(error));
    this.deliver(item);
  }

  deliver(item) {
    const suppressed = ["cancelled", "owner-ended", "owner-lost", "spawn-error"].includes(item.record.wake?.reason);
    if (this.closing || suppressed || item.persistenceError) { this.changed(); return; }
    try {
      this.notify(item.record.wake);
      // Queued is not acknowledged. Pending output survives until explicit ack.
      item.record.delivery = "queued";
      this.save(item);
    } catch (error) { this.errors.push(`Job ${item.record.id} wake remains pending: ${error.message}`); }
    this.changed();
  }
  restartCandidates() {
    return this.list().filter(record => record.restartable === true && record.state === "terminal" && record.delivery !== "acknowledged" && !record.restarted_as && ["owner-ended", "owner-lost"].includes(record.wake?.reason));
  }

  async restart(id, signal) {
    const item = this.jobs.get(id);
    if (!item) throw new Error(`Unknown job: ${id}`);
    if (this.closing) throw new Error("Session is closing");
    if (item.record.restartable !== true) throw new Error("This job did not opt into restart");
    if (item.restarting) throw new Error(`Job ${id} is already being restarted`);
    if (item.record.restarted_as) throw new Error(`Job already restarted as ${item.record.restarted_as}; use that ID`);
    if (item.record.state !== "terminal") throw new Error("Only a confirmed stopped job can be restarted; recovered process state may be uncertain");
    item.restarting = true;
    try {
      if (item.child) await item.done;
      const { command, label, key, match, timeout_seconds, cwd, restartable, stream, batch_seconds } = item.record;
      const replacement = await this.start({ command, label, key: key ?? undefined, match: match ?? undefined, timeout_seconds, cwd, restartable,
        ...(stream ? { stream, batch_seconds } : {}) }, signal, id);
      item.record.restarted_as = replacement.id;
      // Starting again consumes the shutdown/cancellation notice, but never
      // acknowledges an unconsumed normal result or failure.
      if (["owner-ended", "owner-lost", "cancelled"].includes(item.record.wake?.reason)) item.record.delivery = "acknowledged";
      try { this.save(item); }
      catch (error) { this.errors.push(`Replacement ${replacement.id} is running, but restart history for ${id} could not be saved: ${error.message}`); }
      this.changed();
      return replacement;
    } finally { item.restarting = false; }
  }

  replay(id) {
    const item = this.jobs.get(id);
    if (!item?.record.wake) throw new Error("No terminal wake to replay");
    if (this.closing) throw new Error("Session is closing");
    this.notify(item.record.wake);
    item.record.delivery = "queued";
    this.save(item);
    this.changed();
    return this.read(id);
  }
  ack(id) {
    const item = this.jobs.get(id);
    if (!item) throw new Error(`Unknown job: ${id}`);
    if (item.record.state !== "terminal" && !item.recovered) throw new Error("Cannot acknowledge a running job");
    item.record.state = "terminal";
    item.record.delivery = "acknowledged";
    this.save(item);
    this.changed();
    return this.read(id);
  }
  async cancel(id, reason = "cancelled") {
    const item = this.jobs.get(id);
    if (!item) throw new Error(`Unknown job: ${id}`);
    if (!item.child) {
      if (item.record.state !== "terminal") throw new Error("Recovered job has uncertain process state; no historical PID will be signalled");
      return this.read(id);
    }
    if (item.record.state !== "terminal") item.record.state = "stopping";
    this.changed();
    if (item.child.connected) item.child.send({ type: "cancel", reason }, () => {});
    if (!item.forceTimer) item.forceTimer = setTimeout(() => {
      // This PID is from the live IPC handshake, never a recovered record.
      if (item.pid) {
        try { process.kill(-item.pid, "SIGKILL"); } catch (error) { if (error.code !== "ESRCH") this.errors.push(String(error)); }
      }
      item.child?.kill("SIGKILL");
      this.fallback(item, reason, "Supervisor cleanup exceeded 4 seconds; process group killed");
    }, 4000);
    await item.done;
    return this.read(id);
  }
  async shutdown() {
    if (this.shutdownPromise) return this.shutdownPromise;
    this.closing = true;
    this.shutdownPromise = (async () => {
      await Promise.all([...this.jobs.values()].filter(item => item.child).map(item => this.cancel(item.record.id, "owner-ended")));
      // User policy: clean logs on clean shutdown; keep unresolved wakes and
      // cancellation summaries in the private durable spool, not full logs.
      if (![...this.jobs.values()].some(item => item.persistenceError)) {
        if (this.runtimeDirectory) rmSync(this.runtimeDirectory, { recursive: true, force: true });
      }
      for (const item of this.jobs.values()) {
        if (item.record.delivery === "acknowledged") rmSync(item.record.record_path, { force: true });
      }
    })();
    return this.shutdownPromise;
  }
}
