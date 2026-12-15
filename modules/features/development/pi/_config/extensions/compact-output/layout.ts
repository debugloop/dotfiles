import type { Theme } from "@earendil-works/pi-coding-agent";
import { truncateToWidth } from "@earendil-works/pi-tui";
import type { ToolDescription } from "./activity.js";

export type Style = Pick<Theme, "fg">;

export function activityRows(
  style: Style,
  tool: ToolDescription,
  elapsed: string,
  partial: boolean,
  error: boolean,
  nested: string[],
): string[] {
  const mark = partial
    ? ""
    : ` ${style.fg(error ? "error" : "success", error ? "✗" : "✓")}`;
  const rows = [
    ` ${style.fg("accent", "●")} ${style.fg("toolTitle", tool.label)}${style.fg("dim", ` · ${elapsed}`)}${mark}`,
  ];
  if (tool.command)
    rows.push(
      `   ${style.fg("dim", `└ ${tool.commandPrefix ?? ""}`)}${style.fg("muted", tool.command)}`,
    );
  return [...rows, ...nested];
}

/** The turn's summary line; `live` marks a turn that is still running. */
export function summaryRows(
  style: Style,
  text: string,
  width: number,
  live = false,
): string[] {
  if (width <= 0) return [];
  const mark = live ? style.fg("accent", "●") : style.fg("dim", "○");
  return [truncateToWidth(` ${mark} ${style.fg("muted", text)}`, width, "…")];
}
