import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import {
  AssistantMessageComponent,
  getMarkdownTheme,
  initTheme,
} from "@earendil-works/pi-coding-agent";
import {
  Container,
  Markdown,
  Text,
  visibleWidth,
} from "@earendil-works/pi-tui";
import { stripVTControlCharacters as plain } from "node:util";
import { createCodeCopy } from "../index.ts";

initTheme("dark");
const fixtures = [];

async function fixture({ clipboard, mode = "tui" } = {}) {
  const copied = [];
  const notices = [];
  const commands = new Map();
  const handlers = new Map();
  const transformers = [];
  const context = {
    mode,
    ui: { notify: (text, level) => notices.push({ text, level }) },
  };
  const api = {
    registerCommand: (name, definition) => commands.set(name, definition),
    registerMarkdownTransformer: (transformer) =>
      transformers.push(transformer),
    on(name, handler) {
      handlers.set(name, [...(handlers.get(name) ?? []), handler]);
    },
  };
  createCodeCopy(
    clipboard ??
      (async (text) => {
        copied.push(text);
      }),
  )(api);
  const emit = async (name) => {
    for (const handler of handlers.get(name) ?? [])
      await handler({ reason: "reload" }, context);
  };
  const markdown = (source, options = {}) =>
    new Markdown(
      source,
      options.padding ?? 1,
      0,
      getMarkdownTheme(),
      undefined,
      {
        transform(text, availableWidth) {
          return transformers.reduce(
            (value, transform) =>
              transform(value, {
                messageType: options.messageType ?? "assistant",
                isStreaming: options.streaming ?? false,
                availableWidth,
              }),
            text,
          );
        },
      },
    );
  const command = async (id) => {
    const definition = commands.get("copy-code");
    assert.ok(definition, "the copy-code command is registered");
    await definition.handler(String(id), context);
  };
  const result = {
    copied,
    notices,
    commands,
    transformers,
    emit,
    markdown,
    command,
  };
  fixtures.push(result);
  await emit("session_start");
  return result;
}

afterEach(async () => {
  for (const fixture of fixtures.splice(0))
    await fixture.emit("session_shutdown");
});

function buttons(component, width = 80) {
  return [
    ...component
      .render(width)
      .map(plain)
      .join("\n")
      .matchAll(/\[copy:([1-9][0-9]*)\]/g),
  ].map((match) => match[1]);
}

test("a left click on the rendered button copies through the same action", async () => {
  const f = await fixture();
  const component = f.markdown("Before.\n\n```sh\necho clicked\n```", {
    padding: 2,
  });
  const container = new Container();
  container.addChild(new Text("Earlier transcript row", 0, 0));
  container.addChild(component);
  const rows = container.render(80).map(plain);
  const y = rows.findIndex((row) => row.includes("[copy:"));
  assert.ok(y >= 0);
  const x = visibleWidth(rows[y].slice(0, rows[y].indexOf("[copy:")));
  const result = container.handleMouse({
    type: "click",
    button: "left",
    x,
    y,
    width: 80,
    height: rows.length,
    screenX: x,
    screenY: y,
    shift: false,
    alt: false,
    ctrl: false,
  });
  assert.equal(result?.handled, true);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(f.copied, ["echo clicked"]);
});

test("buttons work inside Pi's real assistant message and its surrounding transcript", async () => {
  const f = await fixture();
  const assistant = new AssistantMessageComponent(
    {
      role: "assistant",
      stopReason: "stop",
      content: [
        { type: "thinking", thinking: "Visible reasoning remains visible." },
        { type: "text", text: "A reply.\n\n```sh\necho native\n```" },
      ],
    },
    false,
    getMarkdownTheme(),
    "",
    1,
    f.transformers,
  );
  const container = new Container();
  container.addChild(new Text("Earlier transcript row", 0, 0));
  container.addChild(assistant);
  const rows = container.render(80).map(plain);
  assert.ok(rows.some((row) => row.includes("Visible reasoning")));
  const y = rows.findIndex((row) => row.includes("[copy:"));
  assert.ok(y >= 0);
  const x = visibleWidth(rows[y].slice(0, rows[y].indexOf("[copy:")));
  assert.equal(
    container.handleMouse({
      type: "click",
      button: "left",
      x,
      y,
      width: 80,
      height: rows.length,
    })?.handled,
    true,
  );
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(f.copied, ["echo native"]);
});

