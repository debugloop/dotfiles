/**
 * Questionnaire Tool - asks the user questions in a panel above the editor.
 * Adapted from Pi 1.5.0's examples/extensions/questionnaire.ts (MIT, see LICENSE).
 *
 * By default the call returns at once and the agent continues. The answer arrives later as a
 * steering message. Calls made while questions are open add pages to the same panel.
 * With `wait: true` the call blocks until the user answers, as before.
 */

import { type ExtensionAPI, type ExtensionContext, getMarkdownTheme, type Theme } from "@earendil-works/pi-coding-agent";
import { type Component, Container, isKeyRelease, Key, Markdown, matchesKey, Text, type TUI } from "@earendil-works/pi-tui";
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
	questions: Type.Array(QuestionSchema, { description: "Questions to ask the user" }),
	wait: Type.Optional(
		Type.Boolean({
			description:
				"Block until the user answers (default: false). By default the call returns at once and the answer arrives later as a message.",
		}),
	),
});

const ANSWER_MESSAGE = "questionnaire-answer";
const WIDGET = "questionnaire";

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

/** The focused component. Pi's TUI class has this method, but its public TUI interface does not declare it. */
function focusedComponent(tui: TUI): Component | null | undefined {
	return (tui as TUI & { getFocusedComponent?(): Component | null }).getFocusedComponent?.();
}

/**
 * The question panel of one session: creates it on the first open batch, moves keyboard focus
 * between it and the editor, and removes it when the last batch settles.
 */
class Panel {
	private form: QuestionForm | undefined;
	private tui: TUI | undefined;
	private returnFocus: Component | null = null;
	private unsubscribe: (() => void) | undefined;
	private nextId = 0;

	/**
	 * Shows the questions and calls settle once with the result. The panel takes focus, unless the
	 * user is typing in the editor: then keys could answer by accident, and Left enters the panel later.
	 */
	ask(ctx: ExtensionContext, questions: Question[], settle: (result: QuestionnaireResult) => void): string {
		const id = `b${++this.nextId}`;
		if (!this.form) this.open(ctx);
		this.form!.add({ id, questions, settle });
		if (ctx.ui.getEditorText() === "") this.enter();
		return id;
	}

	cancel(batchId: string): void {
		this.form?.cancel(batchId);
	}

	/** Removes the panel without answers. For session shutdown. */
	close(ctx: ExtensionContext | undefined): void {
		const form = this.form;
		this.form = undefined;
		form?.cancelAll();
		this.teardown(ctx);
	}

	private open(ctx: ExtensionContext): void {
		// Pi calls the widget factory at once, so this.form exists when setWidget returns.
		ctx.ui.setWidget(WIDGET, (tui, theme) => {
			this.tui = tui;
			this.form = new QuestionForm(tui, theme, {
				onLeave: () => this.leave(),
				onEmpty: () => {
					this.form = undefined;
					this.teardown(ctx);
				},
			});
			return this.form;
		});
		// Left in an empty editor moves into the panel: the editor has no use for it there.
		// Raw input, because Pi gives extension shortcuts only to the editor.
		this.unsubscribe = ctx.ui.onTerminalInput((data) => {
			if (!this.form || !this.tui || isKeyRelease(data) || !matchesKey(data, Key.left)) return undefined;
			const focused = focusedComponent(this.tui);
			if (focused === this.form || ctx.ui.getEditorText() !== "") return undefined;
			if (!focused || typeof (focused as { getText?: unknown }).getText !== "function") return undefined;
			this.enter();
			return { consume: true };
		});
	}

	private enter(): void {
		if (!this.form || !this.tui) return;
		const focused = focusedComponent(this.tui);
		if (focused === this.form) return;
		this.returnFocus = focused ?? null;
		this.tui.setFocus(this.form);
		this.tui.requestRender();
	}

	private leave(): void {
		if (!this.tui) return;
		this.tui.setFocus(this.returnFocus);
		this.returnFocus = null;
		this.tui.requestRender();
	}

	private teardown(ctx: ExtensionContext | undefined): void {
		if (this.tui && this.returnFocus) this.leave();
		this.unsubscribe?.();
		this.unsubscribe = undefined;
		this.tui = undefined;
		ctx?.ui.setWidget(WIDGET, undefined);
	}
}

export default function questionnaire(pi: ExtensionAPI) {
	const panel = new Panel();
	let shuttingDown = false;
	let lastCtx: ExtensionContext | undefined;

	pi.on?.("session_start", () => {
		shuttingDown = false;
	});
	pi.on?.("session_shutdown", () => {
		shuttingDown = true;
		panel.close(lastCtx);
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
			if (params.questions.length === 0) {
				return errorResult("Error: No questions provided");
			}

			// Normalize questions with defaults
			const questions: Question[] = params.questions.map((q: (typeof params.questions)[number], i: number) => ({
				...q,
				label: q.label || `Q${i + 1}`,
				allowOther: q.allowOther !== false,
			}));

			lastCtx = ctx;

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
			if (details.pending) return new Text(theme.fg("muted", "Waiting for the answer in the panel above the editor"), 0, 0);
			return renderAnswers(details, theme, context?.outputPad ?? 1);
		},
	});
}
