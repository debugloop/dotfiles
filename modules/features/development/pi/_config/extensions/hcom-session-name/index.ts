import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";

const ENTRY = "hcom-session-name";
const TASK_LIMIT = 80;

type Entry = { type: string; customType?: string; data?: unknown; message?: { role?: string; content?: unknown } };

function messageText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content.map((part) => (part && typeof part.text === "string" ? part.text : "")).join(" ");
}

/** The task of a session as the user typed it: a skill start becomes `/skill:<name> <arguments>` again. */
export function taskLabel(text: string): string | undefined {
  const skill = /^\s*<skill name="([^"]+)"[^>]*>[\s\S]*?<\/skill>\s*([\s\S]*)$/.exec(text);
  const raw = skill ? `/skill:${skill[1]} ${skill[2]}` : text;
  const line = raw.replace(/\s+/g, " ").trim();
  if (!line) return undefined;
  return line.length > TASK_LIMIT ? `${line.slice(0, TASK_LIMIT - 1)}…` : line;
}

/** The hcom name this extension stored in the session, if any. The status bar shows it as a badge. */
export function storedAgentName(entries: readonly unknown[]): string | undefined {
  for (let i = entries.length - 1; i >= 0; i--) {
    const entry = entries[i] as Entry;
    const hcom = (entry.data as { hcom?: unknown } | undefined)?.hcom;
    if (entry.type === "custom" && entry.customType === ENTRY && typeof hcom === "string") return hcom;
  }
  return undefined;
}

/**
 * Keeps the hcom name of an hcom-launched session in a session entry, for the status bar, and names
 * the session after its first prompt until the agent renames it. The session name holds the task only:
 * hcom already shows the agent name in the window title.
 */
export default function (pi: ExtensionAPI) {
  let typedTask: string | undefined;
  let active = true;

  // Asks hcom on every call: a retag (`hcom config -i <name> tag <tag>`) renames a running agent, and
  // the new name shows from the agent's next turn.
  async function lookup(ctx: ExtensionContext): Promise<string | undefined> {
    // Subagents inherit HCOM_LAUNCHED but have no UI and no hcom entry. Forks have a parent and an hcom entry of their own.
    if (process.env.HCOM_LAUNCHED !== "1" || !ctx.hasUI) return undefined;
    const sessionId = ctx.sessionManager.getSessionId();
    try {
      const result = await pi.exec("hcom", ["list", "--json"], { timeout: 5000 });
      if (result.code !== 0) return undefined;
      const instances = JSON.parse(result.stdout) as Array<{ name?: string; session_id?: string }>;
      return instances.find((instance) => instance.session_id === sessionId)?.name || undefined;
    } catch {
      return undefined;
    }
  }

  function firstTask(ctx: ExtensionContext): string | undefined {
    const entries = ctx.sessionManager.getEntries() as Entry[];
    const first = entries.find((entry) => entry.type === "message" && entry.message?.role === "user");
    return (first ? taskLabel(messageText(first.message!.content)) : undefined) ?? typedTask;
  }

  async function sync(ctx: ExtensionContext): Promise<void> {
    const name = await lookup(ctx);
    if (!active || !name) return;
    if (storedAgentName(ctx.sessionManager.getEntries()) !== name) pi.appendEntry(ENTRY, { hcom: name });
    const task = firstTask(ctx);
    if (!ctx.sessionManager.getSessionName() && task) pi.setSessionName(task);
  }

  pi.on("session_start", (_event, ctx) => {
    active = true;
    typedTask = undefined;
    void sync(ctx);
  });
  pi.on("session_shutdown", () => {
    active = false;
  });
  pi.on("input", (event, ctx) => {
    if (event.source !== "extension") typedTask ??= taskLabel(event.text);
    void sync(ctx);
    return { action: "continue" };
  });
  // While the name is still the first prompt, ask the agent for a description. The hint goes away after a rename.
  pi.on("before_agent_start", (event, ctx) => {
    const options = event.systemPromptOptions;
    if (!options?.selectedTools?.includes("rename_session")) return;
    if (process.env.HCOM_LAUNCHED !== "1" || !ctx.hasUI) return;
    const current = ctx.sessionManager.getSessionName();
    const task = firstTask(ctx) ?? (event.prompt ? taskLabel(event.prompt) : undefined);
    if (current && current !== task) return;
    options.promptGuidelines.push(
      "The session name is still the first prompt. When the task is clear, call rename_session once with a short description of the task, 3 to 6 words, without the hcom name.",
    );
  });
  pi.on("agent_end", (_event, ctx) => void sync(ctx));
}
