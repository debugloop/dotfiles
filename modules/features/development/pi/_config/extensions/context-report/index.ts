/**
 * /context: shows how many tokens the fixed context of this session costs,
 * split into the user's Pi setup and the parts the current project adds.
 */
import { getAgentDir, type ExtensionAPI, type ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { Text } from "@earendil-works/pi-tui";
import { basename, resolve, sep } from "node:path";
import { analyzeContext, formatReport, type Measured, type Report, type Scope } from "./analysis.ts";

const ENTRY = "context-report";

function measure(ctx: ExtensionCommandContext): Measured {
  const usage = ctx.getContextUsage();
  const measured: Measured = { current: usage?.tokens ?? undefined, contextWindow: usage?.contextWindow };
  for (const entry of ctx.sessionManager.getBranch()) {
    if (entry.type !== "message" || entry.message.role !== "assistant") continue;
    const { input, cacheRead, cacheWrite } = entry.message.usage ?? {};
    const total = (input ?? 0) + (cacheRead ?? 0) + (cacheWrite ?? 0);
    if (total > 0) return { ...measured, firstRequest: total };
  }
  return measured;
}

export function buildReport(pi: ExtensionAPI, ctx: ExtensionCommandContext): Report {
  const options = ctx.getSystemPromptOptions();
  const agentDir = resolve(getAgentDir()) + sep;
  const fileScope = (path: string): Scope => (resolve(path).startsWith(agentDir) ? "setup" : "project");
  const sourceScope = (scope: string): Scope => (scope === "project" ? "project" : "setup");

  const hidden = new Set(options.hiddenTools);
  const declared = new Set(pi.getActiveTools().filter((name) => !hidden.has(name)));
  const tools = pi
    .getAllTools()
    .filter((tool) => declared.has(tool.name))
    .map((tool) => ({
      name: tool.name,
      description: tool.description,
      parameters: tool.parameters,
      source: tool.namespace?.name ?? (tool.sourceInfo.source === "builtin" ? "builtin" : extensionName(tool.sourceInfo.path)),
      scope: sourceScope(tool.sourceInfo.scope),
    }));

  return analyzeContext(
    {
      systemPrompt: ctx.getSystemPrompt(),
      contextFiles: options.contextFiles.map((file) => ({ ...file, scope: fileScope(file.path) })),
      skills: options.skills.map((skill) => ({
        name: skill.name,
        description: skill.description,
        filePath: skill.filePath,
        scope: skill.sourceInfo.source === "extension:claude-project-skills" ? "project" : sourceScope(skill.sourceInfo.scope),
        hidden: skill.disableModelInvocation,
      })),
      sections: options.sections,
      appendSystemPrompt: options.appendSystemPrompt,
      tools,
    },
    measure(ctx),
  );
}

/** `.../extensions/status-bar/index.ts` → `status-bar`. */
function extensionName(path: string): string {
  const file = basename(path);
  return /^index\.[cm]?[jt]s$/.test(file) ? basename(resolve(path, "..")) : file.replace(/\.[cm]?[jt]s$/, "");
}

export default function (pi: ExtensionAPI) {
  pi.registerEntryRenderer<Report>(ENTRY, (entry, { expanded }, theme) =>
    entry.data ? new Text(theme.fg("dim", formatReport(entry.data, expanded).join("\n")), 0, 0) : undefined,
  );

  pi.registerCommand("context", {
    description: "Show the token cost of the Pi setup and of this project",
    handler: async (_args, ctx) => {
      const report = buildReport(pi, ctx);
      if (ctx.hasUI) pi.appendEntry(ENTRY, report);
      else console.log(formatReport(report, true).join("\n"));
    },
  });
}
