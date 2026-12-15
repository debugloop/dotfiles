# Code-block copy buttons

This extension adds `[copy:12]` buttons to completed assistant code blocks.
Click a button or run `/copy-code 12` to copy its code body.
The command works without Kitty. Mouse clicks need Pi's fullscreen mode.
A notification reports success or failure. The button label stays unchanged.

The local tool renderer and this extension are independent.
Both profiles load this extension from the private extension directory.
It registers no model tools and changes no message or session content.

## Scope

- Copy the Markdown code body, without fences, language labels, or UI decorations.
- Retain source tabs and Unicode. The Markdown parser normalizes line endings to LF.
- Support fenced, indented, quoted, and listed code blocks.
- Keep native syntax highlighting and ordinary text selection.
- Add no buttons to user messages, thinking, or partial streaming messages.
- Keep code in memory only. Do not create code-cache files or open network connections.

Each button's number identifies a copy action, not its position in the reply.
Identical code bodies can share a number.
Numbers remain stable across redraws and resizing.
Reloads, session changes, and branch changes discard old actions. Old numbers never select new code in the same process.
Extremely narrow displays omit buttons that cannot fit.

Pi expands tabs before rendering Markdown.
The extension captures code bodies before this step and matches them to native render tokens.
If distinct source bodies produce the same native token, it omits their buttons rather than copy the wrong body.

## Kitty hints

In fullscreen Pi, press Ctrl+Shift+Y and type the hint for a visible `[copy:ID]` button.
You can also open the switchable hints overlay with Ctrl+Shift+Space and press `y`.
Kitty sends a left click to the button in the originating window.
Pi copies the code through the same handler as a mouse click and preserves the editor draft.

## Implementation

- `index.ts` registers the command, clipboard action, source transformer, and lifecycle handlers.
- `blocks.ts` uses the parser that Pi exports to retain original code bodies.
- `markdown.ts` contains the compatibility adapter for code headers and mouse hit targets.

Pi 1.5.0 exposes no per-code-block button API.
The adapter wraps the private `Markdown.renderToken` method and the public render and mouse interfaces.
It reads no other private component fields.
The last owner restores the previous methods on shutdown.
If the private hook is absent, a warning appears and native rendering stays in place.

## Checks

In a writable copy of this extension, set `PI_PACKAGE_ROOT` to Pi's installed `lib/node_modules/pi-monorepo` directory and link pi-coding-agent, pi-tui, and Node type declarations from that installation into `node_modules`. Use Node.js and TypeScript from the Pi development environment.

```sh
tsc --project tsconfig.json
node --import ./tests/host-modules.mjs --test tests/*.test.mjs
```

Tests replace only the clipboard writer. They never change the real clipboard.
The test loader uses the same bundled host modules as Pi.
