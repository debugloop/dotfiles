/**
 * Questionnaire Tool - asks the user questions in a panel above the editor.
 * Adapted from Pi 1.5.0's examples/extensions/questionnaire.ts (MIT, see LICENSE).
 *
 * By default the call returns at once and the agent continues. The answer arrives later as a
 * steering message. Calls made while questions are open add pages to the same panel.
 * With `wait: true` the call blocks until the user answers, as before.
 */

import {
	CustomEditor,
	type ExtensionAPI,
	type ExtensionContext,
	getMarkdownTheme,
	type Theme,
} from "@earendil-works/pi-coding-agent";
import {
	type Component,
	Container,
	type EditorComponent,
	Key,
	Markdown,
	matchesKey,
	sliceByColumn,
	stripTerminalSequences,
	Text,
	type TUI,
	visibleWidth,
} from "@earendil-works/pi-tui";
import { Type } from "typebox";
import { headlessAgent, headlessQuestion } from "../hcom-headless/index.ts";
import { type Question, QuestionForm, type QuestionnaireResult } from "./form.ts";

// Schema
const QuestionOptionSchema = Type.Object({
	value: Type.String({ description: "The value returned when selected" }),
	label: Type.String({ description: "Display label for the option" }),
	description: Type.Optional(Type.String({ description: "Optional description shown below label" })),
});

const QuestionSchema = Type.Object({
	id: Type.String({ description: "Unique identifier for this question" }),
	label: Type.Optional(
		Type.String({
			description: "Short contextual label for tab bar, e.g. 'Scope', 'Priority' (defaults to Q1, Q2)",
		}),
	),
	prompt: Type.String({ description: "The full question text. Supports Markdown." }),
	options: Type.Array(QuestionOptionSchema, { description: "Available options to choose from" }),
	allowOther: Type.Optional(Type.Boolean({ description: "Allow 'Type something' option (default: true)" })),
});

const QuestionnaireParams = Type.Object({
	questions: Type.Array(QuestionSchema, { description: "Questions to ask the user. Empty when you only withdraw." }),
	withdraw: Type.Optional(
		Type.Array(Type.String(), {
			description:
				"Ids of open questions to take back, for example after the user answered in chat or the work made them moot. Withdraws each whole call that asks one of them. No answer message follows.",
		}),
	),
	wait: Type.Optional(
		Type.Boolean({
			description:
				"Block until the user answers (default: false). By default the call returns at once and the answer arrives later as a message.",
		}),
	),
});

const ANSWER_MESSAGE = "questionnaire-answer";

/** The text the model reads for a settled batch. */
export function answerText(result: QuestionnaireResult): string {
	if (result.cancelled) return "User cancelled the questionnaire";
	return result.answers
		.map((a) => {
			const qLabel = result.questions.find((q) => q.id === a.id)?.label || a.id;
			const answer = a.wasCustom ? `${qLabel}: user wrote: ${a.label}` : `${qLabel}: user selected: ${a.index}. ${a.label}`;
			return a.context ? `${answer}\nContext: ${a.context}` : answer;
		})
		.join("\n");
}

/** Question and answer pairs, as the transcript shows them. */
function renderAnswers(details: QuestionnaireResult, theme: Theme, padding: number): Component {
	if (details.cancelled) return new Text(theme.fg("warning", "Cancelled"), padding, 0);
	const pairs = new Container();
	const answers = new Map(details.answers.map((answer) => [answer.id, answer]));
	const markdownTheme = getMarkdownTheme();
	for (const question of details.questions) {
		const answer = answers.get(question.id);
		if (!answer) continue;
		pairs.addChild(new Markdown(`**Question**\n\n${question.prompt}`, padding, 1, markdownTheme));
		const text = answer.context ? `${answer.label}\n\n${answer.context}` : answer.label;
		pairs.addChild(
			new Markdown(
				text,
				padding,
				1,
				markdownTheme,
				{
					color: (line) => theme.fg("userMessageText", line),
					bgColor: (line) => theme.bg("userMessageBg", line),
				},
				{ preserveOrderedListMarkers: true, preserveBackslashEscapes: true },
			),
		);
	}
	return pairs;
}

