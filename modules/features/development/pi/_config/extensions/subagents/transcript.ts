import { readFileSync } from "node:fs";
import { AssistantMessageComponent, parseSessionEntries, SessionManager, ToolExecutionComponent, UserMessageComponent, type AgentSession, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import { Container, isKeyRelease, isKeyRepeat, matchesKey, Text, truncateToWidth } from "@earendil-works/pi-tui";

type TranscriptJob = { description: string; status: string; text: string; sessionFile?: string; sessionLeafId?: string; session?: AgentSession; done?: Promise<void> };

export async function openTranscript(ctx: ExtensionContext, job: TranscriptJob, signal: AbortSignal, cancel: () => Promise<void>) {
  await ctx.ui.custom<void>((tui, theme, keys, done) => {
    let offset = 0, maximum = 0, height = 1, following = true;
    let confirmStop = false, stopping = false, stopError = "";
    let toolsExpanded = true, hideThinking = true, toggleStatus = "";
    let previous: AgentSession["messages"] = [], saved: AgentSession["messages"] | undefined;
    const content = new Container();
    const close = () => done();
    signal.addEventListener("abort", close, { once: true });
    let timer: ReturnType<typeof setInterval> | undefined;
    let lastRun = job.done, lastStatus = job.status;
    if (signal.aborted) queueMicrotask(close);
    return {
      render(width: number) {
        height = Math.max(1, tui.terminal.rows - 3);
        if (job.done !== lastRun || job.status !== lastStatus) {
          saved = undefined;
          if (job.done !== lastRun) { confirmStop = false; stopError = ""; }
          lastRun = job.done; lastStatus = job.status;
        }
        let messages: AgentSession["messages"] = [];
        try {
          messages = job.session?.messages ?? (job.sessionFile
            ? (saved ??= SessionManager.inMemory(ctx.cwd, undefined, parseSessionEntries(readFileSync(job.sessionFile, "utf8"))).getBranch(job.sessionLeafId).flatMap(entry => entry.type === "message" ? [entry.message] : [])) : []);
          if (messages.length !== previous.length || messages.at(-1) !== previous.at(-1)) {
            content.clear();
            const tools = new Map<string, ToolExecutionComponent>();
            for (const message of messages) {
              if (message.role === "user") {
                const text = typeof message.content === "string" ? message.content : message.content.filter(block => block.type === "text").map(block => block.text).join("\n");
                content.addChild(new UserMessageComponent(text));
              } else if (message.role === "assistant") {
                content.addChild(new AssistantMessageComponent(message, hideThinking));
                for (const block of message.content) if (block.type === "toolCall") {
                  // An empty renderer set enables Pi's expandable fallback output.
                  const tool = new ToolExecutionComponent(block.name, block.id, block.arguments, { showImages: false }, {}, tui, ctx.cwd);
                  tool.setArgsComplete();
                  tool.setExpanded(toolsExpanded);
                  tools.set(block.id, tool);
                  content.addChild(tool);
                }
              } else if (message.role === "toolResult") {
                const tool = tools.get(message.toolCallId);
                if (tool) tool.updateResult({ content: message.content, details: message.details, isError: message.isError });
                else content.addChild(new Text(message.content.filter(block => block.type === "text").map(block => block.text).join("\n"), 0, 0));
              }
            }
            previous = [...messages];
          }
        } catch (error) {
          content.clear();
          content.addChild(new Text(`Cannot read transcript: ${String(error)}`, 0, 0));
        }
        const lines = content.children.length ? content.render(width) : new Text(job.text || "Waiting for the child…", 0, 0).render(width);
        maximum = Math.max(0, lines.length - height);
        offset = following ? maximum : Math.min(offset, maximum);
        if (job.status !== "running") { clearInterval(timer); timer = undefined; }
        else if (!timer) timer = setInterval(() => tui.requestRender(), 200);
        const body = lines.slice(offset, offset + height);
        while (body.length < height) body.push("");
        const position = job.status === "cancelled" ? "Cancelled" : following ? "Following" : "Scrolled";
        const footer = stopError ? `Stop failed: ${stopError} · Esc back`
          : stopping ? "Stopping child… · Esc back"
          : confirmStop && job.status === "running" ? "Press x again to stop this child · Esc back"
          : toggleStatus ? `${toggleStatus} · Esc back`
          : `${position} · ${job.status === "running" ? "x stop · " : ""}↑/↓ scroll · PgUp/PgDn · Home/End · Esc back`;
        return [theme.fg("accent", job.description), "", ...body,
          theme.fg(stopError ? "error" : "dim", footer)].map(line => truncateToWidth(line, width));
      },
      handleInput(data: string) {
        if (isKeyRelease(data)) return;
        if (matchesKey(data, "escape")) return close();
        if (toggleStatus) { toggleStatus = ""; tui.requestRender(); }
        if (matchesKey(data, "x")) {
          if (job.status !== "running" || stopping || isKeyRepeat(data)) return;
          stopError = "";
          if (!confirmStop) confirmStop = true;
          else {
            confirmStop = false;
            stopping = true;
            void cancel().catch(error => { stopError = String(error); }).finally(() => { stopping = false; tui.requestRender(); });
          }
          tui.requestRender();
          return;
        }
        if (confirmStop) { confirmStop = false; tui.requestRender(); }
        if (keys.matches(data, "app.tools.expand")) {
          toolsExpanded = !toolsExpanded;
          toggleStatus = `Tool output: ${toolsExpanded ? "expanded" : "collapsed"}`;
          for (const child of content.children) if (child instanceof ToolExecutionComponent) child.setExpanded(toolsExpanded);
        } else if (keys.matches(data, "app.thinking.toggle")) {
          hideThinking = !hideThinking;
          toggleStatus = `Thinking blocks: ${hideThinking ? "hidden" : "visible"}`;
          for (const child of content.children) if (child instanceof AssistantMessageComponent) child.setHideThinkingBlock(hideThinking);
        } else if (matchesKey(data, "up")) { offset--; following = false; }
        else if (matchesKey(data, "down")) offset++;
        else if (keys.matches(data, "tui.altScreen.pageUp")) { offset -= height; following = false; }
        else if (keys.matches(data, "tui.altScreen.pageDown")) offset += height;
        else if (keys.matches(data, "tui.altScreen.halfPageUp")) { offset -= Math.max(1, Math.floor(height / 2)); following = false; }
        else if (keys.matches(data, "tui.altScreen.halfPageDown")) offset += Math.max(1, Math.floor(height / 2));
        else if (matchesKey(data, "home")) { offset = 0; following = false; }
        else if (matchesKey(data, "end")) { offset = maximum; following = true; }
        else return;
        offset = Math.max(0, Math.min(offset, maximum));
        if (offset === maximum) following = true;
        tui.requestRender();
      },
      invalidate() { content.invalidate(); },
      dispose() { clearInterval(timer); signal.removeEventListener("abort", close); },
    };
  }, { overlay: true, overlayOptions: { width: "100%", maxHeight: "100%", anchor: "center" } });
}
