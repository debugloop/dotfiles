import { basename } from "node:path";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";

const SEPARATOR = " · ";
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

/** The hcom name this extension stored in the session, if any. */
export function storedAgentName(entries: readonly unknown[]): string | undefined {
  for (let i = entries.length - 1; i >= 0; i--) {
    const entry = entries[i] as Entry;
    const hcom = (entry.data as { hcom?: unknown } | undefined)?.hcom;
    if (entry.type === "custom" && entry.customType === ENTRY && typeof hcom === "string") return hcom;
  }
  return undefined;
}

/** `<hcom name> · <rest>`. The rest is the current name without a previous prefix, else the task. */
export function composeName(
  hcom: string,
  previousHcom: string | undefined,
  current: string | undefined,
  task: string | undefined,
): string {
  let rest = current?.trim() ?? "";
  for (const prefix of [previousHcom, hcom]) {
    if (!prefix) continue;
    if (rest.startsWith(prefix + SEPARATOR)) rest = rest.slice(prefix.length + SEPARATOR.length);
    else if (rest === prefix) rest = "";
  }
  rest ||= task ?? "";
  return rest ? hcom + SEPARATOR + rest : hcom;
}

export default function (pi: ExtensionAPI) {
  let hcom: string | undefined;
  let typedTask: string | undefined;
  let active = true;

  async function lookup(ctx: ExtensionContext): Promise<string | undefined> {
    if (hcom) return hcom;
    // Subagents inherit HCOM_LAUNCHED but have no UI and no hcom entry. Forks have a parent and an hcom entry of their own.
    if (process.env.HCOM_LAUNCHED !== "1" || !ctx.hasUI) return undefined;
    const sessionId = ctx.sessionManager.getSessionId();
    try {
      const result = await pi.exec("hcom", ["list", "--json"], { timeout: 5000 });
      if (!active || result.code !== 0) return undefined;
      const instances = JSON.parse(result.stdout) as Array<{ name?: string; session_id?: string }>;
      hcom = instances.find((instance) => instance.session_id === sessionId)?.name || undefined;
    } catch {
      return undefined;
    }
    return hcom;
  }

  function stored(ctx: ExtensionContext): { previousHcom?: string; task?: string } {
    const entries = ctx.sessionManager.getEntries() as Entry[];
    const previousHcom = storedAgentName(entries);
    const first = entries.find((entry) => entry.type === "message" && entry.message?.role === "user");
    const task = first ? taskLabel(messageText(first.message!.content)) : undefined;
    return { ...(previousHcom ? { previousHcom } : {}), ...(task ? { task } : {}) };
  }

  // hcom already puts the agent name in front of Pi's title, so the title drops the name prefix.
  // Deferred because Pi rewrites the title from the session name after the same events.
  function retitle(ctx: ExtensionContext): void {
    if (!hcom || !ctx.hasUI) return;
    const name = ctx.sessionManager.getSessionName() ?? "";
    const rest = name.startsWith(hcom + SEPARATOR) ? name.slice(hcom.length + SEPARATOR.length) : name;
    const cwd = basename(ctx.sessionManager.getCwd());
    setTimeout(() => {
      if (active) ctx.ui.setTitle(rest ? `π - ${rest} - ${cwd}` : `π - ${cwd}`);
    }, 0);
  }

  async function sync(ctx: ExtensionContext): Promise<void> {
    const name = await lookup(ctx);
    if (!active || !name) return;
    const { previousHcom, task } = stored(ctx);
    const current = ctx.sessionManager.getSessionName();
    const wanted = composeName(name, previousHcom, current, task ?? typedTask);
    if (previousHcom !== name) pi.appendEntry(ENTRY, { hcom: name });
    if (wanted !== current) pi.setSessionName(wanted);
    retitle(ctx);
  }

  pi.on("session_start", (_event, ctx) => {
    active = true;
    hcom = undefined;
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
  pi.on("before_agent_start", async (event, ctx) => {
    const options = event.systemPromptOptions;
    if (!options?.selectedTools?.includes("rename_session")) return;
    const name = await lookup(ctx);
    if (!active || !name) return;
    const current = ctx.sessionManager.getSessionName();
    const rest = current?.startsWith(name + SEPARATOR) ? current.slice(name.length + SEPARATOR.length) : current;
    const task = stored(ctx).task ?? typedTask ?? (event.prompt ? taskLabel(event.prompt) : undefined);
    if (rest && rest !== task) return;
    options.promptGuidelines.push(
      "The session name is still the first prompt. When the task is clear, call rename_session once with a short description of the task, 3 to 6 words, without the hcom name.",
    );
  });
  pi.on("agent_end", (_event, ctx) => void sync(ctx));
  pi.on("session_info_changed", (event, ctx) => {
    if (hcom && event.name && !event.name.startsWith(hcom + SEPARATOR)) void sync(ctx);
    else retitle(ctx);
  });
}
