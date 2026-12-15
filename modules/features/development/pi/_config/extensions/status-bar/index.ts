import { homedir } from "node:os";
import type { ExtensionAPI, ExtensionContext, Theme } from "@earendil-works/pi-coding-agent";
import { parseColor, styleText, truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import { storedAgentName } from "../hcom-session-name/index.ts";

const CACHE_ALERT_PERCENT = 90;
const DEFAULT_RESERVE_TOKENS = 16384;

export interface Limits {
  windows: Array<{ label: string; percent: number }>;
}

export interface Stats {
  cost: number;
  overageCost: number;
  cacheHitPercent?: number;
  limits?: Limits;
  nativeModel?: string;
  workedMs: number;
  toolMs: number;
  typed: number;
}

export interface BarInput {
  cwd: string;
  sessionName?: string;
  /** The hcom name in front of the session name, shown as a badge. */
  agent?: string;
  contextTokens?: number | null;
  contextCap: number;
  stats: Stats;
  model: string;
  thinking?: string;
  defaultThinking?: string;
  statuses: string[];
}

type Style = Pick<Theme, "fg"> & Partial<Pick<Theme, "bg" | "bold">>;

interface BadgeColors {
  foreground?: string;
  background?: string;
}

function badgeColor(value: unknown, theme: Theme) {
  if (typeof value !== "string") return undefined;
  if (/^#[0-9a-f]{6}$/i.test(value)) return parseColor(value);
  return Object.hasOwn(theme.colors, value) ? theme.colors[value as keyof Theme["colors"]] : undefined;
}

function tokens(n: number): string {
  if (n >= 1_000_000) return `${+(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${Math.round(n / 1_000)}k`;
  return `${n}`;
}

function span(ms: number): string {
  const minutes = Math.floor(ms / 60_000);
  if (minutes < 1) return `${Math.round(ms / 1000)}s`;
  if (minutes < 60) return `${minutes}m`;
  return `${Math.floor(minutes / 60)}h${String(minutes % 60).padStart(2, "0")}m`;
}

function money(n: number): string {
  return n >= 100 ? `$${Math.round(n)}` : `$${n.toFixed(2)}`;
}

function level(style: Style, percent: number, text: string): string {
  if (percent > 90) return style.fg("error", text);
  if (percent > 70) return style.fg("warning", text);
  return text;
}

/** The model slug. Claude Code's "default" alias shows the model that answered last. */
export function modelLabel(id: string | undefined, nativeModel: string | undefined): string {
  if (!id) return "no model";
  return id === "default" && nativeModel ? nativeModel : id;
}

/** The context size at which Pi compacts, when a per-model reserve lowers it. */
export function contextCap(window: number, settings: any, provider?: string, id?: string): number {
  const override = settings?.compaction?.modelOverrides?.[`${provider}/${id}`]?.reserveTokens;
  if (typeof override !== "number") return window;
  return Math.max(0, window - (override ?? DEFAULT_RESERVE_TOKENS));
}

/** Claude Code reports plan limits in a diagnostic on each assistant message. */
export function claudeLimits(details: any): Limits | undefined {
  const windows = details?.unifiedWindows;
  if (!windows || typeof windows !== "object") return undefined;
  const label: Record<string, string> = { five_hour: "5h", seven_day: "7d" };
  const out = Object.entries(windows)
    .filter(([key, w]: [string, any]) => label[key] && typeof w?.utilization === "number")
    .map(([key, w]: [string, any]) => ({ label: label[key]!, percent: w.utilization * 100 }));
  return out.length ? { windows: out } : undefined;
}

/** Codex reports plan limits in a `codex.rate_limits` stream event. */
export function codexLimits(data: any): Limits | undefined {
  const limits = data?.rate_limits;
  if (!limits) return undefined;
  const out = [limits.primary, limits.secondary]
    .filter((w: any) => typeof w?.used_percent === "number")
    .map((w: any) => ({
      label: w.window_minutes % 1440 === 0 ? `${w.window_minutes / 1440}d` : `${Math.round(w.window_minutes / 60)}h`,
      percent: w.used_percent,
    }));
  return out.length ? { windows: out } : undefined;
}

function typedByUser(message: any): boolean {
  const content = message.content;
  const text = typeof content === "string" ? content : content?.find?.((c: any) => c?.type === "text")?.text ?? "";
  return !text.startsWith("<hcom>");
}

/** Total length of the union of [start, end) intervals, so parallel tool calls count once. */
function unionMs(intervals: Array<[number, number]>): number {
  let total = 0;
  let end = -Infinity;
  for (const [a, b] of intervals.sort((x, y) => x[0] - y[0])) {
    if (b <= end) continue;
    total += b - Math.max(a, end);
    end = b;
  }
  return total;
}

/**
 * Index of the first entry the totals count. A fork or clone skips the entries copied from the
 * parent, which keep their old timestamps.
 */
export function countFrom(entries: any[], forkedAt?: string): number {
  if (!forkedAt) return 0;
  const own = entries.findIndex((entry) => typeof entry.timestamp === "string" && entry.timestamp >= forkedAt);
  return own < 0 ? entries.length : own;
}

/**
 * Totals from `entries[from]` on, like Pi's footer, plus the cost charged while Claude Code used usage
 * credits. Limits and the model come from all entries, because they are states, not totals.
 */
export function sessionStats(entries: any[], from = 0): Stats {
  let typed = 0;
  let modelMs = 0;
  const tools: Array<[number, number]> = [];
  let cost = 0;
  let overageCost = 0;
  let cacheHitPercent: number | undefined;
  let limits: Limits | undefined;
  let nativeModel: string | undefined;
  entries.forEach((entry, i) => {
    const message = entry.type === "message" ? entry.message : undefined;
    const counted = i >= from;
    const usage =
      entry.type === "usage" ? entry.usage
      : message?.role === "assistant" || message?.role === "toolResult" ? message.usage
      : (entry.type === "branch_summary" || entry.type === "compaction") ? entry.usage
      : undefined;
    const at = typeof message?.timestamp === "number" ? message.timestamp : Date.parse(entry.timestamp);
    if (counted && message?.role === "user" && typedByUser(message)) typed++;
    if (counted && message?.role === "assistant" && typeof message.durationMs === "number") modelMs += message.durationMs;
    if (counted && message?.role === "toolResult" && typeof message.durationMs === "number" && Number.isFinite(at))
      tools.push([at - message.durationMs, at]);
    const entryCost = counted ? (usage?.cost?.total ?? 0) : 0;
    cost += entryCost;
    if (message?.role !== "assistant") return;
    const rate = (message.diagnostics ?? []).find((d: any) => d?.type === "claude-code.rate-limit")?.details;
    if (rate?.isUsingOverage === true) overageCost += entryCost;
    const native = (message.diagnostics ?? []).find((d: any) => d?.type === "claude-code.native-assistant.v1")
      ?.details?.carrier?.message?.model;
    if (typeof native === "string") nativeModel = native;
    limits = claudeLimits(rate) ?? (message.provider === "claude-code" ? limits : undefined);
    const prompt = (usage?.input ?? 0) + (usage?.cacheRead ?? 0) + (usage?.cacheWrite ?? 0);
    cacheHitPercent = prompt > 0 && (usage.cacheRead > 0 || usage.cacheWrite > 0) ? (usage.cacheRead / prompt) * 100 : undefined;
  });
  const toolMs = unionMs(tools);
  return { cost, overageCost, workedMs: modelMs + toolMs, toolMs, typed, ...(cacheHitPercent === undefined ? {} : { cacheHitPercent }), ...(limits ? { limits } : {}), ...(nativeModel ? { nativeModel } : {}) };
}

function home(path: string): string {
  const h = homedir();
  return path === h || path.startsWith(h + "/") ? "~" + path.slice(h.length) : path;
}

function row(left: string, right: string, width: number, ellipsis: string): string {
  if (!right) return truncateToWidth(left, width, ellipsis);
  const room = width - visibleWidth(right) - 2;
  if (room < 8) return truncateToWidth(left, width, ellipsis);
  const shown = truncateToWidth(left, room, ellipsis);
  return shown + " ".repeat(width - visibleWidth(shown) - visibleWidth(right)) + right;
}

export function renderBar(style: Style, input: BarInput, width: number, renderBadge?: (agent: string) => string): string[] {
  const dim = (text: string) => style.fg("dim", text);
  const sep = dim(" · ");
  const { stats } = input;

  const usage: string[] = [];
  if (input.contextCap > 0) {
    if (input.contextTokens == null) usage.push(dim(`?/${tokens(input.contextCap)}`));
    else {
      const percent = (input.contextTokens / input.contextCap) * 100;
      usage.push(level(style, percent, dim(`${percent.toFixed(1)}%/${tokens(input.contextCap)}`)));
    }
  }
  if (stats.cost > 0) {
    const over = stats.overageCost > 0 ? style.fg("warning", `+${money(stats.overageCost)}`) : "";
    usage.push(dim(money(stats.cost - stats.overageCost)) + over);
  }
  if (stats.typed > 0) usage.push(dim(`${stats.typed}↑`));
  if (stats.cacheHitPercent !== undefined && stats.cacheHitPercent < CACHE_ALERT_PERCENT)
    usage.push(style.fg("warning", `CH${stats.cacheHitPercent.toFixed(0)}%`));

  const work = stats.workedMs > 0 ? dim(`work ${span(stats.workedMs)}`) + sep + dim(`tools ${span(stats.toolMs)}`) : "";
  const limits = (stats.limits?.windows ?? [])
    .map((w) => level(style, w.percent, dim(`${Math.round(w.percent)}%`)))
    .join(dim("/"));
  const bold = (text: string) => style.bold?.(text) ?? text;
  const thinking = input.thinking ?? "off";
  const levelLabel = thinking === input.defaultThinking ? dim(thinking) : bold(dim(thinking));
  const model = dim(`${input.model}/`) + levelLabel;
  const plan = limits ? limits + sep + model : model;

  const prefix = input.agent ? `${input.agent} · ` : "";
  const task = input.sessionName?.startsWith(prefix) ? input.sessionName.slice(prefix.length) : input.sessionName;
  const defaultBadge = (agent: string) => style.bg
    ? style.bg("customMessageBg", style.fg("accent", bold(` ${agent} `)))
    : style.fg("accent", bold(agent));
  const badge = input.agent ? (renderBadge ?? defaultBadge)(input.agent) + " " : "";
  const title = badge + (task && task !== input.agent ? bold(task) : "");
  const lines = [
    row(title, work, width, dim("...")),
    row([dim(home(input.cwd)), ...usage].join(sep), plan, width, dim("...")),
  ];
  if (input.statuses.length) lines.push(truncateToWidth(input.statuses.join(" "), width, dim("...")));
  return lines;
}

export default function (pi: ExtensionAPI) {
  let codex: Limits | undefined;
  let redraw: (() => void) | undefined;
  pi.on("thinking_level_select", () => redraw?.());

  pi.on("provider_stream_event", (event: any) => {
    const data = event?.data;
    if (data?.type !== "codex.rate_limits") return;
    codex = codexLimits(data) ?? codex;
    redraw?.();
  });

  pi.on("session_start", (_event, ctx: ExtensionContext) => {
    if (!ctx.hasUI) return;
    codex = undefined;
    const { statusBar } = pi.getSettings() as { statusBar?: { badge?: BadgeColors } };
    ctx.ui.setFooter((tui, theme, footerData) => {
      const renderBadge = statusBar?.badge
        ? (agent: string) => styleText(` ${agent} `, {
          fg: badgeColor(statusBar.badge?.foreground, theme) ?? theme.colors.accent,
          bg: badgeColor(statusBar.badge?.background, theme) ?? theme.colors.customMessageBg,
          bold: true,
        }, theme.getColorMode())
        : undefined;
      redraw = () => tui.requestRender();
      const unsubscribe = footerData.onBranchChange(() => tui.requestRender());
      let cacheKey = "";
      let agent: string | undefined;
      let cached: Stats = { cost: 0, overageCost: 0, workedMs: 0, toolMs: 0, typed: 0 };
      return {
        dispose() {
          unsubscribe();
          redraw = undefined;
        },
        invalidate() {},
        render(width: number): string[] {
          const entries = ctx.sessionManager.getEntries();
          const key = `${entries.length}:${ctx.sessionManager.getLeafId()}`;
          if (key !== cacheKey) {
            const header = ctx.sessionManager.getHeader() as any;
            const branch = ctx.sessionManager.getBranch();
            cached = sessionStats(branch, countFrom(branch, header?.parentSession ? header.timestamp : undefined));
            agent = storedAgentName(entries);
            cacheKey = key;
          }
          const model = ctx.model;
          const stats = model?.provider === "openai-codex" ? { ...cached, limits: codex }
            : model?.provider === "claude-code" ? cached
            : { ...cached, limits: undefined };
          const settings = pi.getSettings() as any;
          const thinking = pi.getThinkingLevel();
          const usage = ctx.getContextUsage();
          const statuses = [...footerData.getExtensionStatuses().entries()]
            .sort(([a], [b]) => a.localeCompare(b))
            .map(([, text]) => text.replace(/[\r\n\t]+/g, " "));
          return renderBar(theme, {
            cwd: ctx.sessionManager.getCwd(),
            sessionName: ctx.sessionManager.getSessionName(),
            ...(agent ? { agent } : {}),
            contextTokens: usage?.tokens ?? null,
            contextCap: contextCap(usage?.contextWindow ?? model?.contextWindow ?? 0, settings, model?.provider, model?.id),
            stats,
            model: modelLabel(model?.id, cached.nativeModel),
            thinking,
            defaultThinking: settings.defaultThinkingLevel ?? "medium",
            statuses,
          }, width, renderBadge);
        },
      };
    });
  });
}