test("buttons appear only when streaming finishes, including cached code blocks", async () => {
  const f = await fixture();
  const options = { streaming: true };
  const source = "```sh\necho complete\n```";
  const component = f.markdown(source, options);
  assert.deepEqual(buttons(component), []);
  options.streaming = false;
  component.setText(source);
  const ids = buttons(component);
  assert.equal(ids.length, 1);
  await f.command(ids[0]);
  assert.deepEqual(f.copied, ["echo complete"]);
});

test("copying preserves source tabs and Unicode instead of rendered indentation", async () => {
  const f = await fixture();
  const component = f.markdown("```make\nall:\n\techo '日本語'\n```");
  await f.command(buttons(component)[0]);
  assert.deepEqual(f.copied, ["all:\n\techo '日本語'"]);
});

test("quoted, listed, tilde-fenced, and indented code blocks have working IDs", async () => {
  const f = await fixture();
  for (const [source, expected] of [
    ["> ```sh\n> echo quoted\n> ```", "echo quoted"],
    ["- task\n\n  ```sh\n  echo listed\n  ```", "echo listed"],
    ["~~~~sh\necho tilde\n~~~~", "echo tilde"],
    ["    echo indented", "echo indented"],
    [
      "```sh\necho final without closing fence",
      "echo final without closing fence",
    ],
  ]) {
    const ids = buttons(f.markdown(source));
    assert.equal(ids.length, 1, source);
    await f.command(ids[0]);
    assert.equal(f.copied.at(-1), expected);
  }
});

test("separate blocks keep separate IDs and cached rendering does not change them", async () => {
  const f = await fixture();
  const component = f.markdown("```sh\necho one\n```\n\n```sh\necho two\n```");
  const ids = buttons(component);
  assert.equal(ids.length, 2);
  assert.notEqual(ids[0], ids[1]);
  assert.deepEqual(buttons(component), ids);
  component.invalidate();
  assert.deepEqual(buttons(component), ids);
  await f.command(ids[1]);
  await f.command(ids[0]);
  assert.deepEqual(f.copied, ["echo two", "echo one"]);
});

test("identical code shares an action and distinct tab bodies are never confused", async () => {
  const f = await fixture();
  const repeated = buttons(
    f.markdown("```sh\necho same\n```\n\n```sh\necho same\n```"),
  );
  assert.equal(repeated.length, 2);
  assert.equal(repeated[0], repeated[1]);
  const ambiguous = f.markdown(
    "```make\n\techo same\n```\n\n```make\n   echo same\n```",
  );
  assert.deepEqual(
    buttons(ambiguous),
    [],
    "ambiguous native tokens must not offer the wrong source",
  );
});

test("user messages and thinking retain native rendering", async () => {
  const f = await fixture();
  for (const messageType of ["user", "assistant-thinking"]) {
    assert.deepEqual(
      buttons(f.markdown("```sh\necho private\n```", { messageType })),
      [],
    );
  }
  assert.deepEqual(f.copied, []);
});

test("resizing keeps IDs and click coordinates aligned", async () => {
  const f = await fixture();
  const component = f.markdown("```日本語\necho resized\n```", { padding: 2 });
  let id;
  for (const width of [80, 25, 16, 80]) {
    const rows = component.render(width).map(plain);
    const y = rows.findIndex((row) => row.includes("[copy:"));
    assert.ok(y >= 0, `button remains visible at width ${width}`);
    const current = /\[copy:([0-9]+)\]/.exec(rows[y])[1];
    id ??= current;
    assert.equal(current, id);
    const x = visibleWidth(rows[y].slice(0, rows[y].indexOf("[copy:")));
    component.handleMouse({
      type: "click",
      button: "left",
      x,
      y,
      width,
      height: rows.length,
    });
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(f.copied.at(-1), "echo resized");
    for (const row of rows) assert.ok(visibleWidth(row) <= width);
  }
  assert.deepEqual(
    buttons(component, 7),
    [],
    "a narrow terminal keeps native code without a partial button",
  );
});

test("selection, modified clicks, and unrelated rows never copy", async () => {
  const f = await fixture();
  const component = f.markdown("```sh\necho selection\n```");
  const rows = component.render(80).map(plain);
  const y = rows.findIndex((row) => row.includes("[copy:"));
  const x = visibleWidth(rows[y].slice(0, rows[y].indexOf("[copy:")));
  for (const extra of [
    { type: "press", button: "left" },
    { type: "move", button: "left" },
    { type: "click", button: "right" },
    { type: "click", button: "left", shift: true },
    { type: "click", button: "left", ctrl: true },
    { type: "click", button: "left", alt: true },
    { type: "click", button: "left", x: 0 },
  ]) {
    assert.equal(
      component.handleMouse({ x, y, width: 80, height: rows.length, ...extra }),
      undefined,
    );
  }
  assert.deepEqual(f.copied, []);
});

