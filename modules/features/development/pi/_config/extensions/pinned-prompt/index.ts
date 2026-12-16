import { SkillInvocationMessageComponent, UserMessageComponent, type ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { isViewportTUI, ScrollView, stripTerminalSequences, truncateToWidth, VStack, type Component } from "@earendil-works/pi-tui";

// Pi's document and chat containers cache the actual wrapped rows of each child.
// Reading that layout avoids rendering the transcript again or matching text.
type ChildLines = {
  children: readonly Component[];
  parts: readonly (readonly string[])[];
  lines: readonly string[];
};

function rendered(component: Component): ChildLines | undefined {
  return (component as Component & { childLines?: ChildLines }).childLines;
}

function skillInfo(component: SkillInvocationMessageComponent) {
  return (component as unknown as { skillBlock?: { name: string; userMessage?: string } }).skillBlock;
}

function previousPrompt(document: ChildLines, top: number, shift: number): string | undefined {
  if (top <= 0) return;
  // The chat follows the header and loaded resources in the scroll document.
  const last = document.children.at(-1);
  const chat = last && rendered(last);
  if (!chat) return;
  let start = document.lines.length;
  for (let i = chat.children.length - 1; i >= 0; i--) {
    const child = chat.children[i];
    const lines = chat.parts[i];
    start -= lines.length;
    if (!lines.length || start >= top + shift + 3) continue;
    // Include both padding rows. A pin can move the next box up one row
    // while following output, so check its proposed position as well.
    if (start + lines.length > top) {
      if (child instanceof UserMessageComponent || child instanceof SkillInvocationMessageComponent) return;
      continue;
    }

    let text: string;
    if (child instanceof UserMessageComponent) {
      text = (child as unknown as { text: string }).text;
      if (!text || text.trimStart().startsWith("<hcom>")) continue;
      // Pi renders a skill invocation, a spacer and its user text separately.
      const skill = chat.children[i - 2];
      if (skill instanceof SkillInvocationMessageComponent) {
        const skillBlock = skillInfo(skill);
        if (skillBlock?.userMessage === text) text = `/skill:${skillBlock.name} ${text}`;
      }
    } else if (child instanceof SkillInvocationMessageComponent) {
      const skillBlock = skillInfo(child);
      if (!skillBlock || skillBlock.userMessage) continue;
      text = `/skill:${skillBlock.name}`;
    } else continue;

    const line = stripTerminalSequences(text).replace(/[\s\p{Cc}]+/gu, " ").trim();
    if (line) return line;
  }
}

export default function (pi: ExtensionAPI) {
  pi.on("session_start", (_event, ctx) => {
    if (!ctx.hasUI) return;
    ctx.ui.setWidget("pinned-prompt", (tui, theme) => {
      const empty = { render: () => [], invalidate() {} };
      if (!isViewportTUI(tui)) return empty;
      const viewport = tui as typeof tui & { getMountedRoots?(): readonly Component[] };
      const original = viewport.getMountedRoots?.()[0];
      if (!(original instanceof VStack)) return empty;
      const scroll = original.children.find(child => child instanceof ScrollView && child.primary);
      if (!(scroll instanceof ScrollView)) return empty;

      let prompt: string | undefined;
      const row = {
        invalidate() {},
        render(width: number) {
          if (!prompt || tui.terminal.rows < 6) return [];
          const line = truncateToWidth(` › ${prompt}`, width, "…", true);
          return [theme.bg("userMessageBg", theme.fg("userMessageText", line))];
        },
      };

      // Scroll-only frames reuse cached render output. Stack visibility still runs
      // on every layout. Observe after the transcript has updated its scrollTop.
      let lastDocument: ChildLines | undefined;
      let lastTop = -1;
      let lastShift = -1;
      const observer = new VStack([{
        component: empty,
        visible() {
          const document = rendered(scroll.children[0]);
          const shift = scroll.isFollowingEnd && !prompt ? 1 : 0;
          if (document === lastDocument && lastTop === scroll.scrollTop && lastShift === shift) return false;
          lastShift = shift;
          lastDocument = document;
          lastTop = scroll.scrollTop;
          const next = document && previousPrompt(document, lastTop, shift);
          if (next !== prompt) {
            prompt = next;
            tui.requestRender();
          }
          return false;
        },
      }]);
      const layout = new VStack([row, { component: original, basis: 0, grow: 1 }, { component: observer, basis: 0 }]);
      tui.setLayoutRoot(layout);
      return {
        ...empty,
        dispose() {
          if (viewport.getMountedRoots?.()[0] === layout) tui.setLayoutRoot(original);
        },
      };
    }, { placement: "belowEditor" });
  });
}
