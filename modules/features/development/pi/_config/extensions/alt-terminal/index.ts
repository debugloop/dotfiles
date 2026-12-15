import { spawn, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { isKeyRelease, matchesKey } from "@earendil-works/pi-tui";
import { Type } from "typebox";

// Ctrl-Z switches between Pi and a program that keeps running in a background pseudo-terminal.
// The program is the newest one an agent opened with the alt_terminal tool, else a shell.
// Ctrl-Z in that program switches back to Pi. The next Ctrl-Z shows the same program again.
// When the program exits, the user returns to Pi; other programs, such as an idle shell, keep running.
const helper = fileURLToPath(new URL("./altterm.py", import.meta.url));
// Pi draws no cursor of its own with showHardwareCursor; this sets the terminal cursor to a steady beam.
const BEAM = "\x1b[6 q";
const DEFAULT_CURSOR = "\x1b[0 q";

type Slot = { name: string; socket: string; child: ChildProcess };

export default function (pi: ExtensionAPI) {
	const slots = new Set<Slot>();
	let counter = 0;
	let shuttingDown = false;

	function socketDir() {
		return process.env.XDG_RUNTIME_DIR || tmpdir();
	}

	function live() {
		return [...slots].findLast((slot) => existsSync(slot.socket));
	}

	async function start(name: string, command: string[], cwd: string): Promise<Slot> {
		const socket = join(socketDir(), `pi-alt-${process.pid}-${++counter}.sock`);
		const rows = String(process.stdout.rows || 24);
		const cols = String(process.stdout.columns || 80);
		const child = spawn("python3", [helper, "serve", socket, rows, cols, "--", ...command], {
			cwd,
			detached: true,
			// The helper reads the terminal's pixel dimensions before it creates the PTY.
			stdio: ["ignore", "inherit", "ignore"],
		});
		child.unref();
		const slot = { name, socket, child };
		slots.add(slot);
		child.once("exit", () => slots.delete(slot));
		child.once("error", () => slots.delete(slot));
		for (let i = 0; i < 100 && slots.has(slot) && !existsSync(socket); i++) {
			await new Promise((r) => setTimeout(r, 20));
		}
		if (shuttingDown || !existsSync(socket)) {
			if (slots.has(slot)) child.kill("SIGHUP");
			throw new Error(`${name} did not start`);
		}
		return slot;
	}

	let attached = false;

	// Spawn, not spawnSync: a blocked event loop would stop the agent while the user is away.
	async function attach(ctx: ExtensionContext, slot: Slot) {
		if (attached) return;
		attached = true;
		try {
			return await ctx.ui.custom<number | null>((tui, _theme, _keybindings, done) => {
				process.stdout.write(DEFAULT_CURSOR);
				tui.stop();
				const child = spawn("python3", [helper, "attach", slot.socket], { stdio: "inherit" });
				child.once("close", (code) => {
					if (!shuttingDown) {
						tui.start();
						process.stdout.write(BEAM);
						tui.requestRender(true);
					}
					done(code);
				});
				child.once("error", () => {});
				return { render: () => [], invalidate: () => {} };
			}, { overlay: true });
		} finally {
			attached = false;
		}
	}

	async function show(ctx: ExtensionContext, slot: Slot) {
		if (await attach(ctx, slot) === 1 && !shuttingDown) {
			ctx.ui.notify(`${slot.name} ended. Ctrl-Z now opens ${live()?.name ?? "a new shell"}.`, "info");
		}
	}

	async function toggle(ctx: ExtensionContext) {
		const slot = live() ?? (await start("shell", [process.env.SHELL || "/bin/sh"], ctx.cwd));
		await show(ctx, slot);
	}

	// Raw input, not registerShortcut: Pi gives extension shortcuts only to the main editor, so a
	// focused dialog such as a questionnaire would keep Ctrl-Z.
	let unsubscribe: (() => void) | undefined;
	pi.on("session_start", (_event, ctx) => {
		unsubscribe?.();
		unsubscribe = undefined;
		if (!ctx.hasUI) return;
		if (ctx.mode === "tui") process.stdout.write(BEAM);
		// The kitty keyboard protocol also reports the release of Ctrl-Z. The release of the Ctrl-Z
		// that detached the program arrives here and must not attach it again.
		unsubscribe = ctx.ui.onTerminalInput((data) => {
			if (attached || isKeyRelease(data) || !matchesKey(data, "ctrl+z")) return undefined;
			toggle(ctx).catch((error) => ctx.ui.notify(`Alt terminal: ${error instanceof Error ? error.message : error}`, "error"));
			return { consume: true };
		});
	});

	pi.registerTool({
		name: "alt_terminal",
		label: "Alt terminal",
		description:
			"Start an interactive program, for example diffbandit, in a terminal of this session and show it to the user. " +
			"Ctrl-Z switches between the program and Pi. When the program exits, the user returns to Pi. " +
			"With foreground false, the program starts hidden; tell the user to press Ctrl-Z.",
		parameters: Type.Object({
			name: Type.String({ description: "Short label, for example pr-42" }),
			command: Type.Array(Type.String(), { description: "Program and arguments, no shell" }),
			foreground: Type.Optional(Type.Boolean({ description: "Show the program at once. Default: true" })),
		}),
		async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
			if (!params.command.length) throw new Error("Give a program to run.");
			const slot = await start(params.name, params.command, ctx.cwd);
			const shown = params.foreground !== false && ctx.hasUI && !attached;
			if (shown) void show(ctx, slot);
			const where = shown ? "is in front of the user" : "runs hidden; the user opens it with Ctrl-Z";
			return {
				content: [{ type: "text", text: `${slot.name} ${where}. Ctrl-Z switches between it and Pi.` }],
				details: { name: slot.name },
			};
		},
	});

	pi.on("session_shutdown", (_event, ctx) => {
		shuttingDown = true;
		if (ctx.mode === "tui") process.stdout.write(DEFAULT_CURSOR);
		unsubscribe?.();
		unsubscribe = undefined;
		for (const slot of slots) slot.child.kill("SIGHUP");
	});
}
