import { randomUUID } from "node:crypto";
import { closeSync, fsyncSync, mkdirSync, openSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { isAbsolute, dirname } from "node:path";
import { stripVTControlCharacters } from "node:util";

export const PREFIX = "BACKGROUND_JOB_WAKE ";
export const OUTPUT_LIMIT = 1024 * 1024;
export const LINE_LIMIT = 64 * 1024;
export const limits = { stdout: 24 * 1024, stderr: 8 * 1024 };

// Deliberately small portable regex grammar for the Pi and hcom adapters.
// No escape classes, backreferences, flags, lookaround, alternation or groups.
export function validateMatch(pattern) {
  if (typeof pattern !== "string" || !pattern.length || pattern.length > 512) throw new Error("match must contain 1–512 characters");
  let quantified = false;
  let quantifiers = 0;
  for (let i = 0; i < pattern.length; i++) {
    const c = pattern[i];
    if (c === "\\") {
      if (!pattern[++i] || /[A-Za-z0-9]/.test(pattern[i])) throw new Error("match only permits escaped punctuation");
      quantified = false;
    } else if (c === "[") {
      const start = ++i;
      for (; i < pattern.length && pattern[i] !== "]"; i++) {
        if (pattern[i] === "\\" || pattern[i] === "[") throw new Error("Unsupported match character class");
      }
      if (i === start || i >= pattern.length) throw new Error("Invalid match character class");
      quantified = false;
    } else if ("*+?".includes(c)) {
      if (i === 0 || quantified || "^$".includes(pattern[i - 1])) throw new Error("Invalid match quantifier");
      quantifiers++;
      if (quantifiers > 1 || !pattern.startsWith("^")) throw new Error("Quantified match patterns must start with ^ and contain at most one quantifier");
      quantified = true;
    } else if ("()|{}\n\r".includes(c)) {
      throw new Error("match supports literals, anchors, dot, character classes and * + ? only");
    } else {
      quantified = false;
    }
  }
  new RegExp(pattern);
  return pattern;
}

export function validate(params, defaultCwd) {
  const { command, label, key, match } = params;
  if (params.stream !== undefined && typeof params.stream !== "boolean") throw new Error("stream must be a boolean");
  const stream = params.stream === true;
  if (stream && match === undefined) throw new Error("stream needs match: only matched lines are streamed");
  const batch_seconds = params.batch_seconds ?? 30;
  if (!Number.isInteger(batch_seconds) || batch_seconds < 0 || batch_seconds > 3600) throw new Error("batch_seconds must be an integer from 0 to 3600");
  if (typeof command !== "string" || !command.trim() || command.includes("\0") || Buffer.byteLength(command) > 65536) throw new Error("command must be a nonempty shell string, at most 64 KiB");
  if (typeof label !== "string" || !label.length || label.length > 120 || /[\x00-\x1f\x7f]/.test(label)) throw new Error("label must contain 1–120 characters without controls");
  if (key !== undefined && (typeof key !== "string" || !key.length || key.length > 512)) throw new Error("key must contain 1–512 characters");
  if (match !== undefined) validateMatch(match);
  if (params.restartable !== undefined && typeof params.restartable !== "boolean") throw new Error("restartable must be a boolean");
  const restartable = params.restartable === true;
  const timeout_seconds = params.timeout_seconds ?? 28800;
  if (!Number.isInteger(timeout_seconds) || timeout_seconds < 1 || timeout_seconds > 259200) throw new Error("timeout_seconds must be an integer from 1 to 259200");
  const cwd = params.cwd ?? defaultCwd;
  if (typeof cwd !== "string" || !isAbsolute(cwd)) throw new Error("cwd must be absolute");
  return { command, label, key: key ?? null, match: match ?? null, timeout_seconds, cwd, restartable,
    ...(stream ? { stream, batch_seconds } : {}) };
}

export function tail(text, bytes) {
  const data = Buffer.from(text);
  if (data.length <= bytes) return text;
  let offset = data.length - bytes;
  while (offset < data.length && (data[offset] & 0xc0) === 0x80) offset++;
  return data.subarray(offset).toString("utf8");
}

export function clean(text) {
  return stripVTControlCharacters(text).replace(/[\x00-\x08\x0b-\x1f\x7f]/g, "");
}

export function writeRecord(path, record) {
  const dir = dirname(path);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const temporary = `${path}.${randomUUID()}.tmp`;
  let fd;
  try {
    fd = openSync(temporary, "wx", 0o600);
    writeFileSync(fd, JSON.stringify(record) + "\n");
    fsyncSync(fd);
    closeSync(fd);
    fd = undefined;
    renameSync(temporary, path);
    const directory = openSync(dir, "r");
    try { fsyncSync(directory); } finally { closeSync(directory); }
  } finally {
    if (fd !== undefined) closeSync(fd);
    try { unlinkSync(temporary); } catch (error) { if (error.code !== "ENOENT") throw error; }
  }
}

export function envelope(record, result) {
  return {
    version: 1, event_id: record.event_id, id: record.id, label: record.label,
    key: record.key, restartable: record.restartable === true, owner: record.owner, command: record.command, cwd: record.cwd,
    started_at: record.started_at, finished_at: new Date().toISOString(),
    ...result, match: record.match, record_path: record.record_path,
  };
}
