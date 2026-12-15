import type { AgentToolResult } from "@earendil-works/pi-agent-core";
import type {
  ExtensionAPI,
  ToolRenderers,
} from "@earendil-works/pi-coding-agent";
import { Text, type Component } from "@earendil-works/pi-tui";
import { argumentSummary } from "./activity.js";
import { ExpandedPanel } from "./expanded.js";
import {
  ActivitySession,
  type RenderContext,
  type ToolView,
} from "./session.js";

const empty: Component = { render: () => [], invalidate() {} };

// Tools whose result is for the user to see, so it stays visible when tools are collapsed.
const NATIVE_RESULTS = new Set(["questionnaire", "present"]);

export function registerRenderer(
  pi: ExtensionAPI,
  session: ActivitySession,
): void {
  pi.registerToolRenderer((name, next): ToolRenderers => {
    const native = next();
    const rows = new WeakMap<
      object,
      {
        view: ToolView;
        call: Component | undefined;
        result: Component | undefined;
      }
    >();
    const rowFor = (context: RenderContext, style: ToolView["style"]) => {
      let row = rows.get(context.state);
      if (!row) {
        row = {
          view: { name, context, style, details: undefined, hasResult: false },
          call: undefined,
          result: undefined,
        };
        rows.set(context.state, row);
      }
      row.view.context = context;
      row.view.style = style;
      session.update(row.view);
      return row;
    };
    return {
      renderShell: "self",
      renderCall(args: unknown, theme, context: RenderContext): Component {
        const row = rowFor(context, theme);
        if (context.expanded) {
          row.call =
            native?.renderCall?.(args, theme, {
              ...context,
              lastComponent: row.call,
            }) ?? new Text(`${name} ${argumentSummary(args)}`, 0, 0);
          return new ExpandedPanel(row.call, theme);
        }
        return {
          render: (width) => session.render(row.view, width),
          invalidate() {},
        };
      },
      renderResult(
        result: AgentToolResult<unknown>,
        options,
        theme,
        context: RenderContext,
      ): Component {
        const row = rowFor(context, theme);
        row.view.details = result.details;
        row.view.hasResult = true;
        if (NATIVE_RESULTS.has(name) && !context.isError && native?.renderResult) {
          return native.renderResult(result, options, theme, context);
        }
        if (!options.expanded) return empty;
        row.result =
          native?.renderResult?.(result, options, theme, {
            ...context,
            lastComponent: row.result,
          }) ??
          new Text(
            result.content
              .filter((block) => block.type === "text")
              .map((block) => block.text)
              .join("\n"),
            0,
            0,
          );
        return new ExpandedPanel(row.result, theme);
      },
    };
  });
}
