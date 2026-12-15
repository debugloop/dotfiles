import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";

const packageRoot = process.env.PI_PACKAGE_ROOT;
if (!packageRoot) throw new Error("Set PI_PACKAGE_ROOT to the installed Pi package directory.");
const requirePi = createRequire(join(packageRoot, "package.json"));
const { createJiti } = await import(pathToFileURL(requirePi.resolve("jiti")));
const jiti = createJiti(import.meta.url, {
  alias: { "@earendil-works/pi-coding-agent": join(packageRoot, "dist/bundle/index.js") },
});
const { SessionManager } = await jiti.import("@earendil-works/pi-coding-agent");
const register = await jiti.import("../index.ts", { default: true });

function fixture(t) {
  const cwd = mkdtempSync(join(tmpdir(), "pi-branch-windows-"));
  t.after(() => rmSync(cwd, { force: true, recursive: true }));
  t.mock.property(process, "env", {
    ...process.env, PATH: `${cwd}:${process.env.PATH}`, HCOM_LAUNCHED: "1", PI_PROFILE_LAUNCHER: "/test/bin/pi",
  });
  writeFileSync(join(cwd, "open-window"), `#!/bin/sh
printf '%s\\0' "$@" >args
if [ -e fail ]; then echo 'staging is busy' >&2; exit 1; fi
printf 'window id\\n'
`, { mode: 0o700 });

  const parent = SessionManager.create(cwd, cwd);
  const first = parent.appendMessage({ role: "user", content: "First question", timestamp: 1 });
  const second = parent.appendMessage({ role: "user", content: [
    { type: "text", text: "Draft\n" }, { type: "text", text: "with another line" },
  ], timestamp: 2 });
  const last = parent.appendMessage({ role: "user", content: "Latest question", timestamp: 3 });
  const entries = new Map();
  const commands = new Map();
  const notifications = [];
  let editorText;
  let handoffFlag;
  register({
    on: (name, fn) => entries.set(name, fn), registerCommand: (name, spec) => commands.set(name, spec),
    registerFlag() {}, getFlag: () => handoffFlag,
  });
  const ctx = {
    cwd, hasUI: true, sessionManager: parent, waitForIdle: async () => {},
    ui: { notify: (...args) => notifications.push(args), setEditorText: (value) => { editorText = value; } },
  };
  return {
    ctx, parent, first, second, last, notifications,
    editor: () => editorText,
    invoke: (position, entryId) => entries.get("session_before_fork")({ position, entryId }, ctx),
    command: commands.get("clone-window"),
    start(branch, handoff, reason = "startup") {
      handoffFlag = handoff;
      entries.get("session_start")({ reason }, { ...ctx, sessionManager: branch });
    },
    launch() {
      const args = readFileSync(join(cwd, "args"), "utf8").split("\0").slice(0, -1);
      const branch = SessionManager.open(args[args.indexOf("--session") + 1]);
      const handoff = args[args.indexOf("--window-branch") + 1];
      return { args, branch, handoff };
    },
  };
}

test("managed clone keeps the original and opens its current path with the same launcher and directory", async (t) => {
  const f = fixture(t);
  const source = f.parent.getSessionFile();
  const before = readFileSync(source, "utf8");
  assert.deepEqual(await f.invoke("at", f.last), { cancel: true });
  const { args, branch, handoff } = f.launch();
  assert.deepEqual(args.slice(4, 7), ["--dir", f.ctx.cwd, "--"]);
  assert.equal(args[7], "/test/bin/pi");
  assert.equal(branch.getHeader().parentSession, source);
  assert.equal(branch.getCwd(), f.ctx.cwd);
  assert.notEqual(branch.getSessionId(), f.parent.getSessionId());
  assert.equal(branch.getLeafId(), f.last);
  assert.equal(handoff, branch.getSessionId());
  assert.equal(readFileSync(source, "utf8"), before);
});

for (const [label, selected] of [["an earlier message", "second"], ["the first message", "first"]]) {
  test(`managed fork from ${label} restores an unsent draft`, async (t) => {
    const f = fixture(t);
    assert.deepEqual(await f.invoke("before", f[selected]), { cancel: true });
    const { args, branch, handoff } = f.launch();
    assert.equal(branch.getHeader().parentSession, f.parent.getSessionFile());
    assert.equal(branch.getLeafId(), f.parent.getEntry(f[selected]).parentId);
    assert.equal(args.at(-1), handoff);
    f.start(f.parent, handoff);
    f.start(branch, handoff, "reload");
    assert.equal(f.editor(), undefined);
    f.start(branch, handoff);
    assert.equal(f.editor(), selected === "first" ? "First question" : "Draft\nwith another line");
  });
}

test("unmanaged sessions use Pi's switch, but explicit clone-window still works", async (t) => {
  const f = fixture(t);
  process.env.HCOM_LAUNCHED = "0";
  assert.equal(await f.invoke("at", f.last), undefined);
  assert.throws(f.launch, { code: "ENOENT" });
  await f.command.handler("  -first prompt  ", f.ctx);
  assert.deepEqual(f.launch().args.slice(-2), ["--", "-first prompt"]);
});

test("a launch error cancels the stock switch and reports the failure", async (t) => {
  const f = fixture(t);
  writeFileSync(join(f.ctx.cwd, "fail"), "");
  assert.deepEqual(await f.invoke("at", f.last), { cancel: true });
  assert.deepEqual(f.notifications, [["Could not open the clone: staging is busy", "error"]]);
});
