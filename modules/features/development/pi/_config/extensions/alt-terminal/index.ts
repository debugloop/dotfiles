import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Writable } from "node:stream";
import { fileURLToPath } from "node:url";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { isKeyRelease, matchesKey, type TUI } from "@earendil-works/pi-tui";
import { Type } from "typebox";

// Ctrl-Z switches between Pi and a program that keeps running in a background pseudo-terminal.
// The program is the newest one an agent opened with the alt_terminal tool, else a shell.
// Ctrl-Z in that program switches back to Pi. The next Ctrl-Z shows the same program again.
// When the program exits, the user returns to Pi; other programs, such as an idle shell, keep running.
const helper = fileURLToPath(new URL("./altterm.py", import.meta.url));
// Pi draws no cursor of its own with showHardwareCursor; this sets the terminal cursor to a steady beam.
const BEAM = "\x1b[6 q";
const DEFAULT_CURSOR = "\x1b[0 q";
// The program keeps the top rows. Below it the helper draws the prompt box's top rule, which carries
// the working status and badges, then the first two status bar lines: the name badge and the
// directory. It must match FOOTER_ROWS in altterm.py.
const FOOTER_ROWS = 3;
const STATUS_ROWS = 2;
// The working status spins, so the footer refreshes often enough to show it move.
const FOOTER_REFRESH_MS = 200;

type Slot = { name: string; socket: string; child: ChildProcess };
type Snapshot = { alternate: boolean; rows: number; cols: number; cursor: [number, number]; lines: string[]; exit?: number | null };
const PEEK_LINES = 60;

// Asks the running helper for its plain-text screen.
function peekLive(socket: string): Promise<Snapshot> {
	return new Promise((resolve, reject) => {
		const chunks: Buffer[] = [];
		const conn = connect(`${socket}.peek`);
		conn.setTimeout(2000, () => conn.destroy(new Error("no answer")));
		conn.on("data", (chunk) => chunks.push(chunk));
		conn.on("error", reject);
		conn.on("end", () => {
			try {
				resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")));
			} catch (error) {
				reject(error);
			}
		});
	});
}

// The helper writes the last screen to SOCKET.final when the program ends.
async function peek(socket: string): Promise<{ snapshot: Snapshot; running: boolean }> {
	try {
		return { snapshot: await peekLive(socket), running: true };
	} catch {
		for (let i = 0; i < 25 && !existsSync(`${socket}.final`); i++) await new Promise((r) => setTimeout(r, 20));
		return { snapshot: JSON.parse(readFileSync(`${socket}.final`, "utf8")), running: false };
	}
}

function describe(name: string, { snapshot, running }: { snapshot: Snapshot; running: boolean }, limit: number) {
	const state = running ? "running" : snapshot.exit == null ? "ended" : `ended with exit code ${snapshot.exit}`;
	const screen = snapshot.alternate ? "full-screen" : "normal screen with scrollback";
	const lines = snapshot.lines.slice(-limit);
	const cut = snapshot.lines.length - lines.length;
	return [
		`${name}: ${state}, ${screen}, ${snapshot.rows}x${snapshot.cols}, cursor at row ${snapshot.cursor[0]} column ${snapshot.cursor[1]}.`,
		cut > 0 ? `(${cut} earlier lines left out)` : "",
		"```",
		...lines,
		"```",
	].filter(Boolean).join("\n");
}

export default function (pi: ExtensionAPI) {
	const slots = new Set<Slot>();
	// Every program of this session, newest last, so the agent can read a screen after the program ended.
	const history: Slot[] = [];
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
		// The program starts at the size it gets once attached, above the footer.
		const total = process.stdout.rows || 24;
		const rows = String(total > FOOTER_ROWS + 1 ? total - FOOTER_ROWS : total);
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
		history.push(slot);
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

	// Pi mounts its containers in a fixed order, in both regular and fullscreen mode: ..., editor,
	// widgets below the editor, footer. The editor's first row is its top rule.
	function footerLines(tui: TUI): string[] {
		const [editor, , footer] = tui.children.slice(-3);
		const width = process.stdout.columns || 80;
		const rule = editor?.render(width)[0];
		const status = footer ? footer.render(width).slice(0, STATUS_ROWS) : [];
		return (rule === undefined ? status : [rule, ...status]).map((line) => line.replace(/[\0\n]/g, ""));
	}

	// Sends the footer while the program is attached, and again when it changes or the terminal resizes.
	function streamFooter(tui: TUI, pipe: Writable) {
		let last = "";
		const send = () => {
			const frame = footerLines(tui).join("\n");
			if (frame === last || pipe.destroyed) return;
			last = frame;
			pipe.write(`${frame}\0`);
		};
		pipe.on("error", () => {});
		send();
		const timer = setInterval(send, FOOTER_REFRESH_MS);
		const onResize = () => setTimeout(send, 50);
		process.stdout.on("resize", onResize);
		return () => {
			clearInterval(timer);
			process.stdout.off("resize", onResize);
			pipe.destroy();
		};
	}

	// Spawn, not spawnSync: a blocked event loop would stop the agent while the user is away.
	async function attach(ctx: ExtensionContext, slot: Slot) {
		if (attached) return;
		attached = true;
		try {
			return await ctx.ui.custom<number | null>((tui, _theme, _keybindings, done) => {
				process.stdout.write(DEFAULT_CURSOR);
				tui.stop();
				const child = spawn("python3", [helper, "attach", slot.socket, "3"], {
					stdio: ["inherit", "inherit", "inherit", "pipe"],
				});
				const stopFooter = streamFooter(tui, child.stdio[3] as Writable);
				child.once("close", (code) => {
					stopFooter();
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

	pi.registerTool({
		name: "alt_terminal_peek",
		label: "Alt terminal peek",
		description:
			"Read the screen of a program in the alt terminal as plain text, without colors: the program's " +
			"output and scrollback, or the current screen of a full-screen program. It also works after the program " +
			"ended, and for the shell the user opened with Ctrl-Z. It only reads; it sends no input.",
		parameters: Type.Object({
			name: Type.Optional(Type.String({ description: "Label of the program. Default: the newest one" })),
			lines: Type.Optional(Type.Number({ description: `Last lines to return. Default: ${PEEK_LINES}` })),
		}),
		async execute(_toolCallId, params) {
			const candidates = params.name ? history.filter((slot) => slot.name === params.name) : history;
			const slot = candidates.at(-1);
			if (!slot) {
				const names = [...new Set(history.map((s) => s.name))];
				throw new Error(names.length ? `No program named ${params.name}. Programs: ${names.join(", ")}.` : "No program ran in the alt terminal.");
			}
			const result = await peek(slot.socket).catch(() => undefined);
			if (!result) throw new Error(`${slot.name} left no screen to read.`);
			const limit = Math.max(1, Math.floor(params.lines ?? PEEK_LINES));
			return {
				content: [{ type: "text", text: describe(slot.name, result, limit) }],
				details: { name: slot.name, running: result.running },
			};
		},
	});

	pi.on("session_shutdown", (_event, ctx) => {
		shuttingDown = true;
		if (ctx.mode === "tui") process.stdout.write(DEFAULT_CURSOR);
		unsubscribe?.();
		unsubscribe = undefined;
		for (const slot of slots) slot.child.kill("SIGHUP");
		for (const slot of history) {
			for (const file of [slot.socket, `${slot.socket}.peek`, `${slot.socket}.final`]) rmSync(file, { force: true });
		}
	});
}
