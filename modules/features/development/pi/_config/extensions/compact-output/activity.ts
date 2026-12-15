import { homedir } from "node:os";

export interface ToolDescription {
  label: string;
  command?: string;
  commandPrefix?: string;
}

export function record(value: unknown): Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null
    ? (value as Record<string, unknown>)
    : {};
}

function string(value: unknown): string {
  return typeof value === "string" ? value : "";
}

export function oneLine(value: string): string {
  return value
    .replace(/[\r\n\t]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function shortToolName(name: string): string {
  return name.startsWith("mcp__") ? name.slice(5).replace(/__/g, ":") : name;
}

export function relativePath(path: unknown, cwd?: string): string {
  const value = string(path);
  if (cwd && value.startsWith(`${cwd}/`)) return value.slice(cwd.length + 1);
  const home = homedir();
  return value.startsWith(`${home}/`) ? `~${value.slice(home.length)}` : value;
}

export function argumentSummary(value: unknown): string {
  const args = record(value);
  for (const key of [
    "path",
    "description",
    "query",
    "prompt",
    "command",
    "name",
  ]) {
    if (typeof args[key] === "string") return oneLine(args[key]);
  }
  return Object.keys(args).join(", ");
}

function quoted(pattern: unknown, path: unknown, cwd?: string): string {
  const value = typeof pattern === "string" ? `"${oneLine(pattern)}"` : "";
  const location = relativePath(path, cwd);
  return value + (location ? ` in ${location}` : "");
}

function programOf(command: string): string {
  const tokens = command.split(" ");
  for (let index = 0; index < tokens.length; index++) {
    const token = tokens[index];
    if (!token) continue;
    const assignment = /^[A-Za-z_][A-Za-z0-9_]*=/.exec(token);
    if (assignment) {
      const value = token.slice(assignment[0].length);
      const quote = value[0];
      if ((quote === '"' || quote === "'") && !value.slice(1).includes(quote)) {
        while (++index < tokens.length) {
          if (tokens[index]?.includes(quote)) break;
        }
      }
      continue;
    }
    if (["sudo", "env", "command", "&&", "||", ";", "|"].includes(token))
      continue;
    if (token === "cd") {
      if (
        tokens[index + 1] &&
        !["&&", "||", ";", "|"].includes(tokens[index + 1] ?? "")
      )
        index++;
      continue;
    }
    return token;
  }
  return "";
}

function scriptPreview(code: unknown): string {
  return (
    string(code)
      .split("\n")
      .map((line) => line.trim())
      .find((line) => line && !line.startsWith("//")) ?? ""
  );
}

export function describeTool(
  name: string,
  input: unknown,
  cwd?: string,
): ToolDescription {
  const args = record(input);
  const path = relativePath(args.path, cwd);
  const label = (verb: string, detail: string): ToolDescription => ({
    label: detail ? `${verb} ${detail}` : `${verb}…`,
  });
  switch (name) {
    case "bash": {
      const command = oneLine(string(args.command));
      return {
        ...label("Running", programOf(command)),
        command,
        commandPrefix: "$ ",
      };
    }
    case "codemode":
      return {
        label: "codemode",
        command: scriptPreview(args.code),
        commandPrefix: "",
      };
    case "read":
      return label("Reading", path);
    case "edit":
      return label("Editing", path);
    case "write":
      return label("Writing", path);
    case "apply_patch":
      return label("Patching", path);
    case "grep":
      return label("Searching", quoted(args.pattern, args.path));
    case "find":
    case "glob":
      return label("Finding", quoted(args.pattern ?? args.glob, args.path));
    case "ls":
      return label("Listing", path || ".");
    case "todo":
      return { label: "Updating the todo list" };
    default:
      return label(name, argumentSummary(args));
  }
}

export function nestedDetail(
  name: string,
  input: unknown,
  cwd?: string,
): string {
  const args = record(input);
  switch (name) {
    case "grep":
      return quoted(args.pattern, args.path, cwd);
    case "find":
    case "glob":
      return quoted(args.pattern ?? args.glob, args.path, cwd);
    case "bash":
    case "shell":
      return oneLine(string(args.command));
    default:
      return relativePath(args.path ?? args.file, cwd) || argumentSummary(args);
  }
}