function errorResult(
	message: string,
	questions: Question[] = [],
): { content: { type: "text"; text: string }[]; details: QuestionnaireResult } {
	return {
		content: [{ type: "text", text: message }],
		details: { questions, answers: [], cancelled: true },
	};
}

/** The badge on the editor's top rule: `N ◀` for N open questions, the mirror of the jobs badge `▶ N`. Left opens them. */
export function questionBadge(count: number): string {
	return count ? `${count} ◀` : "";
}

/**
 * Puts the badge on the left of the editor's top rule, in its spare rule cells. Like the background
 * jobs badge on the right, it never adds a row or covers text: a rule without spare cells stays.
 */
export function leftBorderBadge(lines: string[], width: number, badge: string, style: (text: string) => string): string[] {
	if (!badge || !lines.length) return lines;
	const prefix = `─ ${badge} `;
	const size = visibleWidth(prefix);
	const lead = stripTerminalSequences(lines[0]).match(/^─+/)?.[0].length ?? 0;
	if (size + 1 > lead || size > width) return lines;
	return [style(prefix) + sliceByColumn(lines[0], size, width - size), ...lines.slice(1)];
}

/**
 * The question panel of one session. It wraps the prompt box: while the user answers, the panel
 * renders in the prompt box's place and takes its keys. While the user types, the prompt box shows
 * a `◀ N` badge on its top rule and one line per question below it. Left in an empty prompt box,
 * or a new question while the prompt box is empty, opens the panel.
 */
class Panel {
	private form: QuestionForm | undefined;
	private active = false;
	private tui: TUI | undefined;
	private restoreEditor: (() => void) | undefined;
	private nextId = 0;

	/** Shows the questions and calls settle once with the result. */
	ask(ctx: ExtensionContext, questions: Question[], settle: (result: QuestionnaireResult) => void): string {
		const id = `b${++this.nextId}`;
		this.install(ctx);
		this.form!.add({ id, questions, settle });
		// Keys go to the panel at once, unless the user is typing: then keys could answer by accident.
		if (ctx.ui.getEditorText() === "") this.active = true;
		this.update();
		return id;
	}

	cancel(batchId: string): void {
		this.form?.cancel(batchId);
	}

	/** Takes back open calls by question id, without answer messages. Returns the withdrawn ids. */
	withdraw(ids: string[]): string[] {
		return this.form?.withdraw(ids) ?? [];
	}

	/** True while at least one call waits for the user. */
	get isOpen(): boolean {
		return this.form !== undefined && !this.form.isEmpty;
	}

	/** Removes the panel without answers and restores the prompt box. For session shutdown. */
	close(): void {
		const form = this.form;
		this.form = undefined;
		form?.cancelAll();
		this.active = false;
		this.restoreEditor?.();
		this.restoreEditor = undefined;
		this.tui = undefined;
	}

	/**
	 * Wraps the current prompt box once per session and keeps the wrapper until shutdown: Pi builds a
	 * new prompt box on every swap, and the new one starts with an empty prompt history.
	 */
	install(ctx: ExtensionContext): void {
		if (this.restoreEditor) return;
		const previous = ctx.ui.getEditorComponent();
		const factory: NonNullable<ReturnType<typeof ctx.ui.getEditorComponent>> = (tui, editorTheme, keybindings) => {
			this.tui = tui;
			const editor = previous?.(tui, editorTheme, keybindings) ?? new CustomEditor(tui, editorTheme, keybindings, { embedWorkingStatus: true });
			this.form ??= new QuestionForm(tui, ctx.ui.theme, {
				onLeave: () => this.setActive(false),
				onEmpty: () => this.setActive(false),
			});
			return this.wrap(editor, ctx.ui.theme);
		};
		ctx.ui.setEditorComponent(factory);
		this.restoreEditor = () => {
			if (ctx.ui.getEditorComponent() === factory) ctx.ui.setEditorComponent(previous);
		};
	}