test("literal copy labels inside code are not buttons", async () => {
  const f = await fixture();
  const oldId = buttons(f.markdown("```sh\necho earlier\n```"))[0];
  const literal = `[copy:${oldId}]`;
  const component = f.markdown(`\`\`\`text\n${literal}\n\`\`\``);
  const rows = component.render(80).map(plain);
  const y = rows.findIndex((row) => row.trim() === literal);
  assert.ok(y >= 0);
  const x = visibleWidth(rows[y].slice(0, rows[y].indexOf(literal)));
  assert.equal(
    component.handleMouse({
      type: "click",
      button: "left",
      x,
      y,
      width: 80,
      height: rows.length,
    }),
    undefined,
  );
  assert.deepEqual(f.copied, []);
});

test("tree changes invalidate old IDs without reusing them", async () => {
  const f = await fixture();
  const component = f.markdown("```sh\necho branch\n```");
  const oldId = buttons(component)[0];
  await f.emit("session_tree");
  await f.command(oldId);
  assert.deepEqual(f.copied, []);
  const newId = buttons(component)[0];
  assert.notEqual(newId, oldId);
  await f.command(newId);
  assert.deepEqual(f.copied, ["echo branch"]);
});

test("shutdown removes buttons and reload does not stack adapters or reuse IDs", async () => {
  const old = await fixture();
  const component = old.markdown("```sh\necho old\n```");
  const oldId = buttons(component)[0];
  await old.emit("session_shutdown");
  assert.deepEqual(buttons(component), []);
  const fresh = await fixture();
  const ids = buttons(fresh.markdown("```sh\necho new\n```"));
  assert.equal(ids.length, 1);
  assert.notEqual(ids[0], oldId);
  await fresh.command(oldId);
  assert.deepEqual(fresh.copied, []);
  await fresh.command(ids[0]);
  assert.deepEqual(fresh.copied, ["echo new"]);
});

test("a headless runtime cannot change the interactive runtime's copy actions", async () => {
  const parent = await fixture();
  const component = parent.markdown("```sh\necho parent\n```");
  const id = buttons(component)[0];
  const child = await fixture({ mode: "print" });
  assert.deepEqual(buttons(child.markdown("```sh\necho child\n```")), []);
  await child.emit("session_shutdown");
  await parent.command(id);
  assert.deepEqual(parent.copied, ["echo parent"]);
});

test("invalid commands and clipboard failures do not leak code", async () => {
  const f = await fixture({
    clipboard: async () => {
      throw new Error("sensitive failure detail");
    },
  });
  const id = buttons(f.markdown("```text\nsensitive code\n```"))[0];
  for (const arg of [
    "",
    "0",
    "-1",
    "1; echo unsafe",
    "1 2",
    "9007199254740992",
    "99999999",
  ])
    await f.command(arg);
  await f.command(id);
  assert.match(f.notices.at(-1).text, /Could not copy/);
  assert.ok(!JSON.stringify(f.notices).includes("sensitive"));
});

test("a copy completing after shutdown does not notify through a stale context", async () => {
  let resolve;
  const done = new Promise((finish) => {
    resolve = finish;
  });
  const f = await fixture({ clipboard: () => done });
  const id = buttons(f.markdown("```sh\necho delayed\n```"))[0];
  const pending = f.command(id);
  await f.emit("session_shutdown");
  resolve();
  await pending;
  assert.deepEqual(f.notices, []);
});

test("the source transformer does not change messages or model-facing content", async () => {
  const f = await fixture();
  const source = "```sh\necho unchanged\n```";
  for (const messageType of ["assistant", "assistant-thinking", "user"]) {
    const result = f.transformers.reduce(
      (value, transform) =>
        transform(value, {
          messageType,
          isStreaming: false,
          availableWidth: 80,
        }),
      source,
    );
    assert.equal(result, source);
  }
  assert.deepEqual(f.copied, []);
});

test("the displayed copy ID copies the code body through the command", async () => {
  const f = await fixture();
  const component = f.markdown(
    "Before.\n\n```sh\nprintf 'hello'\n```\n\nAfter.",
  );
  const ids = buttons(component);
  assert.equal(ids.length, 1);
  await f.command(ids[0]);
  assert.deepEqual(f.copied, ["printf 'hello'"]);
  assert.match(f.notices.at(-1).text, /Copied code/);
});
