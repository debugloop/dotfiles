import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

// Read shell words without expanding their contents. Quoted bodies and titles
// can contain command separators and must stay untouched.
const shellToken = /#[^\n]*|(?:'[^']*'|"(?:\\[\s\S]|[^"\\])*"|\\[\s\S]|[^\s;&|(){}<>'"\\])+|[;&|(){}<>\n]/g;
const separator = /^[;&|(){}\n]$/;
const valueFlags = new Set([
  "--assignee", "-a", "--base", "-B", "--body", "-b", "--body-file", "-F",
  "--head", "-H", "--label", "-l", "--milestone", "-m", "--project", "-p",
  "--repo", "-R", "--reviewer", "-r", "--template", "-T", "--title", "-t",
]);

export function draftPullRequests(command: string): string {
  const tokens = [...command.matchAll(shellToken)];
  const edits: { start: number; end: number; text: string }[] = [];
  for (let i = 0; i + 2 < tokens.length; i++) {
    if (i > 0 && !separator.test(tokens[i - 1][0])) continue;
    if (tokens[i][0] !== "gh" || tokens[i + 1][0] !== "pr" || tokens[i + 2][0] !== "create") continue;

    const create = tokens[i + 2];
    const flags = [];
    for (let j = i + 3; j < tokens.length; j++) {
      const token = tokens[j];
      if (separator.test(token[0]) || token[0] === "--" || token[0].startsWith("#")) break;
      flags.push(token);
      if (valueFlags.has(token[0])) j++;
    }
    if (flags.some(([flag]) => ["--web", "-w", "--web=true", "-w=true"].includes(flag))) continue;

    const disabledDrafts = flags.filter(([flag]) => /^(-d|--draft)=false$/.test(flag));
    for (const token of disabledDrafts) {
      edits.push({ start: token.index, end: token.index + token[0].length, text: "--draft" });
    }
    if (!disabledDrafts.length && !flags.some(([flag]) => /^(-d|--draft)(=true)?$/.test(flag))) {
      const end = create.index + create[0].length;
      edits.push({ start: end, end, text: " --draft" });
    }
  }

  for (const { start, end, text } of edits.reverse()) {
    command = command.slice(0, start) + text + command.slice(end);
  }
  return command;
}

export default function (pi: ExtensionAPI) {
  pi.on("tool_call", (event) => {
    if (event.toolName === "bash" && typeof event.input.command === "string") {
      event.input.command = draftPullRequests(event.input.command);
    }
  });
}
