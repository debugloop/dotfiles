import { mkdtempSync } from "node:fs";
import { createRequire } from "node:module";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export const TESTS_DIR = dirname(fileURLToPath(import.meta.url));
export const AGENT_DIR = mkdtempSync(join(tmpdir(), "compact-output-agent-"));
process.env.PI_CODING_AGENT_DIR = AGENT_DIR;
export const EXTENSION_PATH = join(TESTS_DIR, "..", "index.ts");

const root = process.env.PI_PACKAGE_ROOT;
if (!root)
  throw new Error("Set PI_PACKAGE_ROOT to the installed Pi package directory.");
const requirePi = createRequire(join(root, "package.json"));
const { createJiti } = await import(pathToFileURL(requirePi.resolve("jiti")));
export const jiti = createJiti(import.meta.url, {
  alias: {
    "@earendil-works/pi-coding-agent": join(root, "dist/bundle/index.js"),
    "@earendil-works/pi-tui": requirePi.resolve("@earendil-works/pi-tui"),
  },
});
export const host = await jiti.import("@earendil-works/pi-coding-agent");
export const tui = await jiti.import("@earendil-works/pi-tui");
export const BaseContainer = tui.Container;
host.initTheme("dark");
export const THEME =
  globalThis[Symbol.for("@earendil-works/pi-coding-agent:theme")];
const ANSI = new RegExp(
  "\\x1b\\[[0-9;?]*[ -/]*[@-~]|\\x1b\\][^\\x07\\x1b]*(?:\\x07|\\x1b\\\\)",
  "g",
);
export const strip = (text) => text.replace(ANSI, "");
const STYLE = {
  bg: (_token, text) => text,
  fg: (_token, text) => text,
  bold: (text) => text,
  italic: (text) => text,
};
let hiddenThinkingLabel = "Thinking…";
let currentResolvers = [];

export function makeUi(overrides = {}) {
  return {
    theme: STYLE,
    requestRender() {},
    setHiddenThinkingLabel(label = "Thinking…") {
      hiddenThinkingLabel = label;
    },
    notify() {},
    ...overrides,
  };
}

/** `thinkingHidden` stands for Pi's hideThinkingBlock setting, which picks the summary-only layout. */
export function createPi({ thinkingHidden = true } = {}) {
  const settings = { hideThinkingBlock: thinkingHidden };
  const handlers = new Map();
  const commands = new Map();
  const appended = [];
  const resolvers = [];
  currentResolvers = resolvers;
  const api = {
    registerToolRenderer: (resolver) => resolvers.push(resolver),
    registerCommand: (name, definition) => commands.set(name, definition),
    on(name, handler) {
      if (!handlers.has(name)) handlers.set(name, []);
      handlers.get(name).push(handler);
    },
    appendEntry: (customType, data) => appended.push({ customType, data }),
    getSettings: () => ({ ...settings }),
  };
  const emit = async (name, event = {}, ctx = {}) => {
    const context = {
      mode: "tui",
      cwd: "/work/project",
      ui: makeUi(),
      sessionManager: { getBranch: () => [] },
      ...ctx,
    };
    const results = [];
    for (const handler of handlers.get(name) ?? []) {
      results.push(
        await handler({ entries: [], messageType: "user", ...event }, context),
      );
    }
    return results;
  };
  const emitOne = async (name, event = {}, ctx = {}) =>
    (await emit(name, event, ctx))[0];
  return { api, handlers, commands, appended, resolvers, settings, emit, emitOne };
}

export async function loadExtension() {
  return (await jiti.import(EXTENSION_PATH)).default;
}

export function makeTool(ui, options = {}) {
  const cwd = options.cwd ?? homedir();
  const resolvers = options.resolvers ?? currentResolvers;
  return (toolName, toolCallId, args) => {
    const native = options.native ?? {
      renderCall: () =>
        new tui.Text(`${toolName} ${JSON.stringify(args)}`, 0, 0),
      renderResult: (result) =>
        new tui.Text(
          result.content
            .filter((block) => block.type === "text")
            .map((block) => block.text)
            .join("\n"),
          0,
          0,
        ),
    };
    const resolve = (index) =>
      resolvers[index]?.(toolName, () => resolve(index + 1)) ?? native;
    const definition = resolve(0);
    const themed = {
      ...definition,
      renderCall: (input, _theme, ctx) =>
        definition.renderCall(input, ui.theme ?? THEME, ctx),
      renderResult: (result, opts, _theme, ctx) =>
        definition.renderResult(result, opts, ui.theme ?? THEME, ctx),
    };
    return new host.ToolExecutionComponent(
      toolName,
      toolCallId,
      args,
      {},
      themed,
      { ...ui, requestRender: ui.requestRender ?? (() => {}) },
      cwd,
    );
  };
}

/** A summary row without the leading "Took Ns" phrase, which depends on the clock. */
export function withoutDuration(row) {
  return row.replace(/○ Took [\dms ]+?(, |$)/, "○ ");
}

export function tree() {
  const container = new BaseContainer();
  return {
    container,
    add(component) {
      container.addChild(component);
      return component;
    },
    frame(width = 80) {
      return container.render(width).map(strip);
    },
    text(width = 80) {
      return this.frame(width).join("\n");
    },
    rows(width = 80) {
      return this.frame(width).filter((line) => line.trim());
    },
  };
}

export function assistantMessage(
  message,
  label = hiddenThinkingLabel,
  hidden = true,
) {
  return new host.AssistantMessageComponent(
    message,
    hidden,
    host.getMarkdownTheme(),
    label,
  );
}

export const HIDDEN_OUTPUT = "OUTPUT_SHOULD_BE_HIDDEN";
export const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
export function toolResult(overrides = {}) {
  return {
    content: [{ type: "text", text: HIDDEN_OUTPUT }],
    isError: false,
    durationMs: 4200,
    ...overrides,
  };
}

const tests = [];
export function test(name, fn) {
  tests.push({ name, fn });
}
export async function runTests(fileName) {
  let failed = 0;
  for (const { name, fn } of tests) {
    try {
      await fn();
      console.log(`  ✓ ${name}`);
    } catch (error) {
      failed++;
      console.error(`  ✗ ${name}\n${error.stack ?? error}`);
    }
  }
  console.log(`${fileName}: ${tests.length - failed}/${tests.length} passed`);
  if (failed) process.exitCode = 1;
}
