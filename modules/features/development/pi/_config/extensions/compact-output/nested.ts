import type {
  ToolExecutionEndEvent,
  ToolExecutionStartEvent,
} from "@earendil-works/pi-coding-agent";
import { nestedDetail, oneLine, record, shortToolName } from "./activity.js";
import type { Style } from "./layout.js";

type Status = "running" | "ok" | "error" | "cancelled";

interface NestedCall {
  id: string;
  name: string;
  detail: string;
  status: Status;
  durationMs?: number;
}

const PREVIEW_LIMIT = 8;

export class NestedCalls {
  private readonly calls = new Map<string, NestedCall>();

  start(event: ToolExecutionStartEvent, cwd: string): void {
    if (this.calls.has(event.toolCallId)) return;
    this.calls.set(event.toolCallId, {
      id: event.toolCallId,
      name: event.toolName,
      detail: nestedDetail(event.toolName, event.args, cwd),
      status: "running",
    });
  }

  end(event: ToolExecutionEndEvent): void {
    const call = this.calls.get(event.toolCallId);
    if (!call) return;
    call.status = event.isError ? "error" : "ok";
    if (event.durationMs !== undefined) call.durationMs = event.durationMs;
  }

  cancel(): void {
    for (const call of this.calls.values()) {
      if (call.status === "running") call.status = "cancelled";
    }
  }

  rows(style: Style, details: unknown): string[] {
    const calls = this.calls.size
      ? [...this.calls.values()]
      : restoredCalls(details);
    const rows: string[] = [];
    const prefix = `   ${style.fg("dim", "└ ")}`;
    const hidden = calls.length - PREVIEW_LIMIT;
    if (hidden > 0)
      rows.push(
        `${prefix}${style.fg("muted", `... (${hidden} earlier ${hidden === 1 ? "call" : "calls"})`)}`,
      );
    for (const call of calls.slice(-PREVIEW_LIMIT)) {
      const { icon, color } = statusMark(call.status);
      const detail = call.detail ? ` ${style.fg("muted", call.detail)}` : "";
      const ms = call.durationMs;
      const elapsed =
        ms === undefined
          ? ""
          : ` ${style.fg("dim", ms < 1000 ? `${Math.round(ms)}ms` : `${(ms / 1000).toFixed(1)}s`)}`;
      rows.push(
        `${prefix}${style.fg(color, icon)} ${style.fg("toolTitle", shortToolName(call.name))}${detail}${elapsed}`,
      );
    }
    return rows;
  }
}

function statusMark(status: Status): {
  icon: string;
  color: "warning" | "success" | "error" | "dim";
} {
  switch (status) {
    case "running":
      return { icon: "…", color: "warning" };
    case "ok":
      return { icon: "✓", color: "success" };
    case "error":
      return { icon: "✗", color: "error" };
    case "cancelled":
      return { icon: "⊘", color: "dim" };
  }
}

function restoredCalls(details: unknown): NestedCall[] {
  const input = record(details).calls;
  if (!Array.isArray(input)) return [];
  return input.map((item: unknown) => {
    const call = record(item);
    const status = call.status;
    return {
      id: typeof call.id === "string" ? call.id : "",
      name: typeof call.name === "string" ? call.name : "tool",
      detail: typeof call.args === "string" ? oneLine(call.args) : "",
      status:
        status === "running" || status === "error" || status === "cancelled"
          ? status
          : "ok",
      ...(typeof call.durationMs === "number"
        ? { durationMs: call.durationMs }
        : {}),
    };
  });
}
