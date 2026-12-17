/**
 * Splits the fixed context of a Pi session into parts and estimates their token cost.
 *
 * Token counts use Pi's own heuristic of 4 characters per token. They are estimates;
 * the report shows measured provider usage next to them where the session has it.
 */

/** "setup" comes from the user's Pi configuration; "project" comes from the working directory. */
export type Scope = "setup" | "project";

export interface Part {
  group: string;
  label: string;
  scope: Scope;
  tokens: number;
}

export interface ContextInputs {
  /** Rendered system prompt, as Pi sends it. */
  systemPrompt: string;
  contextFiles: Array<{ path: string; content: string; scope: Scope }>;
  skills: Array<{ name: string; description: string; filePath: string; scope: Scope; hidden: boolean }>;
  /** Extension sections, keyed by tag name. */
  sections: Record<string, string>;
  appendSystemPrompt: string;
  /** Tools whose declarations the provider receives. */
  tools: Array<{ name: string; description: string; parameters: unknown; source: string; scope: Scope }>;
}

export interface Measured {
  /** Input tokens of the first request in the session branch: the fixed context plus the first prompt. */
  firstRequest?: number;
  /** Context tokens of the latest request. */
  current?: number;
  contextWindow?: number;
}

export interface Report {
  parts: Part[];
  setup: number;
  project: number;
  measured: Measured;
}

export const estimateTokens = (chars: number): number => Math.ceil(chars / 4);

const escapeXml = (text: string) =>
  text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&apos;");

// These templates repeat Pi's rendering in core/system-prompt.js and core/skills.js.
const contextFileChars = (path: string, content: string) =>
  `\n\n<project_instructions path="${path}">\n${content}\n</project_instructions>`.length;
const skillChars = (skill: ContextInputs["skills"][number]) =>
  `\n  <skill>\n    <name>${escapeXml(skill.name)}</name>\n    <description>${escapeXml(skill.description)}</description>\n    <location>${escapeXml(skill.filePath)}</location>\n  </skill>`.length;
const sectionChars = (name: string, content: string) => `\n\n<${name}>\n${content}\n</${name}>`.length;

export function analyzeContext(inputs: ContextInputs, measured: Measured = {}): Report {
  const parts: Part[] = [];
  let attributed = 0;
  const add = (group: string, label: string, scope: Scope, chars: number, inPrompt = true) => {
    if (inPrompt) attributed += chars;
    parts.push({ group, label, scope, tokens: estimateTokens(chars) });
  };

  for (const file of inputs.contextFiles) add("Context files", file.path, file.scope, contextFileChars(file.path, file.content));
  for (const skill of inputs.skills) if (!skill.hidden) add("Skills", skill.name, skill.scope, skillChars(skill));
  for (const [name, content] of Object.entries(inputs.sections))
    if (content) add("Prompt sections", `<${name}>`, "setup", sectionChars(name, content));
  if (inputs.appendSystemPrompt) add("Prompt sections", "appended prompt", "setup", sectionChars("addendum", inputs.appendSystemPrompt));
  for (const tool of inputs.tools) {
    const declaration = JSON.stringify({ name: tool.name, description: tool.description, parameters: tool.parameters });
    add(`Tools: ${tool.source}`, tool.name, tool.scope, declaration.length, false);
  }
  // The rest is Pi's own text: preamble, tool list, rules, docs, cwd and the skills header.
  add("Pi base prompt", "preamble, rules, docs, cwd", "setup", Math.max(0, inputs.systemPrompt.length - attributed));

  const sum = (scope: Scope) => parts.filter((part) => part.scope === scope).reduce((total, part) => total + part.tokens, 0);
  return { parts, setup: sum("setup"), project: sum("project"), measured };
}

export interface GroupTotal {
  group: string;
  setup: number;
  project: number;
  count: number;
}

/** Totals per group, largest first. */
export function groupTotals(parts: Part[]): GroupTotal[] {
  const groups = new Map<string, GroupTotal>();
  for (const part of parts) {
    const group = groups.get(part.group) ?? { group: part.group, setup: 0, project: 0, count: 0 };
    group[part.scope] += part.tokens;
    group.count += 1;
    groups.set(part.group, group);
  }
  return [...groups.values()].sort((a, b) => b.setup + b.project - (a.setup + a.project));
}

const k = (tokens: number) => (tokens >= 10_000 ? `${(tokens / 1000).toFixed(1)}k` : tokens.toLocaleString("en-US"));

/** Plain-text report lines. `expanded` adds every part, largest first, within each group. */
export function formatReport(report: Report, expanded: boolean): string[] {
  const total = report.setup + report.project;
  const lines = [
    `Context ≈ ${k(total)} tokens before the first prompt: setup ${k(report.setup)}, project ${k(report.project)}`,
  ];
  const { firstRequest, current, contextWindow } = report.measured;
  const measured: string[] = [];
  if (firstRequest !== undefined) measured.push(`first request ${k(firstRequest)}`);
  if (current) measured.push(`now ${k(current)}${contextWindow ? ` of ${k(contextWindow)}` : ""}`);
  if (measured.length > 0) lines.push(`Measured: ${measured.join(", ")}`);
  lines.push("");

  const groups = groupTotals(report.parts);
  const width = Math.max(...groups.map((group) => group.group.length));
  for (const group of groups) {
    const scopes = [group.setup && `setup ${k(group.setup)}`, group.project && `project ${k(group.project)}`].filter(Boolean);
    lines.push(`${group.group.padEnd(width)}  ${k(group.setup + group.project).padStart(7)}  ${group.count} × ${scopes.join(", ")}`);
    if (!expanded && group.group !== "Skills") continue;
    const members = report.parts.filter((part) => part.group === group.group).sort((a, b) => b.tokens - a.tokens);
    if (!expanded) {
      for (const scope of ["setup", "project"]) {
        const skills = members.filter((part) => part.scope === scope);
        if (!skills.length) continue;
        lines.push(`    ${scope === "setup" ? "Setup" : "Project"} skills (${skills.length})`);
        for (const part of skills) lines.push(`    ${k(part.tokens).padStart(7)}  ${part.label}`);
      }
      continue;
    }
    for (const part of members) lines.push(`    ${k(part.tokens).padStart(7)}  ${part.scope === "project" ? "P" : " "} ${part.label}`);
  }
  if (!expanded) lines.push("", "Expand the entry for each part. P marks project parts.");
  return lines;
}
