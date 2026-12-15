// Exercise the real extension loader, APIs and tool schemas without a model.
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import type { ExtensionAPI, ToolDefinition } from "@earendil-works/pi-coding-agent";

export default async function (pi: ExtensionAPI) {
  const { default: extension } = await import(process.env.PI_JOB_EXTENSION!);
  const tools = new Map<string, ToolDefinition>();
  const messages: any[] = [];
  const lifecycle: Record<string, (...args: any[]) => any> = {};
  const shim = new Proxy(pi, {
    get(target, name) {
      if (name === "registerTool") return (tool: ToolDefinition) => { tools.set(tool.name, tool); pi.registerTool(tool); };
      if (name === "sendMessage") return (message: any, options: any) => { messages.push({ message, options }); };
      if (name === "on") return (event: string, handler: (...args: any[]) => any) => {
        lifecycle[event] = handler;
        target.on(event as any, handler);
      };
      return Reflect.get(target, name);
    },
  });
  extension(shim);
  pi.registerCommand("test-background-jobs", {
    description: "Offline background job integration checks",
    handler: async (_args, ctx) => {
      process.exitCode = 1;
      assert.equal(ctx.hasUI, false);
      for (const tool of ["background_job", "background_job_list", "background_job_cancel", "background_job_read", "background_job_ack"]) {
        assert.equal(pi.getAllTools().filter(item => item.name === tool).length, 1);
      }
      for (const command of ["jobs", "watches", "watches-restart", "jobs-restart", "watch-read", "watch-cancel", "watch-replay", "watch-ack", "watch-restart"]) {
        assert.equal(pi.getCommands().filter(item => item.name === command).length, 0);
      }
      assert.equal(pi.getAllTools().filter(item => item.name.startsWith("background_watch")).length, 0);
      let editorFactory: any;
      const uiContext = {
        ...ctx, mode: "tui", hasUI: true,
        ui: {
          getEditorComponent: () => editorFactory,
          setEditorComponent: (factory: any) => { editorFactory = factory; },
          theme: { fg: (_color: string, text: string) => text },
          setStatus: () => { throw new Error("Job UI must not add a status row"); },
          setWidget: () => { throw new Error("Job UI must not add a widget"); },
        },
      };
      await lifecycle.session_start({ reason: "startup" }, uiContext);
      const editor = editorFactory(
        { terminal: { rows: 24 }, requestRender() {} },
        { borderColor: (text: string) => text },
        { matches: () => false },
      );
      editor.setText("keep my draft");
      const baseline = editor.render(60);
      const call = async (name: string, params = {}) => {
        const response = await tools.get(name)!.execute("test", params, new AbortController().signal, undefined, ctx as any);
        return JSON.parse((response.content[0] as any).text);
      };
      const run = await call("background_job", { command: "sleep .3; echo BABYSIT_WAKE ready", label: "offline", match: "^BABYSIT_WAKE" });
      assert.equal(run.mode, "print");
      const active = editor.render(60);
      assert.equal(active.length, baseline.length, "badge must not add a row");
      assert.match(active[0], /▶ 1/);
      assert.equal(editor.getText(), "keep my draft");
      assert.deepEqual(active.slice(1), baseline.slice(1), "badge must not alter the draft or lower border");
      assert.ok(!ctx.sessionManager.getEntries().some((entry: any) => entry.customType === "background-jobs-event" && entry.data.text.startsWith("Job started:")));
      const deadline = Date.now() + 5000;
      while (!messages.length) {
        assert.ok(Date.now() < deadline);
        await new Promise(resolve => setTimeout(resolve, 20));
      }
      assert.equal(messages.length, 1);
      assert.deepEqual(messages[0].options, { triggerTurn: true, deliverAs: "followUp" });
      assert.equal(messages[0].message.customType, "background-jobs");
      assert.match(messages[0].message.content, /^BACKGROUND_JOB_WAKE /);
      assert.equal(messages[0].message.details.stdout, "BABYSIT_WAKE ready\n");
      // Ack after the supervisor exits; queued delivery alone never acknowledges.
      await new Promise(resolve => setTimeout(resolve, 150));
      assert.equal((await call("background_job_read", { id: run.id })).delivery, "queued");
      assert.deepEqual(editor.render(60), baseline, "saved notices must not leave a badge or exclamation mark");
      await call("background_job_ack", { id: run.id });
      assert.deepEqual(editor.render(60), baseline, "badge disappears after all jobs are acknowledged");
      const sleeping = await call("background_job", { command: "sleep 60", label: "shutdown" });
      // All documented lifecycle reasons use this same cleanup handler.
      await lifecycle.session_shutdown({ reason: "resume" }, ctx);
      assert.equal(JSON.parse(readFileSync(sleeping.record_path, "utf8")).wake.reason, "owner-ended");
      assert.equal(existsSync(run.record_path), false);
      assert.equal(messages.length, 1, "shutdown must not wake a replacement session");
      assert.equal(editorFactory, undefined, "shutdown restores the previous editor");
      process.exitCode = 0;
    },
  });
}
