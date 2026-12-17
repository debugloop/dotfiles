import { randomUUID } from "node:crypto";
import { realpathSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  createAgentSession, createCodemodeExtension, createMcpExtension, createToolSearchExtension,
  DefaultResourceLoader, getAgentDir, SessionManager, SettingsManager,
  truncateHead, type AgentSession, type ExtensionAPI, type ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import { isKeyRelease, matchesKey, truncateToWidth, type TUI } from "@earendil-works/pi-tui";
import { openTranscript } from "./transcript.ts";
import { Type } from "typebox";

type Status = "running" | "completed" | "error" | "cancelled";
type Record = {
  id: string; description: string; status: Status; model: string; text: string;
  startedAt: number; completedAt?: number; sessionFile?: string; tokens: number; cost: number;
  subagentType?: "Explore" | "general-purpose"; sessionLeafId?: string;
};
type RunInput = { prompt: string; run_in_background?: boolean; max_turns?: number };
type SelectedModel = NonNullable<ExtensionContext["model"]>;
type Job = Record & {
  session?: AgentSession; done?: Promise<void>; cancel?: boolean; notify?: boolean; delivered?: boolean;
  activity?: string; turns?: number; failure?: string; prompting?: boolean; steering?: string[]; hidden?: boolean;
};
const recordType = "local-subagent";
const self = realpathSync(fileURLToPath(import.meta.url));
const statusIcons = { running: ["accent", "▶"], completed: ["success", "✓"], error: ["error", "✗"], cancelled: ["dim", "■"] } as const;

function formatTokens(count: number): string {
  if (count >= 1e6) return `${(count / 1e6).toFixed(1)}M token`;
  if (count >= 1e3) return `${(count / 1e3).toFixed(1)}k token`;
  return `${count} token`;
}

function formatCost(cost: number): string {
  if (!(cost > 0)) return "";
  if (cost < 0.0001) return "<$0.0001";
  return `~$${cost >= 1 ? cost.toFixed(2) : cost.toFixed(4).replace(/0{1,2}$/, "")}`;
}

export default function (pi: ExtensionAPI) {
  const jobs = new Map<string, Job>();
  let context: ExtensionContext;
  let closing = false;
  let timer: ReturnType<typeof setInterval> | undefined;
  let selected: string | undefined, widgetTui: TUI | undefined;
  let unsubscribeInput: (() => void) | undefined, viewer: AbortController | undefined;
  let prompts = 0, generation = 0;
  // A queued follow-up cannot be withdrawn, so completions wait here until the parent is idle and
  // are dropped once get_subagent_result has returned them.
  const pendingNotices = new Set<Job>();

  function flushNotices() {
    const unread = [...pendingNotices].filter(job => job.notify && !job.delivered && job.status !== "running");
    pendingNotices.clear();
    if (!unread.length || closing) return;
    const lines = unread.map(job => `${job.id} [${job.status}]: ${job.description}`);
    const content = unread.length === 1
      ? `Subagent ${lines[0]}. Use get_subagent_result with agent_id "${unread[0].id}" for the result.`
      : `Subagents finished:\n${lines.map(line => `- ${line}`).join("\n")}\nUse get_subagent_result with each agent_id for its result.`;
    pi.sendMessage({
      customType: recordType, display: true, content,
      details: { jobs: unread.map(job => ({ id: job.id, status: job.status })) },
    }, { triggerTurn: true, deliverAs: "followUp" });
  }

  function visibleJobs() {
    return [...jobs.values()].filter(job => job.status === "running").concat(
      [...jobs.values()].filter(job => job.status !== "running" && !job.hidden).slice(-3));
  }

  function snapshot(job: Job): Record {
    const { id, description, status, model, text, startedAt, completedAt, sessionFile, tokens, cost, subagentType, sessionLeafId } = job;
    return { id, description, status, model, text, startedAt, completedAt, sessionFile, tokens, cost, subagentType, sessionLeafId };
  }

  function overview() {
    if (!context?.hasUI) return;
    const active = [...jobs.values()].filter(job => job.status === "running");
    const finished = [...jobs.values()].filter(job => job.status !== "running" && !job.hidden).slice(-3);
    if (!active.length && timer) { clearInterval(timer); timer = undefined; }
    if (!active.length && !finished.length) { context.ui.setWidget("subagents", undefined); return; }
    context.ui.setWidget("subagents", (tui, theme) => {
      widgetTui = tui;
      return {
        render(width: number) {
          const heading = theme.fg(active.length ? "accent" : "dim", `${active.length ? statusIcons.running[1] : "○"} Agents`) + (selected ? theme.fg("dim", " · ↑/↓ select · Enter transcript · Esc back") : "");
          return [heading, ...[...active, ...finished].map(job => {
            const duration = `${(((job.completedAt ?? Date.now()) - job.startedAt) / 1000).toFixed(1)}s`;
            const stats = [job.tokens ? formatTokens(job.tokens) : "", formatCost(job.cost), duration, job.activity].filter(Boolean).join(" · ");
            const [color, icon] = statusIcons[job.status];
            const marker = selected ? (selected === job.id ? "› " : "  ") : "";
            return `${marker}${theme.fg(color, icon)} ${theme.fg(job.status === "running" ? "muted" : "dim", job.description)} ${theme.fg("dim", `· ${stats}`)}`;
          })].map(line => truncateToWidth(line, width));
        },
        invalidate() {},
      };
    });
    if (active.length && !timer) timer = setInterval(overview, 1000);
  }

  function result(job: Job) {
    const output = truncateHead(job.text);
    const tail = output.truncated ? `\n[Truncated. Child session: ${job.sessionFile}]` : "";
    return {
      content: [{ type: "text" as const, text: `${job.id} [${job.status}] ${job.description}\n${output.content}${tail}` }],
      details: snapshot(job),
      isError: job.status === "error",
    };
  }

  function missing(id: string) {
    return { content: [{ type: "text" as const, text: `Unknown subagent: ${id}` }], details: {}, isError: true };
  }

  function rejected(reason: string) {
    return { content: [{ type: "text" as const, text: reason }], details: {}, isError: true };
  }

  async function selectModel(id: string | undefined, ctx: ExtensionContext) {
    if (id === undefined) return ctx.model;
    const separator = id.indexOf("/");
    if (separator < 1) return undefined;
    const model = ctx.modelRegistry.find(id.slice(0, separator), id.slice(separator + 1));
    return model && (await ctx.modelRegistry.getApiKeyAndHeaders(model)).ok ? model : undefined;
  }

  async function launch(job: Job, input: RunInput, ctx: ExtensionContext, model: SelectedModel, resume = false) {
    job.done = run(job, input, ctx, model, resume);
    overview();
    if (input.run_in_background === false) { await job.done; job.delivered = true; return result(job); }
    return { content: [{ type: "text" as const, text: `${resume ? "Resumed" : "Started"} ${job.id}: ${job.description}. Completion will notify you. Use get_subagent_result(wait: true) only if this result blocks your next action.` }], details: snapshot(job) };
  }

  async function run(job: Job, input: RunInput, ctx: ExtensionContext, model: SelectedModel, resume: boolean) {
    try {
      const agentDir = getAgentDir();
      const { cwd } = ctx;
      const thinkingLevel = pi.getThinkingLevel();
      const parentSession = ctx.sessionManager.getSessionFile();
      const parentId = ctx.sessionManager.getSessionId();
      const settingsManager = SettingsManager.inMemory(pi.getSettings(), { projectTrusted: ctx.isProjectTrusted() });
      const resourceLoader = new DefaultResourceLoader({
        cwd, agentDir, settingsManager,
        extensionFactories: [createCodemodeExtension({ mode: "on" }), createToolSearchExtension(), createMcpExtension()],
        extensionsOverride: base => ({ ...base, extensions: base.extensions.filter(extension => {
          try { return realpathSync(extension.resolvedPath) !== self; }
          catch { return true; }
        }) }),
        appendSystemPrompt: [
          "You are a child worker. Complete only the assigned task. Do not delegate further or open windows. Return a concise result with relevant file paths and evidence.",
          ...(job.subagentType === "Explore" ? ["This task is read-only. Do not change files or run commands that change state."] : []),
        ],
      });
      await resourceLoader.reload();
      if (job.cancel) { job.status = "cancelled"; return; }
      const sessionManager = resume ? SessionManager.open(job.sessionFile!, undefined, cwd)
        : SessionManager.create(cwd, path.join(agentDir, "subagents", parentId), { parentSession });
      if (resume) {
        sessionManager.branch(job.sessionLeafId!);
        sessionManager.appendModelChange(model.provider, model.id);
        sessionManager.appendThinkingLevelChange(thinkingLevel);
      }
      const { session, extensionsResult } = await createAgentSession({
        cwd, agentDir, settingsManager, resourceLoader, sessionManager,
        model, thinkingLevel,
        ...(job.subagentType === "Explore" ? { tools: ["read", "bash", "grep", "find", "ls", "web_search", "web_fetch", "mcp__*"] } : {}),
      });
      job.session = session;
      job.sessionFile = sessionManager.getSessionFile();
      if (extensionsResult.errors.length) throw new Error(extensionsResult.errors.map(error => `${error.path}: ${error.error}`).join("\n"));
      session.subscribe(event => {
        if (event.type === "message_end" && event.message.role === "assistant") {
          const usage = event.message.usage;
          job.tokens += usage.input + usage.output + usage.cacheRead + usage.cacheWrite;
          job.cost += usage.cost.total;
        }
        if (event.type === "tool_execution_start") job.activity = event.toolName;
        if (event.type === "tool_execution_end") job.activity = undefined;
        if (event.type === "turn_end" && event.message.role === "assistant" && event.message.stopReason === "toolUse" && (job.turns = (job.turns ?? 0) + 1) >= (input.max_turns ?? 20)) {
          job.failure = "Child turn limit reached.";
          void session.abort();
        }
        overview();
      });
      await session.bindExtensions({ mode: "print" });
      if (!job.cancel) {
        const prompting = session.prompt(input.prompt);
        job.prompting = true;
        for (const message of job.steering ?? []) await session.steer(message);
        job.steering = undefined;
        await prompting;
      }
      const last = session.messages.findLast(message => message.role === "assistant");
      job.text = session.getLastAssistantText() ?? "";
      if (job.failure || last?.stopReason === "error") throw new Error(job.failure ?? last?.errorMessage ?? "Child failed.");
      job.status = job.cancel || last?.stopReason === "aborted" ? "cancelled" : "completed";
    } catch (error) {
      job.status = job.cancel ? "cancelled" : "error";
      job.text = [job.text, error instanceof Error ? error.message : String(error)].filter(Boolean).join("\n");
    } finally {
      if (job.session) {
        try {
          await job.session.abort();
          await job.session.extensionRunner.emit({ type: "session_shutdown", reason: "quit" });
        }
        catch (error) { job.text += `\nChild shutdown warning: ${String(error)}`; }
        finally { job.sessionLeafId = job.session.sessionManager.getLeafId() ?? undefined; job.session.dispose(); job.session = undefined; }
      }
      job.completedAt = Date.now();
      job.activity = undefined;
      pi.appendEntry(recordType, snapshot(job));
      overview();
      if (job.notify && !closing) {
        pendingNotices.add(job);
        if (context?.isIdle?.() ?? true) flushNotices();
      }
    }
  }

  async function cancelJob(job: Job) {
    const done = job.done;
    job.notify = false;
    if (job.status === "running") { job.cancel = true; await job.session?.abort(); }
    await done;
  }

  async function stop() {
    generation++;
    closing = true;
    unsubscribeInput?.(); unsubscribeInput = undefined;
    viewer?.abort(); selected = undefined;
    for (const job of jobs.values()) if (job.status === "running") {
      job.cancel = true;
      void job.session?.abort();
    }
    await Promise.allSettled([...jobs.values()].map(job => job.done));
    pendingNotices.clear();
    if (timer) { clearInterval(timer); timer = undefined; }
    context?.ui.setWidget("subagents", undefined);
  }

  function restore(ctx: ExtensionContext) {
    generation++;
    context = ctx;
    closing = false;
    selected = undefined;
    prompts = 0;
    unsubscribeInput?.();
    if (ctx.hasUI) unsubscribeInput = ctx.ui.onTerminalInput(data => {
      if (isKeyRelease(data) || viewer || prompts || widgetTui?.hasOverlay() || ctx.ui.getEditorText().length) return;
      // Pi has no public focus getter. Match the incumbent's editor-only focus check.
      const focused = (widgetTui as unknown as { focusedComponent?: { getText?: unknown; setText?: unknown } })?.focusedComponent;
      if (focused && (typeof focused.getText !== "function" || typeof focused.setText !== "function")) return;
      const rows = visibleJobs();
      if (!rows.length) return;
      const index = rows.findIndex(job => job.id === selected);
      if (matchesKey(data, "down")) selected = rows[Math.min(index + 1, rows.length - 1)].id;
      else if (selected && matchesKey(data, "up")) selected = rows[index - 1]?.id;
      else if (selected && matchesKey(data, "escape")) selected = undefined;
      else if (selected && matchesKey(data, "enter")) {
        const job = rows[index];
        if (job) {
          viewer = new AbortController();
          void openTranscript(ctx, job, viewer.signal, () => cancelJob(job)).catch(error => ctx.ui.notify(String(error), "error")).finally(() => { viewer = undefined; selected = undefined; overview(); });
        }
      } else { if (selected) { selected = undefined; overview(); } return; }
      overview();
      return { consume: true };
    });
    jobs.clear();
    for (const entry of ctx.sessionManager.getBranch()) if (entry.type === "custom" && entry.customType === recordType) {
      const saved = entry.data as Record;
      if (saved?.id && saved.status !== "running") jobs.set(saved.id, { ...saved, hidden: true });
    }
    overview();
  }
  pi.on("session_start", (_event, ctx) => restore(ctx));
  pi.on("agent_settled", () => flushNotices());
  pi.on("ui_prompt_start", () => { prompts++; });
  pi.on("ui_prompt_end", () => { prompts = Math.max(0, prompts - 1); });
  pi.on("input", event => {
    if (event.source !== "extension") {
      selected = undefined;
      for (const job of jobs.values()) if (job.status !== "running") job.hidden = true;
      overview();
    }
    return { action: "continue" };
  });
  pi.on("session_before_tree", async () => { await stop(); closing = false; });
  pi.on("session_tree", (_event, ctx) => restore(ctx));
  pi.on("session_shutdown", stop);

  pi.registerTool({
    name: "Agent", label: "Subagent",
    description: "Delegate a focused task to a fresh child context using the current profile and, by default, the parent model. Types: general-purpose or read-only Explore. Background by default; completion notifies you. Keep working instead of polling. No workflows, schedules, custom agents, nested delegation, inherited conversation, or worktree isolation. Children see the live checkout. Foreground uses the same job and waits.",
    parameters: Type.Object({
      prompt: Type.String({ description: "Self-contained task, context, permissions, and completion criteria." }),
      description: Type.String({ description: "Short task label for the overview." }),
      subagent_type: Type.Optional(Type.Union([Type.Literal("general-purpose"), Type.Literal("Explore")])),
      model: Type.Optional(Type.String({ description: "Exact available provider/modelId. Defaults to the parent's current model." })),
      run_in_background: Type.Optional(Type.Boolean({ default: true })),
      max_turns: Type.Optional(Type.Integer({ minimum: 1, maximum: 100, default: 20 })),
    }),
    async execute(_id, input, _signal, _update, ctx) {
      const expectedGeneration = generation;
      const model = await selectModel(input.model, ctx);
      if (closing || generation !== expectedGeneration) return rejected("The parent session changed before this child could start.");
      if (!model) return rejected(`No available child model: ${input.model ?? "parent model"}. Use an exact provider/modelId.`);
      if ([...jobs.values()].filter(job => job.status === "running").length >= 8) return rejected("Eight children are already running. Wait for one to finish.");
      const job: Job = { id: randomUUID().slice(0, 8), description: input.description, subagentType: input.subagent_type ?? "general-purpose", status: "running", model: `${model.provider}/${model.id}`, text: "", tokens: 0, cost: 0, startedAt: Date.now(), notify: input.run_in_background !== false };
      jobs.set(job.id, job);
      return launch(job, input, ctx, model);
    },
  });

  pi.registerTool({
    name: "resume_subagent", label: "Resume subagent",
    description: "Continue a finished child by ID with a new message. Retains its conversation and tool scope. Defaults to the parent's current model. Background by default; foreground waits on the same run. Usage counters describe only the new run. Older records without saved tool scope cannot be resumed.",
    parameters: Type.Object({
      agent_id: Type.String(), message: Type.String(),
      model: Type.Optional(Type.String({ description: "Exact available provider/modelId. Defaults to the parent's current model." })),
      run_in_background: Type.Optional(Type.Boolean({ default: true })),
      max_turns: Type.Optional(Type.Integer({ minimum: 1, maximum: 100, default: 20 })),
    }),
    async execute(_id, input, _signal, _update, ctx) {
      const expectedGeneration = generation;
      const job = jobs.get(input.agent_id);
      if (!job) return missing(input.agent_id);
      if (job.status === "running") return rejected("This child is still running. Use steer_subagent instead.");
      await job.done;
      if (!job.sessionLeafId || (job.subagentType !== "Explore" && job.subagentType !== "general-purpose")) return rejected("This older child lacks saved tool scope or branch information. Start a fresh child instead.");
      const model = await selectModel(input.model, ctx);
      if (closing || generation !== expectedGeneration || jobs.get(job.id) !== job) return rejected("The parent session changed before this child could resume.");
      if (jobs.get(job.id)?.status === "running") return rejected("This child has already resumed. Use steer_subagent instead.");
      if (!model) return rejected(`No available child model: ${input.model ?? "parent model"}. Use an exact provider/modelId.`);
      if ([...jobs.values()].filter(job => job.status === "running").length >= 8) return rejected("Eight children are already running. Wait for one to finish.");
      try {
        const root = realpathSync(path.join(getAgentDir(), "subagents"));
        if (!job.sessionFile || !realpathSync(job.sessionFile).startsWith(root + path.sep)) return rejected("This child session is outside the current profile.");
      } catch { return rejected("This child's saved session file is unavailable."); }
      Object.assign(job, {
        status: "running", model: `${model.provider}/${model.id}`, text: "", tokens: 0, cost: 0,
        startedAt: Date.now(), completedAt: undefined, cancel: false, notify: input.run_in_background !== false, delivered: false,
        hidden: false, failure: undefined, turns: 0, prompting: false, steering: undefined,
      });
      return launch(job, { ...input, prompt: input.message }, ctx, model, true);
    },
  });

  pi.registerTool({
    name: "get_subagent_result", label: "Subagent result",
    description: "Read a child status or final result by ID. With wait=true, wait for completion only when no other useful work can proceed. Results remain available after reload.",
    parameters: Type.Object({ agent_id: Type.String(), wait: Type.Optional(Type.Boolean()) }),
    async execute(_id, input, signal) {
      const job = jobs.get(input.agent_id);
      if (!job) return missing(input.agent_id);
      if (input.wait && job.done) {
        job.notify = false;
        if (!signal) await job.done;
        else await new Promise<void>((resolve, reject) => {
          const abort = () => { job.notify = true; reject(new Error("Stopped waiting; the child is still running.")); };
          signal.addEventListener("abort", abort, { once: true });
          void job.done!.then(() => { signal.removeEventListener("abort", abort); resolve(); });
          if (signal.aborted) abort();
        });
      }
      if (job.status !== "running") job.delivered = true;
      return result(job);
    },
  });

  pi.registerTool({
    name: "steer_subagent", label: "Steer subagent",
    description: "Send new instructions to a running child. Use its ID from Agent. This does not start another child.",
    parameters: Type.Object({ agent_id: Type.String(), message: Type.String() }),
    async execute(_id, input) {
      const job = jobs.get(input.agent_id);
      if (!job) return missing(input.agent_id);
      if (job.status !== "running") return { content: [{ type: "text", text: `${job.id} is ${job.status}; it cannot be steered.` }], details: {}, isError: true };
      if (job.prompting) await job.session!.steer(input.message);
      else (job.steering ??= []).push(input.message);
      return { content: [{ type: "text", text: `Instructions sent to ${job.id}.` }], details: { id: job.id } };
    },
  });

  pi.registerTool({
    name: "cancel_subagent", label: "Cancel subagent",
    description: "Cancel a child by ID and wait for it to settle. Its partial result remains available.",
    parameters: Type.Object({ agent_id: Type.String() }),
    async execute(_id, input) {
      const job = jobs.get(input.agent_id);
      if (!job) return missing(input.agent_id);
      await cancelJob(job);
      return result(job);
    },
  });
}