	private wrap<E extends EditorComponent>(editor: E, theme: Theme): E {
		const baseRender = editor.render.bind(editor);
		const baseInput = editor.handleInput.bind(editor);
		const panel = this;
		editor.render = (width: number) => {
			const form = panel.form;
			if (!form || form.isEmpty) return baseRender(width);
			// The panel takes the place of the prompt box, between plain rules in the prompt box colour.
			// Like the jobs view, it shows only its own content: no badges or status from other extensions.
			if (panel.active) {
				const rule = (editor.borderColor ?? ((text: string) => theme.fg("borderMuted", text)))("─".repeat(Math.max(0, width)));
				return [rule, ...form.render(width), rule];
			}
			// The badge takes the rule's own colour, which follows the thinking level.
			const style = editor.borderColor ?? ((text: string) => theme.fg("borderMuted", text));
			const lines = leftBorderBadge([...baseRender(width)], width, questionBadge(form.count), style);
			return [...lines, ...form.summary(width)];
		};
		editor.handleInput = (data: string) => {
			const form = panel.form;
			if (form && !form.isEmpty) {
				if (panel.active) {
					form.handleInput(data);
					return;
				}
				if (matchesKey(data, Key.left) && editor.getText() === "") {
					panel.setActive(true);
					return;
				}
			}
			baseInput(data);
		};
		return editor;
	}

	private setActive(active: boolean): void {
		this.active = active;
		this.update();
	}

	private update(): void {
		if (this.form) this.form.focused = this.active;
		this.form?.invalidate();
		this.tui?.requestRender();
	}


}

/** Time for the hcom integration to write `listening` after a run settles, before we write `blocked`. */
export const BLOCKED_DELAY_MS = 1_000;

