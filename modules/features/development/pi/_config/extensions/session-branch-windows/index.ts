import { execFile } from "node:child_process";
import { existsSync, writeFileSync } from "node:fs";
import { SessionManager, type ExtensionAPI, type ExtensionContext } from "@earendil-works/pi-coding-agent";

const WINDOW_BRANCH = "window-branch";
const BRANCH_NOTE = "This session branches from another session in a separate window. Later messages do not sync. Both windows share the working directory unless you use a separate worktree.";

type BranchSpec = { kind: "clone"; leafId: string; firstMessage?: string } | { kind: "fork"; entryId: string };

function createBranch(ctx: ExtensionContext, spec: BranchSpec): { file: string; id: string } {
  const source = ctx.sessionManager.getSessionFile();
  if (!source || !existsSync(source)) throw new Error("Send a message to save the session first.");

  const selected = spec.kind === "fork" ? ctx.sessionManager.getEntry(spec.entryId) : undefined;
  if (spec.kind === "fork" && (selected?.type !== "message" || selected.message.role !== "user")) {
    throw new Error("Select a user message to fork from.");
  }
  const leaf = spec.kind === "clone" ? spec.leafId : selected?.parentId;
  const dir = ctx.sessionManager.getSessionDir();
  const branch = leaf
    ? SessionManager.open(source, dir, ctx.cwd)
    : SessionManager.create(ctx.cwd, dir, { parentSession: source });
  const file = leaf ? branch.createBranchedSession(leaf) : branch.getSessionFile();
  const header = branch.getHeader();
  if (!file || !header) throw new Error("Pi did not create the branch.");

  // Pi defers saving branches with no conversation. The new process needs a file now.
  if (!existsSync(file)) {
    const entries = [header, ...branch.getEntries()];
    writeFileSync(file, entries.map((entry) => JSON.stringify(entry)).join("\n") + "\n", { flag: "wx", mode: 0o600 });
  }
  return { file, id: header.id };
}

function launchWindow(args: string[], cwd: string): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile("open-window", args, { cwd, timeout: 30_000 }, (error, stdout, stderr) => {
      if (error) reject(new Error(stderr.trim() || error.message));
      else resolve(stdout.trim());
    });
  });
}

async function openBranch(ctx: ExtensionContext, spec: BranchSpec): Promise<void> {
  try {
    const { file, id } = createBranch(ctx, spec);
    const name = `${spec.kind}-${id.slice(-8)}`;
    const firstMessage = spec.kind === "clone" ? spec.firstMessage : undefined;
    const task = firstMessage?.replace(/\s+/g, " ").slice(0, 50) || spec.kind;
    const handoff = spec.kind === "fork" ? `${id}:${spec.entryId}` : id;
    const command = [
      process.env.PI_PROFILE_LAUNCHER ?? "pi", "--session", file, "--name", name,
      `--${WINDOW_BRANCH}`, handoff,
    ];
    if (firstMessage) command.push("--", firstMessage);
    const result = await launchWindow(["--name", name, "--task", task, "--dir", ctx.cwd, "--", ...command], ctx.cwd);
    ctx.ui.notify(`Opened the ${spec.kind}: ${result}`, "info");
  } catch (error) {
    ctx.ui.notify(`Could not open the ${spec.kind}: ${error instanceof Error ? error.message : String(error)}`, "error");
  }
}

export default function sessionBranchWindows(pi: ExtensionAPI): void {
  pi.registerFlag(WINDOW_BRANCH, { type: "string", description: "Restore a session branch opened in a new window" });

  function windowBranch(ctx: ExtensionContext): string[] | undefined {
    const handoff = pi.getFlag(WINDOW_BRANCH);
    if (typeof handoff !== "string") return undefined;
    const branch = handoff.split(":");
    return branch[0] === ctx.sessionManager.getSessionId() ? branch : undefined;
  }

  pi.registerCommand("clone-window", {
    description: "Clone the current conversation into a new window. `/clone-window [first message]`.",
    handler: async (args, ctx) => {
      if (!ctx.hasUI) return;
      await ctx.waitForIdle();
      const leafId = ctx.sessionManager.getLeafId();
      if (!leafId) {
        ctx.ui.notify("No saved conversation to clone. Complete one response first.", "warning");
        return;
      }
      await openBranch(ctx, { kind: "clone", leafId, firstMessage: args.trim() });
    },
  });

  pi.on("session_before_fork", async (event, ctx) => {
    if (!ctx.hasUI || process.env.HCOM_LAUNCHED !== "1") return;
    await openBranch(ctx, event.position === "at"
      ? { kind: "clone", leafId: event.entryId }
      : { kind: "fork", entryId: event.entryId });
    return { cancel: true };
  });

  pi.on("session_start", (event, ctx) => {
    if (event.reason !== "startup" || !ctx.hasUI) return;
    const entryId = windowBranch(ctx)?.[1];
    const parent = ctx.sessionManager.getHeader()?.parentSession;
    if (!entryId || !parent) return;
    try {
      const entry = SessionManager.open(parent).getEntry(entryId);
      if (entry?.type !== "message" || entry.message.role !== "user") {
        throw new Error("The selected user message is missing.");
      }
      const content = entry.message.content;
      const text = typeof content === "string" ? content
        : content.flatMap((part) => part.type === "text" ? [part.text] : []).join("");
      ctx.ui.setEditorText(text);
    } catch (error) {
      ctx.ui.notify(`Could not restore the fork draft: ${error instanceof Error ? error.message : String(error)}`, "warning");
    }
  });

  pi.on("before_agent_start", (event, ctx) => {
    if (windowBranch(ctx) && event.systemPromptOptions) {
      event.systemPromptOptions.sections.window_branch = BRANCH_NOTE;
    }
  });
}
