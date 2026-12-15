import type {
  ExtensionContext,
  ToolExecutionEndEvent,
  ToolExecutionStartEvent,
  ToolRenderers,
} from "@earendil-works/pi-coding-agent";
import { argumentSummary, describeTool, record } from "./activity.js";
import { truncateToWidth } from "@earendil-works/pi-tui";
import { activityRows, summaryRows, type Style } from "./layout.js";
import { NestedCalls } from "./nested.js";
import { SUMMARY_ENTRY, Summary, type Timings } from "./summary.js";
import { CallClock, ThinkingClock, Ticker } from "./timing.js";

type NativeRenderContext = Parameters<
  NonNullable<ToolRenderers["renderCall"]>
>[2];
export type RenderContext = Omit<NativeRenderContext, "args" | "state"> & {
  args: unknown;
  state: object;
};

export interface ToolView {
  readonly name: string;
  context: RenderContext;
  style: Style;
  details: unknown;
  hasResult: boolean;
}

interface Call {
  readonly id: string;
  readonly clock: CallClock;
  readonly nested: NestedCalls;
  /** Position in the turn, in announce order. */
  readonly order: number;
  view?: ToolView;
}

class Turn {
  readonly calls = new Map<string, Call>();
  readonly summary = new Summary();
  readonly thinking = new ThinkingClock();
  readonly startedAt = Date.now();
  lastAnnounced: string | undefined;
  lastSeen: string | undefined;
  /** The newest call that has a component on screen. */
  shown: Call | undefined;
  finished = false;
  workedMs = 0;
  endedAt: number | undefined;

  call(id: string): Call {
    let call = this.calls.get(id);
    if (!call) {
      call = {
        id,
        clock: new CallClock(),
        nested: new NestedCalls(),
        order: this.calls.size,
      };
      this.calls.set(id, call);
    }
    return call;
  }

  announce(id: string, name: string): void {
    this.call(id);
    this.summary.count(id, name);
    this.lastAnnounced = id;
  }

  timings(): Timings {
    return {
      thinkingMs: this.thinking.milliseconds,
      workedMs: this.workedMs,
      ...(this.endedAt === undefined ? {} : { endedAt: this.endedAt }),
    };
  }

  liveTimings(): Timings {
    const now = Date.now();
    return { thinkingMs: this.thinking.elapsed(), workedMs: now - this.startedAt, endedAt: now };
  }

  /** The call that carries the summary line: the newest one on screen. */
  host(): string | undefined {
    if (this.finished) return this.lastAnnounced ?? this.lastSeen;
    return this.shown?.id;
  }

  finish(): void {
    this.thinking.close();
    this.finished = true;
    this.endedAt = Date.now();
    this.workedMs = Math.max(0, this.endedAt - this.startedAt);
  }
}

export class ActivitySession {
  private active = false;
  private live: Turn | undefined;
  private readonly turns = new Map<string, Turn>();
  private readonly ticker = new Ticker();

  /** `thinkingHidden` reads Pi's hideThinkingBlock setting, which the user toggles at any time. */
  constructor(private readonly thinkingHidden: () => boolean = () => false) {}

  start(ctx: ExtensionContext): void {
    this.shutdown();
    this.active = ctx.mode === "tui";
    if (this.active) this.restore(ctx);
  }

  shutdown(): void {
    this.ticker.stop();
    this.live = undefined;
    this.turns.clear();
    this.active = false;
  }

  prompt(messageType: "user" | "custom"): void {
    if (!this.active) return;
    if (messageType === "custom" && this.live) {
      this.live.thinking.close();
      this.live.finished = false;
    } else {
      if (this.live && !this.live.finished) this.live.finish();
      this.redraw();
      this.ticker.stop();
      this.live = new Turn();
    }
    this.redraw();
  }

  reopen(): void {
    if (this.live) this.live.finished = false;
    this.redraw();
  }

  thinking(event: "start" | "end"): void {
    if (event === "start") this.live?.thinking.start();
    else this.live?.thinking.close();
  }

  announce(calls: ReadonlyArray<{ id: string; name: string }>): void {
    if (!this.active) return;
    this.live ??= new Turn();
    this.live.thinking.close();
    for (const call of calls) {
      this.live.announce(call.id, call.name);
      this.turns.set(call.id, this.live);
    }
    this.redraw();
  }

  settle(): Timings | undefined {
    const turn = this.live;
    if (!turn || turn.finished) return undefined;
    turn.finish();
    this.ticker.stop();
    this.redraw();
    return turn.timings();
  }

  update(view: ToolView): void {
    const turn = this.bind(view);
    if (!turn) return;
    const call = turn.call(view.context.toolCallId);
    if (!view.context.isPartial) call.clock.finish();
    if (!view.context.isPartial || view.context.expanded)
      this.ticker.stop(call);
  }

