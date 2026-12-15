/**
 * Questionnaire Tool - Unified tool for asking single or multiple questions
 * Adapted from Pi 1.5.0's examples/extensions/questionnaire.ts (MIT, see LICENSE).
 *
 * Single question: simple options list
 * Multiple questions: tab bar navigation between questions
 */

import { type ExtensionAPI, getMarkdownTheme } from "@earendil-works/pi-coding-agent";
import {
	Container,
	Editor,
	type EditorTheme,
	Key,
	Markdown,
	matchesKey,
	Text,
	visibleWidth,
	wrapTextWithAnsi,
} from "@earendil-works/pi-tui";
import { Type } from "typebox";
import { headlessAgent, headlessQuestion } from "../hcom-headless/index.ts";

// Types
interface QuestionOption {
	value: string;
	label: string;
	description?: string;
}

type RenderOption = QuestionOption & { isOther?: boolean };

interface Question {
	id: string;
	label: string;
	prompt: string;
	options: QuestionOption[];
	allowOther: boolean;
}

interface Answer {
	id: string;
	value: string;
	label: string;
	wasCustom: boolean;
	index?: number;
	context?: string;
}

interface QuestionnaireResult {
	questions: Question[];
	answers: Answer[];
	cancelled: boolean;
}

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
});

function errorResult(
	message: string,
	questions: Question[] = [],
): { content: { type: "text"; text: string }[]; details: QuestionnaireResult } {
	return {
		content: [{ type: "text", text: message }],
		details: { questions, answers: [], cancelled: true },
	};
}

