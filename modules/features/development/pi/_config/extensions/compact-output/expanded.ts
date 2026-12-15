import type { Theme } from "@earendil-works/pi-coding-agent";
import { Box, truncateToWidth, type Component } from "@earendil-works/pi-tui";

export class ExpandedPanel extends Box {
  private readonly background: (text: string) => string;

  constructor(
    private readonly content: Component,
    theme: Pick<Theme, "bg">,
  ) {
    const background = (text: string): string =>
      theme.bg("toolPendingBg", text);
    super(0, 0, background);
    this.background = background;
    this.addChild(content);
  }

  override render(width: number): string[] {
    if (width <= 0) return [];
    // Native edit previews repaint their box after a result arrives.
    if (hasBackground(this.content)) this.content.setBgFn(this.background);
    return super.render(width).map((line) => truncateToWidth(line, width));
  }
}

function hasBackground(
  component: Component,
): component is Component & Pick<Box, "setBgFn"> {
  return "setBgFn" in component && typeof component.setBgFn === "function";
}