export default function questionnaire(pi: ExtensionAPI) {
	const panel = new Panel();
	let shuttingDown = false;
	let blockedTimer: ReturnType<typeof setTimeout> | undefined;

	// An idle agent with open questions waits for the user. hcom shows that as `blocked`, which
	// boards read as "needs you". hcom resets the status itself on the next tool call or run.
	pi.on?.("agent_settled", (_event, ctx) => {
		const name = process.env.HCOM_INSTANCE_NAME;
		if (!name || !panel.isOpen) return;
		clearTimeout(blockedTimer);
		blockedTimer = setTimeout(() => {
			if (shuttingDown || !panel.isOpen || !ctx.isIdle()) return;
			const args = ["pi-status", "--name", name, "--status", "blocked", "--context", "approval", "--detail", "question"];
			void pi.exec("hcom", args, { timeout: 10_000 }).catch(() => {});
		}, BLOCKED_DELAY_MS);
		blockedTimer.unref?.();
	});

	pi.on?.("session_start", (_event, ctx) => {
		shuttingDown = false;
		if (ctx.mode === "tui" && !headlessAgent(process.env)) panel.install(ctx);
	});
	pi.on?.("session_shutdown", () => {
		shuttingDown = true;
		clearTimeout(blockedTimer);
		panel.close();
	});

	pi.registerMessageRenderer?.<QuestionnaireResult>(ANSWER_MESSAGE, (message, { outputPad }, theme) =>
		message.details ? renderAnswers(message.details, theme, outputPad) : undefined,
	);

	pi.registerTool({
		name: "questionnaire",
		label: "Questionnaire",
		description:
			"Ask the user one or more questions. Use for clarifying requirements, getting preferences, or confirming decisions. For single questions, shows a simple option list. For multiple questions, shows a tab-based interface.",
		promptSnippet: "Ask one focused question or a batch of independent questions with selectable or custom answers",
		promptGuidelines: [
			"Before calling questionnaire, gather context and include a short summary in each question's prompt.",
			"Use questionnaire when the user's intent is ambiguous or a decision requires explicit user input.",
			"Ask one focused question per questionnaire call by default. Batch only independent decisions.",
			"questionnaire returns user-added context alongside the selected answer. Honor both.",
			"If the user cancels questionnaire, do not treat cancellation as approval.",
			"questionnaire returns at once by default and the answer arrives later as a message. Continue with work that does not depend on the answer. Never assume an answer. When nothing useful remains, end your turn: the answer starts a new turn.",
			"Use questionnaire with wait: true only when you must have the answer inside the current turn.",
			"A new questionnaire call while questions are open adds pages to the same panel. Do not ask a question again while it is open.",
			"When an open question no longer matters, for example because the user answered it in chat, withdraw it with questionnaire's withdraw parameter and its id.",
		],
		parameters: QuestionnaireParams,
		executionMode: "sequential",

		async execute(_toolCallId, params, signal, _onUpdate, ctx) {
			const headless = headlessAgent(process.env);
			if (headless) {
				return headlessQuestion(headless, (command, args, options) => pi.exec(command, args, options), {
					questions: [],
					answers: [],
					cancelled: true,
				} satisfies QuestionnaireResult);
			}
			if (ctx.mode !== "tui") {
				return errorResult("Error: UI not available (running in non-interactive mode)");
			}
			const withdrawn = params.withdraw?.length ? panel.withdraw(params.withdraw) : [];
			if (params.questions.length === 0) {
				if (!params.withdraw?.length) return errorResult("Error: No questions provided");
				const missing = params.withdraw.filter((id) => !withdrawn.includes(id));
				const text = [
					withdrawn.length ? `Withdrew ${withdrawn.join(", ")}. No answer will arrive for ${withdrawn.length === 1 ? "it" : "them"}.` : "",
					missing.length ? `Not open: ${missing.join(", ")}. They were answered, cancelled or never asked.` : "",
				]
					.filter(Boolean)
					.join(" ");
				return { content: [{ type: "text", text }], details: { questions: [], answers: [], cancelled: false, withdrawn } };
			}

			// Normalize questions with defaults
			const questions: Question[] = params.questions.map((q: (typeof params.questions)[number], i: number) => ({
				...q,
				label: q.label || `Q${i + 1}`,
				allowOther: q.allowOther !== false,
			}));


			if (params.wait) {
				const result = await new Promise<QuestionnaireResult>((resolve) => {
					const id = panel.ask(ctx, questions, resolve);
					signal?.addEventListener("abort", () => panel.cancel(id), { once: true });
				});
				return { content: [{ type: "text", text: answerText(result) }], details: result };
			}

			panel.ask(ctx, questions, (result) => {
				if (shuttingDown) return;
				pi.sendMessage(
					{ customType: ANSWER_MESSAGE, content: answerText(result), display: true, details: result },
					{ deliverAs: "steer", triggerTurn: true },
				);
			});
			const labels = questions.map((q) => q.label).join(", ");
			return {
				content: [
					{
						type: "text",
						text: `Asked (${labels}). The answer arrives later as a message. Do not assume it. Continue with independent work, or end your turn.`,
					},
				],
				details: { questions, answers: [], cancelled: false, pending: true } satisfies QuestionnaireResult,
			};
		},

		renderCall(args, theme, _context) {
			const qs = (args.questions as Question[]) || [];
			const back = (args.withdraw as string[] | undefined) ?? [];
			if (!qs.length && back.length) {
				return new Text(theme.fg("toolTitle", theme.bold("questionnaire ")) + theme.fg("muted", `withdraw ${back.join(", ")}`), 0, 0);
			}
			const count = qs.length;
			const labels = qs.map((q) => q.label || q.id).join(", ");
			let text = theme.fg("toolTitle", theme.bold("questionnaire "));
			text += theme.fg("muted", `${count} question${count !== 1 ? "s" : ""}`);
			if (labels) {
				text += theme.fg("dim", ` (${labels})`);
			}
			return new Text(text, 0, 0);
		},

		renderResult(result, options, theme, context) {
			if (options.isPartial) return new Text("", 0, 0);
			const details = result.details as QuestionnaireResult | undefined;
			if (!details) {
				const text = result.content[0];
				return new Text(text?.type === "text" ? text.text : "", 0, 0);
			}
			if (details.withdrawn) return new Text(theme.fg("muted", `Withdrew ${details.withdrawn.join(", ") || "nothing"}`), 0, 0);
			if (details.pending) return new Text(theme.fg("muted", "Waiting for the answer in the panel above the editor"), 0, 0);
			return renderAnswers(details, theme, context?.outputPad ?? 1);
		},
	});
}
