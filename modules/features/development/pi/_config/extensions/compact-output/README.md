# Compact output

This local fork supplies the tool renderer for both Pi profiles.
Nix installs it from this directory. It needs no runtime npm installation.
Pi 1.5.0 supplies its dependencies and renderer APIs.

## Features

| ID | Feature | Implementation |
| --- | --- | --- |
| F1 | With thinking shown, every call keeps its row, and the settled turn adds its summary under the last call. With thinking hidden (`hideThinkingBlock`), the turn is one summary line that counts up while it runs and freezes when it settles. | `session.ts`, `pi-renderer.ts` |
| F2 | A settled turn shows counts for searches, reads, edits, shell commands, agents, and other tools. | `summary.ts` |
| F3 | Calls show execution time, not model preparation time. Completed durations stay fixed. Summaries include streamed thinking time when available. | `timing.ts` |
| F4 | A call draws nothing while its arguments still stream. | `session.ts` |
| F5 | Codemode rows show nested calls, status, argument previews, and duration. Only the newest eight calls remain visible. | `nested.ts` |
| F9 | Hidden thinking contributes no placeholder or extra spacing. Expanded thinking remains available. | `thinking.ts` |

`session.ts` owns turn state, cancellation, replay, and nested-call routing.
`index.ts` connects these modules to typed Pi events.
The summary counts announced calls only. Nested calls do not inflate the main turn's counts.
Session entries store timing data, not tool output or model instructions.
Replay derives counts from the selected session branch.
The stored summary type remains `cc-tools-summary`, so existing sessions retain their timings.

Completed calls under one second show milliseconds, such as `10ms`.
Running calls keep whole-second timers.

The fork has no all-rows mode, custom mouse controls, animation, settings, debug log, or legacy-wrapper detection.
It reads no configuration file and registers no settings command.

## Pi integration

`pi-renderer.ts` uses `registerToolRenderer` with a self-rendered shell.
Collapsed rows use the activity display. Expanded rows delegate to the next renderer.
Use `Ctrl+O` for expanded output.
`expanded.ts` gives expanded calls a shared background from the theme's `toolPendingBg` color.
Edit previews use this background too. Diff additions, removals, and errors retain their foreground colors.
`thinking.ts` uses `setHiddenThinkingLabel("")` and restores Pi's default on shutdown.
No module changes a Pi prototype or reads a private component field.
Each extension runtime owns separate session state, so subagents cannot reset the parent's activity.

Pi retains control of inline images and its native click-to-expand behavior.
This fork changes text rows, not those host behaviors.
The implementation uses `minimal-mode.ts` from Pi's extension examples as a reference.

## Checks

In a writable copy of this extension, set `PI_PACKAGE_ROOT` to Pi's installed `lib/node_modules/pi-monorepo` directory and link pi-coding-agent, pi-tui, pi-agent-core, and Node type declarations from that installation into `node_modules`. Use Node.js and TypeScript from the Pi development environment.

```sh
tsc --project tsconfig.json
node tests/run.mjs
```

`noUncheckedIndexedAccess` and `exactOptionalPropertyTypes` are enabled.
`skipLibCheck` excludes dependency declarations, not this fork's source.

The tests use Pi's real tool and assistant components.
The harness supplies renderers through the same resolver interface as Pi.
Each test file runs in a separate process to isolate timers and module caches.

## Upstream source and tests

The source reference is [onpavlov/pi-cc-tools](https://github.com/onpavlov/pi-cc-tools), version `0.8.5`.
Its commit is `45b613e9ccb85d77f35a012baa265189abacd182`.
The original MIT license remains in `LICENSE`.
The implementation is a local rewrite. No GitHub fork is required.

The retained upstream cases cover live rows, summaries, timing, layout, nested codemode calls, replay, and hidden thinking.
Tests for all-rows mode, animation, settings, commands, mouse toggles, and legacy wrappers were removed with those features.
`integration.test.mjs` replaces assertions about private patch state with behavior checks through Pi's public interfaces.
It also checks native-renderer delegation, reload, branch selection, subagent isolation, and preservation of other extensions' proposed entries.
`expanded.test.mjs` checks the real built-in read, shell, and edit renderers, including their panel backgrounds.
