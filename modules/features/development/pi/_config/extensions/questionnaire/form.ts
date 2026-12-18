/**
 * The question panel above the editor. It holds the open batches of all questionnaire calls,
 * one page per question, and settles each batch once the user answers or cancels it.
 */

import { getMarkdownTheme, type Theme } from "@earendil-works/pi-coding-agent";
import {
	type Component,
	Editor,
	type EditorTheme,
	type Focusable,
	Key,
	Markdown,
	matchesKey,
	truncateToWidth,
	type TUI,
	visibleWidth,
	wrapTextWithAnsi,
} from "@earendil-works/pi-tui";

export interface QuestionOption {
	value: string;
	label: string;
	description?: string;
}

type RenderOption = QuestionOption & { isOther?: boolean };

export interface Question {
	id: string;
	label: string;
	prompt: string;
	options: QuestionOption[];
	allowOther: boolean;
}

export interface Answer {
	id: string;
	value: string;
	label: string;
	wasCustom: boolean;
	index?: number;
	context?: string;
}

export interface QuestionnaireResult {
	questions: Question[];
	answers: Answer[];
	cancelled: boolean;
	/** The call returned before the answer. The answer arrives later as a message. */
	pending?: boolean;
}

/** The questions of one questionnaire call. settle runs once, with the answers or a cancellation. */
export interface Batch {
	id: string;
	questions: Question[];
	settle(result: QuestionnaireResult): void;
}

interface Page {
	batch: Batch;
	question: Question;
	key: string;
	prompt: Markdown;
}

export interface FormEvents {
	/** The user moved down out of the panel. Give focus back to the editor. */
	onLeave(): void;
	/** The last open batch settled. Remove the panel. */
	onEmpty(): void;
}

export type FormTheme = Pick<Theme, "fg" | "bg" | "bold">;

export class QuestionForm implements Component, Focusable {
	private hasFocus = false;
	private batches: Batch[] = [];
	private pages: Page[] = [];
	private tab = 0;
	private optionIndex = 0;
	private inputMode: "custom" | "context" | null = null;
	private cachedWidth: number | undefined;
	private cachedLines: string[] | undefined;
	private readonly answers = new Map<string, Answer>();
	private readonly contextDrafts = new Map<string, Map<number, string>>();
	private readonly editor: Editor;
	private readonly tui: TUI;
	private readonly theme: FormTheme;
	private readonly events: FormEvents;

	constructor(tui: TUI, theme: FormTheme, events: FormEvents) {
		this.tui = tui;
		this.theme = theme;
		this.events = events;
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
		this.editor = new Editor(tui, editorTheme);
		this.editor.onSubmit = (value) => this.submitEditor(value);
	}

	/** Adds a batch as new pages after the open ones. The current page stays selected. */
	add(batch: Batch): void {
		const current = this.pages[this.tab];
		const markdownTheme = getMarkdownTheme();
		this.batches.push(batch);
		for (const question of batch.questions) {
			this.pages.push({
				batch,
				question,
				key: `${batch.id}\u0000${question.id}`,
				prompt: new Markdown(question.prompt, 0, 0, markdownTheme, { color: (text) => this.theme.fg("text", text) }),
			});
		}
		if (current) this.tab = this.pages.indexOf(current);
		else this.selectTab(0);
		this.refresh();
	}

	/** Cancels one batch, for example when its tool call is aborted. */
	cancel(batchId: string): void {
		const batch = this.batches.find((b) => b.id === batchId);
		if (batch) this.settle([batch], true);
	}

	/** Cancels every open batch. */
	cancelAll(): void {
		this.settle([...this.batches], true);
	}

	/** Set by the TUI. The footer hint changes with focus. */
	get focused(): boolean {
		return this.hasFocus;
	}

	set focused(value: boolean) {
		if (value === this.hasFocus) return;
		this.hasFocus = value;
		this.cachedLines = undefined;
	}

	get isEmpty(): boolean {
		return this.batches.length === 0;
	}

	invalidate(): void {
		this.cachedLines = undefined;
		for (const page of this.pages) page.prompt.invalidate();
	}

	// Batches with more than one question wait for a review on the Submit page.
	private get hasSubmitPage(): boolean {
		return this.batches.some((b) => b.questions.length > 1);
	}

	private get isMulti(): boolean {
		return this.pages.length > 1 || this.hasSubmitPage;
	}