  render(view: ToolView, width: number): string[] {
    if (width <= 0) return [];
    const turn = this.bind(view);
    const { context, style } = view;
    const id = context.toolCallId;
    if (!turn) {
      const args = argumentSummary(context.args);
      return [truncateToWidth(`● ${view.name}${args ? `(${args})` : ""}`, width, "…")];
    }
    const call = turn.call(id);
    if (call.view !== view) return [];
    const host = turn.host() === id;
    const summary = () =>
      summaryRows(style, turn.summary.text(turn.finished ? turn.timings() : turn.liveTimings()), width, !turn.finished);
    // Hidden thinking: the turn is one summary line that counts up until the turn settles.
    if (this.thinkingHidden()) {
      if (!host) return [];
      if (!turn.finished) this.ticker.watch(turn, () => this.redraw());
      return summary();
    }
    // Visible thinking: every call keeps its row; the settled turn adds its summary under the last one.
    const ready = context.argsComplete || context.executionStarted || view.hasResult || turn.summary.has(id);
    if (!ready) return [];
    if (context.isPartial && !turn.finished)
      this.ticker.watch(call, () => view.context.invalidate());
    else this.ticker.stop(call);
    const nested =
      view.name === "codemode" ? call.nested.rows(style, view.details) : [];
    const rows = activityRows(
      style,
      describeTool(view.name, context.args, context.cwd),
      call.clock.text(context.isPartial && !turn.finished, context.durationMs),
      context.isPartial && !turn.finished,
      context.isError,
      nested,
    ).map((row) => truncateToWidth(row, width, "…"));
    return turn.finished && host ? [...rows, "", ...summary()] : rows;
  }

  nestedStart(event: ToolExecutionStartEvent, cwd: string): void {
    const call = this.parent(event.parentToolCallId);
    if (!call) return;
    call.nested.start(event, cwd);
    call.view?.context.invalidate();
  }

  nestedEnd(event: ToolExecutionEndEvent): void {
    const parent = this.parent(event.parentToolCallId);
    if (parent) {
      parent.nested.end(event);
      parent.view?.context.invalidate();
    } else if (!event.parentToolCallId) {
      const turn = this.turns.get(event.toolCallId);
      const call = turn?.calls.get(event.toolCallId);
      call?.nested.cancel();
      call?.view?.context.invalidate();
    }
  }

  private parent(id: string | undefined): Call | undefined {
    if (!id || !this.live?.summary.has(id)) return undefined;
    return this.live.calls.get(id);
  }

  private bind(view: ToolView): Turn | undefined {
    const id = view.context.toolCallId;
    let turn = this.turns.get(id);
    if (!turn && this.live) {
      turn = this.live;
      turn.lastSeen = id;
      this.turns.set(id, turn);
    }
    if (turn) {
      const call = turn.call(id);
      call.view = view;
      if (!turn.shown || call.order > turn.shown.order) turn.shown = call;
    }
    return turn;
  }

  private redraw(): void {
    // One invalidation requests a transcript repaint. All rows read the current turn state when they render.
    this.live?.shown?.view?.context.invalidate();
  }

  private restore(ctx: ExtensionContext): void {
    let branch: ReturnType<ExtensionContext["sessionManager"]["getBranch"]>;
    try {
      branch = ctx.sessionManager.getBranch();
    } catch {
      ctx.ui?.notify(
        "Cannot restore tool activity from this session branch.",
        "warning",
      );
      return;
    }
    let turn: Turn | undefined;
    for (const entry of branch) {
      if (entry.type === "message" && entry.message.role === "user")
        turn = new Turn();
      if (entry.type === "message" && entry.message.role === "assistant") {
        turn ??= new Turn();
        if (entry.message.durationMs !== undefined)
          turn.workedMs += entry.message.durationMs;
        for (const block of entry.message.content) {
          if (block.type !== "toolCall") continue;
          turn.announce(block.id, block.name);
          this.turns.set(block.id, turn);
        }
        turn.finished = true;
      }
      if (entry.type === "custom" && entry.customType === SUMMARY_ENTRY) {
        turn ??= new Turn();
        const data = record(entry.data);
        if (
          typeof data.thinkingMs === "number" &&
          Number.isFinite(data.thinkingMs)
        )
          turn.thinking.milliseconds = Math.max(0, data.thinkingMs);
        if (typeof data.workedMs === "number" && Number.isFinite(data.workedMs))
          turn.workedMs = Math.max(0, data.workedMs);
        if (typeof data.endedAt === "number" && Number.isFinite(data.endedAt))
          turn.endedAt = data.endedAt;
        turn.finished = true;
      }
    }
  }
}
