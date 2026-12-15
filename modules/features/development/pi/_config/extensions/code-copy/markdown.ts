import {
  Markdown,
  truncateToWidth,
  visibleWidth,
  type Component,
} from "@earendil-works/pi-tui";
import { stripVTControlCharacters } from "node:util";
import { codeKey, codeSources, isCodeToken } from "./blocks.ts";

type MouseHandler = NonNullable<Component["handleMouse"]>;
type TokenRenderer = (
  this: Markdown,
  token: unknown,
  width: number,
  next?: string,
  style?: unknown,
) => string[];
const PATCH = Symbol.for("pi-code-copy:markdown:v1");
const OPEN = "\x1b[4m";
const CLOSE = "\x1b[24m";

interface Owner {
  active: boolean;
  copy: (id: number) => void;
  ids: Map<string, number>;
  views: Set<WeakRef<Markdown>>;
  seen: WeakSet<Markdown>;
  streaming: WeakMap<Markdown, boolean>;
}
interface Frame {
  view: Markdown;
  owner: Owner | undefined;
  sources: ReadonlyMap<string, string | null> | undefined;
}
interface Hit {
  id: number;
  row: number;
  start: number;
  end: number;
}
interface Patch {
  enabled: boolean;
  nextId: number;
  owners: Set<Owner>;
  copies: Map<number, { owner: Owner; text: string }>;
  frame: Frame | undefined;
  hits: WeakMap<Markdown, { lines: string[]; targets: Hit[] }>;
  originalMouse: MouseHandler | undefined;
  mouseDescriptor: PropertyDescriptor | undefined;
  mouse: MouseHandler;
  originalRender: Markdown["render"];
  originalToken: TokenRenderer;
  render: Markdown["render"];
  token: TokenRenderer;
}
type Prototype = Pick<Markdown, "render"> & {
  renderToken?: TokenRenderer;
  handleMouse?: MouseHandler;
  [PATCH]?: Patch;
};

export interface CodeButtons {
  capture(markdown: string, streaming: boolean): void;
  text(id: number): string | undefined;
  clear(): void;
  dispose(): void;
}

export function attachCodeButtons(
  copy: (id: number) => void,
): CodeButtons | undefined {
  // Pi has no public code-block hook. Keep the private method access in this adapter.
  const prototype = Markdown.prototype as unknown as Prototype;
  const state = install(prototype);
  if (!state) return undefined;
  const owner: Owner = {
    active: true,
    copy,
    ids: new Map(),
    views: new Set(),
    seen: new WeakSet(),
    streaming: new WeakMap(),
  };
  state.owners.add(owner);
  const clear = (): void => {
    for (const id of owner.ids.values()) state.copies.delete(id);
    owner.ids.clear();
    for (const view of owner.views) view.deref()?.invalidate();
    owner.views.clear();
    owner.seen = new WeakSet();
    owner.streaming = new WeakMap();
  };
  return {
    capture(markdown, streaming) {
      const frame = state.frame;
      if (!owner.active || !frame) return;
      const previous = owner.streaming.get(frame.view);
      owner.streaming.set(frame.view, streaming);
      if (previous !== undefined && previous !== streaming)
        frame.view.invalidate();
      if (streaming) return;
      frame.owner = owner;
      frame.sources = codeSources(markdown);
    },
    text(id) {
      const copy = state.copies.get(id);
      return copy?.owner === owner ? copy.text : undefined;
    },
    clear,
    dispose() {
      if (!owner.active) return;
      owner.active = false;
      clear();
      state.owners.delete(owner);
      if (state.owners.size) return;
      state.enabled = false;
      if (prototype.render === state.render)
        prototype.render = state.originalRender;
      if (prototype.renderToken === state.token)
        prototype.renderToken = state.originalToken;
      if (prototype.handleMouse === state.mouse) {
        if (state.mouseDescriptor)
          Object.defineProperty(
            prototype,
            "handleMouse",
            state.mouseDescriptor,
          );
        else delete prototype.handleMouse;
      }
    },
  };
}

function install(prototype: Prototype): Patch | undefined {
  const previous = prototype[PATCH];
  if (previous?.enabled) return previous;
  const originalToken = prototype.renderToken;
  if (typeof originalToken !== "function") return undefined;
  const state: Patch = {
    enabled: true,
    nextId: previous?.nextId ?? 1,
    owners: new Set(),
    copies: new Map(),
    frame: undefined,
    originalRender: prototype.render,
    originalToken,
    hits: new WeakMap(),
    originalMouse: prototype.handleMouse,
    mouseDescriptor: Object.getOwnPropertyDescriptor(prototype, "handleMouse"),
    mouse: () => undefined,
    render: prototype.render,
    token: originalToken,
  };
  state.render = function (this: Markdown, width) {
    if (!state.enabled) return state.originalRender.call(this, width);
    const previousFrame = state.frame;
    state.frame = { view: this, owner: undefined, sources: undefined };
    try {
      const lines = state.originalRender.call(this, width);
      if (state.hits.get(this)?.lines !== lines) {
        const targets: Hit[] = [];
        for (const [row, line] of lines.entries()) {
          for (const match of line.matchAll(
            /\x1b\[4m(\[copy:([1-9][0-9]*)\])\x1b\[24m/g,
          )) {
            const id = Number(match[2]);
            const start = visibleWidth(
              stripVTControlCharacters(line.slice(0, match.index)),
            );
            targets.push({
              id,
              row,
              start,
              end: start + (match[1]?.length ?? 0),
            });
          }
        }
        state.hits.set(this, { lines, targets });
      }
      return lines;
    } finally {
      state.frame = previousFrame;
    }
  };
  state.token = function (token, width, next, style) {
    const lines = state.originalToken.call(this, token, width, next, style);
    const frame = state.frame;
    const owner = frame?.owner;
    if (!state.enabled || !owner?.active || !isCodeToken(token)) return lines;
    const source = frame?.sources?.get(codeKey(token));
    if (source === undefined || source === null) return lines;
    let id = owner.ids.get(source);
    if (id === undefined) {
      id = state.nextId++;
      owner.ids.set(source, id);
      state.copies.set(id, { owner, text: source });
    }
    const label = `[copy:${id}]`;
    if (label.length > width) return lines;
    if (frame && !owner.seen.has(frame.view)) {
      owner.seen.add(frame.view);
      owner.views.add(new WeakRef(frame.view));
    }
    const header = truncateToWidth(
      lines[0] ?? "",
      Math.max(0, width - label.length - 1),
    );
    return [
      `${visibleWidth(header) ? `${header} ` : ""}${OPEN}${label}${CLOSE}`,
      ...lines.slice(1),
    ];
  };
  state.mouse = function (this: Markdown, event) {
    if (
      state.enabled &&
      event.type === "click" &&
      event.button === "left" &&
      !event.shift &&
      !event.alt &&
      !event.ctrl
    ) {
      const hit = state.hits
        .get(this)
        ?.targets.find(
          (hit) =>
            hit.row === event.y && event.x >= hit.start && event.x < hit.end,
        );
      const copy = hit && state.copies.get(hit.id);
      if (hit && copy?.owner.active) {
        copy.owner.copy(hit.id);
        return { handled: true };
      }
    }
    return state.originalMouse?.call(this, event);
  };
  prototype.render = state.render;
  prototype.renderToken = state.token;
  prototype.handleMouse = state.mouse;
  prototype[PATCH] = state;
  return state;
}