	private get totalTabs(): number {
		return this.pages.length + (this.hasSubmitPage ? 1 : 0);
	}

	private refresh(): void {
		this.cachedLines = undefined;
		this.tui.requestRender();
	}

	private settle(batches: Batch[], cancelled: boolean): void {
		const current = this.pages[this.tab];
		const done = new Set(batches);
		this.batches = this.batches.filter((b) => !done.has(b));
		const removed = this.pages.filter((p) => done.has(p.batch));
		this.pages = this.pages.filter((p) => !done.has(p.batch));
		for (const batch of batches) {
			const answers = cancelled
				? []
				: removed.flatMap((p) => (p.batch === batch && this.answers.get(p.key) ? [this.answers.get(p.key)!] : []));
			batch.settle({ questions: batch.questions, answers, cancelled });
		}
		for (const page of removed) {
			this.answers.delete(page.key);
			this.contextDrafts.delete(page.key);
		}
		if (this.batches.length === 0) {
			this.events.onEmpty();
			return;
		}
		// Stay on the page that was current, or on the page that moved into its place.
		const kept = current ? this.pages.indexOf(current) : -1;
		this.selectTab(kept >= 0 ? kept : Math.min(this.tab, this.totalTabs - 1));
	}

	private currentPage(): Page | undefined {
		return this.pages[this.tab];
	}

	private currentOptions(): RenderOption[] {
		const q = this.currentPage()?.question;
		if (!q) return [];
		const opts: RenderOption[] = [...q.options];
		if (q.allowOther) opts.push({ value: "__other__", label: "Type something.", isOther: true });
		return opts;
	}

	private batchAnswered(batch: Batch): boolean {
		return this.pages.every((p) => p.batch !== batch || this.answers.has(p.key));
	}

	private reviewBatches(): Batch[] {
		return this.batches.filter((b) => b.questions.length > 1);
	}

	private selectTab(index: number): void {
		this.tab = index;
		const page = this.currentPage();
		const answer = page && this.answers.get(page.key);
		this.optionIndex = answer?.wasCustom && page ? page.question.options.length : (answer?.index ?? 1) - 1;
		this.refresh();
	}

	private advanceAfterAnswer(page: Page): void {
		if (page.batch.questions.length === 1) {
			this.settle([page.batch], false);
			return;
		}
		this.selectTab(Math.min(this.tab + 1, this.totalTabs - 1));
	}

	private saveAnswer(page: Page, value: string, label: string, wasCustom: boolean, index?: number, context?: string): void {
		this.answers.set(page.key, {
			id: page.question.id,
			value,
			label,
			wasCustom,
			index,
			context: context?.trim() || undefined,
		});
	}

	private contextFor(page: Page): string {
		return this.contextDrafts.get(page.key)?.get(this.optionIndex) ?? "";
	}

	private saveContextDraft(page: Page, text: string): void {
		let drafts = this.contextDrafts.get(page.key);
		if (!drafts) {
			drafts = new Map();
			this.contextDrafts.set(page.key, drafts);
		}
		drafts.set(this.optionIndex, text);
	}

	private startInput(mode: "custom" | "context"): void {
		const page = this.currentPage();
		if (!page) return;
		this.inputMode = mode;
		const answer = this.answers.get(page.key);
		this.editor.setText(mode === "context" ? this.contextFor(page) : answer?.wasCustom ? answer.value : "");
		this.refresh();
	}

	private submitEditor(value: string): void {
		const page = this.currentPage();
		if (!page || !this.inputMode) return;
		if (this.inputMode === "context") {
			const option = page.question.options[this.optionIndex];
			this.saveContextDraft(page, value);
			this.saveAnswer(page, option.value, option.label, false, this.optionIndex + 1, value);
		} else {
			const trimmed = value.trim() || "(no response)";
			this.saveAnswer(page, trimmed, trimmed, true);
		}
		this.inputMode = null;
		this.editor.setText("");
		this.advanceAfterAnswer(page);
	}