export default function questionnaire(pi: ExtensionAPI) {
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
		],
		parameters: QuestionnaireParams,
		executionMode: "sequential",

		async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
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
			const questions: Question[] = params.questions.map((q, i) => ({
				...q,
				label: q.label || `Q${i + 1}`,
				allowOther: q.allowOther !== false,
			}));

			const isMulti = questions.length > 1;
			const totalTabs = questions.length + 1; // questions + Submit

			const result = await ctx.ui.custom<QuestionnaireResult>((tui, theme, _kb, done) => {
				// State
				let currentTab = 0;
				let optionIndex = 0;
				let inputMode: "custom" | "context" | null = null;
				let inputQuestionId: string | null = null;
				let cachedWidth: number | undefined;
				let cachedLines: string[] | undefined;
				const answers = new Map<string, Answer>();
				const contextDrafts = new Map<string, Map<number, string>>();

				const editorTheme: EditorTheme = {
					borderColor: (s) => theme.fg("accent", s),
					selectList: {
						selectedPrefix: (t) => theme.fg("accent", t),
						selectedText: (t) => theme.fg("accent", t),
						description: (t) => theme.fg("muted", t),
						scrollInfo: (t) => theme.fg("dim", t),
						noMatch: (t) => theme.fg("warning", t),
					},
				};
				const editor = new Editor(tui, editorTheme);
				const markdownTheme = getMarkdownTheme();
				const prompts = questions.map(({ prompt }) =>
					new Markdown(prompt, 0, 0, markdownTheme, { color: (text) => theme.fg("text", text) }),
				);

				// Helpers
				function refresh() {
					cachedLines = undefined;
					tui.requestRender();
				}

				function submit(cancelled: boolean) {
					done({ questions, answers: Array.from(answers.values()), cancelled });
				}

				function currentQuestion(): Question | undefined {
					return questions[currentTab];
				}

				function currentOptions(): RenderOption[] {
					const q = currentQuestion();
					if (!q) return [];
					const opts: RenderOption[] = [...q.options];
					if (q.allowOther) {
						opts.push({ value: "__other__", label: "Type something.", isOther: true });
					}
					return opts;
				}

				function allAnswered(): boolean {
					return questions.every((q) => answers.has(q.id));
				}

				function selectTab(index: number) {
					currentTab = index;
					const q = currentQuestion();
					const answer = q && answers.get(q.id);
					optionIndex = answer?.wasCustom && q ? q.options.length : (answer?.index ?? 1) - 1;
					refresh();
				}

				function advanceAfterAnswer() {
					if (!isMulti) {
						submit(false);
						return;
					}
					selectTab(Math.min(currentTab + 1, questions.length));
				}

				function saveAnswer(questionId: string, value: string, label: string, wasCustom: boolean, index?: number, context?: string) {
					answers.set(questionId, { id: questionId, value, label, wasCustom, index, context: context?.trim() || undefined });
				}

				function contextFor(q: Question): string {
					return contextDrafts.get(q.id)?.get(optionIndex) ?? "";
				}

				function saveContextDraft(q: Question, text: string) {
					let drafts = contextDrafts.get(q.id);
					if (!drafts) {
						drafts = new Map();
						contextDrafts.set(q.id, drafts);
					}
					drafts.set(optionIndex, text);
				}

				function startInput(mode: "custom" | "context") {
					const q = currentQuestion();
					if (!q) return;
					inputMode = mode;
					inputQuestionId = q.id;
					const answer = answers.get(q.id);
					editor.setText(mode === "context" ? contextFor(q) : answer?.wasCustom ? answer.value : "");
					refresh();
				}

				editor.onSubmit = (value) => {
					const q = currentQuestion();
					if (!q || !inputQuestionId) return;
					if (inputMode === "context") {
						const option = q.options[optionIndex];
						saveContextDraft(q, value);
						saveAnswer(q.id, option.value, option.label, false, optionIndex + 1, value);
					} else {
						const trimmed = value.trim() || "(no response)";
						saveAnswer(q.id, trimmed, trimmed, true);
					}
					inputMode = null;
					inputQuestionId = null;
					editor.setText("");
					advanceAfterAnswer();
				};

				function handleInput(data: string) {
					// Input mode: route to editor
					if (inputMode) {
						const backFromContext = inputMode === "context" && (matchesKey(data, Key.tab) || matchesKey(data, Key.shift("tab")));
						if (matchesKey(data, Key.escape) || backFromContext) {
							const q = currentQuestion();
							if (inputMode === "context" && q) saveContextDraft(q, editor.getText());
							inputMode = null;
							inputQuestionId = null;
							editor.setText("");
							refresh();
							return;
						}
						editor.handleInput(data);
						refresh();
						return;
					}

					const q = currentQuestion();
					const opts = currentOptions();

					if (isMulti) {
						if (matchesKey(data, Key.right)) {
							selectTab((currentTab + 1) % totalTabs);
							return;
						}
						if (matchesKey(data, Key.left)) {
							selectTab((currentTab - 1 + totalTabs) % totalTabs);
							return;
						}
					}

					// Submit tab
					if (currentTab === questions.length) {
						if (matchesKey(data, Key.enter) && allAnswered()) {
							submit(false);
						} else if (matchesKey(data, Key.escape)) {
							submit(true);
						}
						return;
					}

					if (matchesKey(data, Key.tab) && q && opts[optionIndex]) {
						startInput(opts[optionIndex].isOther ? "custom" : "context");
						return;
					}

					// Option navigation
					if (matchesKey(data, Key.up)) {
						optionIndex = Math.max(0, optionIndex - 1);
						refresh();
						return;
					}
					if (matchesKey(data, Key.down)) {
						optionIndex = Math.min(opts.length - 1, optionIndex + 1);
						refresh();
						return;
					}

					// Select option
					if (matchesKey(data, Key.enter) && q) {
						const opt = opts[optionIndex];
						if (!opt) return;
						if (opt.isOther) {
							startInput("custom");
							return;
						}
						saveAnswer(q.id, opt.value, opt.label, false, optionIndex + 1, contextFor(q));
						advanceAfterAnswer();
						return;
					}

					// Cancel
					if (matchesKey(data, Key.escape)) {
						submit(true);
					}
				}

				function render(width: number): string[] {
					if (cachedLines && cachedWidth === width) return cachedLines;

					const lines: string[] = [];
					const renderWidth = Math.max(1, width);
					const q = currentQuestion();
					const opts = currentOptions();

					function addWrapped(text: string) {
						lines.push(...wrapTextWithAnsi(text, renderWidth));
					}

					function addWrappedWithPrefix(prefix: string, text: string) {
						const prefixWidth = visibleWidth(prefix);
						if (prefixWidth >= renderWidth) {
							addWrapped(prefix + text);
							return;
						}
						const wrapped = wrapTextWithAnsi(text, renderWidth - prefixWidth);
						const continuationPrefix = " ".repeat(prefixWidth);
						for (let i = 0; i < wrapped.length; i++) {
							lines.push(`${i === 0 ? prefix : continuationPrefix}${wrapped[i]}`);
						}
					}

					lines.push(theme.fg("accent", "-".repeat(renderWidth)));

					// Tab bar (multi-question only)
					if (isMulti) {
						const tabs: string[] = [];
						for (let i = 0; i < questions.length; i++) {
							const isActive = i === currentTab;
							const isAnswered = answers.has(questions[i].id);
							const lbl = questions[i].label;
							const box = isAnswered ? "[x]" : "[ ]";
							const color = isAnswered ? "success" : "muted";
							const text = ` ${box} ${lbl} `;
							const styled = isActive ? theme.bg("selectedBg", theme.fg("text", text)) : theme.fg(color, text);
							tabs.push(`${styled} `);
						}
						const canSubmit = allAnswered();
						const isSubmitTab = currentTab === questions.length;
						const submitText = " Submit ";
						const submitStyled = isSubmitTab
							? theme.bg("selectedBg", theme.fg("text", submitText))
							: theme.fg(canSubmit ? "success" : "dim", submitText);
						tabs.push(submitStyled);
						addWrappedWithPrefix(" ", tabs.join(""));
						lines.push("");
					}

					// Helper to render options list
					function renderOptions() {
						for (let i = 0; i < opts.length; i++) {
							const opt = opts[i];
							const selected = i === optionIndex;
							const isOther = opt.isOther === true;
							const prefix = selected ? theme.fg("accent", "> ") : "  ";
							const label = `${i + 1}. ${opt.label}${isOther && inputMode === "custom" ? " (editing)" : ""}`;
							const color = selected || (isOther && inputMode) ? "accent" : "text";

							addWrappedWithPrefix(prefix, theme.fg(color, label));
							if (opt.description) {
								addWrappedWithPrefix("     ", theme.fg("muted", opt.description));
							}
							if (selected && inputMode === "context") {
								const indent = renderWidth > 8 ? "     " : "";
								const labelPrefix = `${indent}${theme.fg("muted", "Context: ")}`;
								const inline = visibleWidth(labelPrefix) < renderWidth - 1;
								if (!inline) addWrappedWithPrefix(indent, theme.fg("muted", "Context:"));
								const inputPrefix = inline ? labelPrefix : indent;
								const prefixWidth = visibleWidth(inputPrefix);
								// Pi's Editor adds a border row before and after its text.
								const editorLines = editor.render(Math.max(1, renderWidth - prefixWidth)).slice(1, -1);
								for (let row = 0; row < editorLines.length; row++) {
									lines.push(`${row === 0 ? inputPrefix : " ".repeat(prefixWidth)}${editorLines[row]}`);
								}
							} else {
								const context = q && contextDrafts.get(q.id)?.get(i)?.trim();
								if (context) addWrappedWithPrefix("     ", theme.fg("muted", `Context: ${context}`));
							}
						}
					}

					const prompt = prompts[currentTab];
					if (prompt) {
						const indent = renderWidth > 2 ? " " : "";
						for (const line of prompt.render(renderWidth - indent.length)) {
							lines.push(indent + line);
						}
						lines.push("");
						renderOptions();
						if (inputMode === "custom") {
							lines.push("");
							addWrappedWithPrefix(" ", theme.fg("muted", "Your answer:"));
							for (const line of editor.render(Math.max(1, renderWidth - 2))) {
								lines.push(` ${line}`);
							}
							lines.push("");
							addWrappedWithPrefix(" ", theme.fg("dim", "Enter to submit | Esc to go back"));
						}
					} else {
						addWrappedWithPrefix(" ", theme.fg("accent", theme.bold("Ready to submit")));
						lines.push("");
						for (const question of questions) {
							const answer = answers.get(question.id);
							if (answer) {
								const prefix = answer.wasCustom ? "(wrote) " : "";
								const summary = `${theme.fg("muted", `${question.label}: `)}${theme.fg("text", prefix + answer.label)}`;
								addWrappedWithPrefix(" ", summary);
								if (answer.context) addWrappedWithPrefix("   ", theme.fg("muted", `Context: ${answer.context}`));
							}
						}
						lines.push("");
						if (allAnswered()) {
							addWrappedWithPrefix(" ", theme.fg("success", "Press Enter to submit"));
						} else {
							const missing = questions
								.filter((q) => !answers.has(q.id))
								.map((q) => q.label)
								.join(", ");
							addWrappedWithPrefix(" ", theme.fg("warning", `Unanswered: ${missing}`));
						}
					}

					lines.push("");
					if (inputMode === "context") {
						addWrappedWithPrefix(" ", theme.fg("dim", "Enter confirms choice + context | Tab/Esc go back | Shift+Enter adds a line"));
					} else if (!inputMode) {
						const help = isMulti
							? "Left/Right pages | Up/Down choice | Tab context | Enter confirm | Esc cancel"
							: "Up/Down choice | Tab context | Enter confirm | Esc cancel";
						addWrappedWithPrefix(" ", theme.fg("dim", help));
					}
					lines.push(theme.fg("accent", "-".repeat(renderWidth)));

					cachedWidth = width;
					cachedLines = lines;
					return lines;
				}

				return {
					render,
					invalidate: () => {
						cachedLines = undefined;
						for (const prompt of prompts) prompt.invalidate();
					},
					handleInput,
				};
			});

			if (result.cancelled) {
				return {
					content: [{ type: "text", text: "User cancelled the questionnaire" }],
					details: result,
				};
			}

			const answerLines = result.answers.map((a) => {
				const qLabel = questions.find((q) => q.id === a.id)?.label || a.id;
				const answer = a.wasCustom
					? `${qLabel}: user wrote: ${a.label}`
					: `${qLabel}: user selected: ${a.index}. ${a.label}`;
				return a.context ? `${answer}\nContext: ${a.context}` : answer;
			});

			return {
				content: [{ type: "text", text: answerLines.join("\n") }],
				details: result,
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
			if (details.cancelled) {
				return new Text(theme.fg("warning", "Cancelled"), 0, 0);
			}
			const pairs = new Container();
			const answers = new Map(details.answers.map((answer) => [answer.id, answer]));
			const padding = context?.outputPad ?? 1;
			const markdownTheme = getMarkdownTheme();
			for (const question of details.questions) {
				const answer = answers.get(question.id);
				if (!answer) continue;
				pairs.addChild(new Markdown(`**Question**\n\n${question.prompt}`, padding, 1, markdownTheme));
				const text = answer.context ? `${answer.label}\n\n${answer.context}` : answer.label;
				pairs.addChild(new Markdown(text, padding, 1, markdownTheme, {
					color: (line) => theme.fg("userMessageText", line),
					bgColor: (line) => theme.bg("userMessageBg", line),
				}, {
					preserveOrderedListMarkers: true,
					preserveBackslashEscapes: true,
				}));
			}
			return pairs;
		},
	});
}