	handleInput(data: string): void {
		// Ctrl+C clears a text field first, as in Pi's editor. Without text it cancels the current call.
		if (matchesKey(data, Key.ctrl("c"))) {
			if (this.inputMode && this.editor.getText() !== "") {
				this.editor.setText("");
				this.refresh();
				return;
			}
			this.inputMode = null;
			const page = this.currentPage();
			this.settle(page ? [page.batch] : this.reviewBatches(), true);
			return;
		}

		if (this.inputMode) {
			const backFromContext =
				this.inputMode === "context" && (matchesKey(data, Key.tab) || matchesKey(data, Key.shift("tab")));
			if (matchesKey(data, Key.escape) || backFromContext) {
				const page = this.currentPage();
				if (this.inputMode === "context" && page) this.saveContextDraft(page, this.editor.getText());
				this.inputMode = null;
				this.editor.setText("");
				this.refresh();
				return;
			}
			this.editor.handleInput(data);
			this.refresh();
			return;
		}

		const page = this.currentPage();
		const opts = this.currentOptions();

		// Left on the first page returns to the editor, the mirror of Left in the editor.
		if (matchesKey(data, Key.left)) {
			if (this.tab === 0) this.events.onLeave();
			else this.selectTab(this.tab - 1);
			return;
		}
		if (this.isMulti && matchesKey(data, Key.right)) {
			this.selectTab((this.tab + 1) % this.totalTabs);
			return;
		}

		if (!page) {
			// Submit page
			if (matchesKey(data, Key.enter)) {
				const ready = this.reviewBatches().filter((b) => this.batchAnswered(b));
				if (ready.length) this.settle(ready, false);
			} else if (matchesKey(data, Key.escape)) {
				this.events.onLeave();
			}
			return;
		}

		if (matchesKey(data, Key.tab) && opts[this.optionIndex]) {
			this.startInput(opts[this.optionIndex].isOther ? "custom" : "context");
			return;
		}

		if (matchesKey(data, Key.up)) {
			this.optionIndex = Math.max(0, this.optionIndex - 1);
			this.refresh();
			return;
		}
		if (matchesKey(data, Key.down)) {
			this.optionIndex = Math.min(opts.length - 1, this.optionIndex + 1);
			this.refresh();
			return;
		}

		if (matchesKey(data, Key.enter)) {
			const opt = opts[this.optionIndex];
			if (!opt) return;
			if (opt.isOther) {
				this.startInput("custom");
				return;
			}
			this.saveAnswer(page, opt.value, opt.label, false, this.optionIndex + 1, this.contextFor(page));
			this.advanceAfterAnswer(page);
			return;
		}

		// Escape leaves the panel. The questions stay open.
		if (matchesKey(data, Key.escape)) this.events.onLeave();
	}

	render(width: number): string[] {
		if (this.cachedLines && this.cachedWidth === width) return this.cachedLines;
		if (this.pages.length === 0) return [];

		const { theme, editor, inputMode } = this;
		const lines: string[] = [];
		const renderWidth = Math.max(1, width);

		// Without focus the panel shrinks to one line per question, so it does not crowd the screen.
		if (!this.focused) {
			for (const p of this.pages) {
				const first = p.prompt.render(renderWidth).find((line) => line.trim() !== "")?.trim() ?? "";
				const mark = this.answers.has(p.key) ? theme.fg("success", "[x]") : theme.fg("warning", "[?]");
				lines.push(truncateToWidth(` ${mark} ${theme.fg("accent", p.question.label)} ${first}`, renderWidth));
			}
			lines.push(truncateToWidth(theme.fg("dim", " Left in an empty editor answers"), renderWidth));
			this.cachedWidth = width;
			this.cachedLines = lines;
			return lines;
		}
		const page = this.currentPage();
		const opts = this.currentOptions();

		const addWrapped = (text: string) => lines.push(...wrapTextWithAnsi(text, renderWidth));
		const addWrappedWithPrefix = (prefix: string, text: string) => {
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
		};

		lines.push(theme.fg("accent", "-".repeat(renderWidth)));

		if (this.isMulti) {
			const tabs: string[] = [];
			for (let i = 0; i < this.pages.length; i++) {
				const isActive = i === this.tab;
				const isAnswered = this.answers.has(this.pages[i].key);
				const text = ` ${isAnswered ? "[x]" : "[ ]"} ${this.pages[i].question.label} `;
				const styled = isActive
					? theme.bg("selectedBg", theme.fg("text", text))
					: theme.fg(isAnswered ? "success" : "muted", text);
				tabs.push(`${styled} `);
			}
			if (this.hasSubmitPage) {
				const canSubmit = this.reviewBatches().some((b) => this.batchAnswered(b));
				const submitText = " Submit ";
				tabs.push(
					!page
						? theme.bg("selectedBg", theme.fg("text", submitText))
						: theme.fg(canSubmit ? "success" : "dim", submitText),
				);
			}
			addWrappedWithPrefix(" ", tabs.join(""));
			lines.push("");
		}

		// A text field below the selected choice: a label, then the editor text without its rules.
		const addField = (label: string) => {
			const indent = renderWidth > 8 ? "     " : "";
			const labelPrefix = `${indent}${theme.fg("muted", label)}`;
			const inline = visibleWidth(labelPrefix) < renderWidth - 1;
			if (!inline) addWrappedWithPrefix(indent, theme.fg("muted", label.trim()));
			const inputPrefix = inline ? labelPrefix : indent;
			const prefixWidth = visibleWidth(inputPrefix);
			// Pi's Editor adds a rule before and after its text.
			const editorLines = editor.render(Math.max(1, renderWidth - prefixWidth)).slice(1, -1);
			for (let row = 0; row < editorLines.length; row++) {
				lines.push(`${row === 0 ? inputPrefix : " ".repeat(prefixWidth)}${editorLines[row]}`);
			}
		};

		const renderOptions = () => {
			for (let i = 0; i < opts.length; i++) {
				const opt = opts[i];
				const selected = i === this.optionIndex;
				const isOther = opt.isOther === true;
				const prefix = selected ? theme.fg("accent", "> ") : "  ";
				const label = `${i + 1}. ${opt.label}`;
				const color = selected || (isOther && inputMode) ? "accent" : "text";

				addWrappedWithPrefix(prefix, theme.fg(color, label));
				if (opt.description) addWrappedWithPrefix("     ", theme.fg("muted", opt.description));
				if (selected && inputMode === "context") addField("Context: ");
				else if (isOther && inputMode === "custom") addField("Answer: ");
				else {
					const context = page && this.contextDrafts.get(page.key)?.get(i)?.trim();
					if (context) addWrappedWithPrefix("     ", theme.fg("muted", `Context: ${context}`));
				}
			}
		};

		if (page) {
			const indent = renderWidth > 2 ? " " : "";
			for (const line of page.prompt.render(renderWidth - indent.length)) lines.push(indent + line);
			lines.push("");
			renderOptions();
		} else {
			addWrappedWithPrefix(" ", theme.fg("accent", theme.bold("Ready to submit")));
			lines.push("");
			const missing: string[] = [];
			for (const p of this.pages) {
				if (p.batch.questions.length === 1) continue;
				const answer = this.answers.get(p.key);
				if (!answer) {
					missing.push(p.question.label);
					continue;
				}
				const prefix = answer.wasCustom ? "(wrote) " : "";
				addWrappedWithPrefix(" ", `${theme.fg("muted", `${p.question.label}: `)}${theme.fg("text", prefix + answer.label)}`);
				if (answer.context) addWrappedWithPrefix("   ", theme.fg("muted", `Context: ${answer.context}`));
			}
			lines.push("");
			if (missing.length === 0) addWrappedWithPrefix(" ", theme.fg("success", "Press Enter to submit"));
			else addWrappedWithPrefix(" ", theme.fg("warning", `Unanswered: ${missing.join(", ")}`));
		}

		lines.push("");
		if (inputMode === "custom") {
			addWrappedWithPrefix(" ", theme.fg("dim", "Enter submits | Esc goes back | Shift+Enter adds a line | Ctrl+C clears, then cancels"));
		} else if (inputMode === "context") {
			addWrappedWithPrefix(
				" ",
				theme.fg("dim", "Enter confirms choice + context | Tab/Esc go back | Shift+Enter adds a line | Ctrl+C clears, then cancels"),
			);
		} else if (!inputMode) {
			const help = this.isMulti
				? "Left/Right pages, Left at first: editor | Up/Down choice | Tab context | Enter confirm | Esc editor | Ctrl+C cancel"
				: "Up/Down choice | Tab context | Enter confirm | Left/Esc editor | Ctrl+C cancel";
			addWrappedWithPrefix(" ", theme.fg("dim", help));
		}
		lines.push(theme.fg("accent", "-".repeat(renderWidth)));

		this.cachedWidth = width;
		this.cachedLines = lines;
		return lines;
	}
}
