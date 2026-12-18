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
	stripTerminalSequences,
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
	/** Question ids the call took back. Set only on a call that withdraws. */
	withdrawn?: string[];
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

/** A tab: a question page, or the send tab that closes a call with several questions. */
type Tab = { page: Page } | { send: Batch };

export interface FormEvents {
	/** The user left the panel with Escape or Left. Give the keys back to the prompt box. */
	onLeave(): void;
	/** The last open batch settled. Remove the panel. */
	onEmpty(): void;
}

export type FormTheme = Pick<Theme, "fg" | "bg" | "bold">;

/** The send tab that closes a call with several questions. */
const SEND = "✓";

export class QuestionForm implements Component, Focusable {
	/** True while the panel replaces the prompt box. The footer hints depend on it. */
	focused = false;
	private batches: Batch[] = [];
	private pages: Page[] = [];
	private tabs: Tab[] = [];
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
		const current = this.tabs[this.tab];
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
		this.rebuildTabs();
		if (current) this.tab = this.indexOf(current);
		else this.selectTab(0);
		this.refresh();
	}

	/**
	 * Lays out the tabs: each call with several questions becomes a group of its pages and a send
	 * tab; a call with one question is a single page, because its answer settles it.
	 */
	private rebuildTabs(): void {
		this.tabs = this.batches.flatMap((batch): Tab[] => {
			const pages = this.pages.filter((p) => p.batch === batch).map((page) => ({ page }));
			return batch.questions.length > 1 ? [...pages, { send: batch }] : pages;
		});
	}

	/** The index of a tab, matched by its page or its batch, since tabs are rebuilt. */
	private indexOf(tab: Tab): number {
		return this.tabs.findIndex((t) => ("page" in t && "page" in tab ? t.page === tab.page : "send" in t && "send" in tab && t.send === tab.send));
	}

	/** Cancels one batch, for example when its tool call is aborted. */
	cancel(batchId: string): void {
		const batch = this.batches.find((b) => b.id === batchId);
		if (batch) this.settle([batch], true);
	}

	/**
	 * Removes the open calls that ask any of these question ids, without an answer. Their settle
	 * callbacks do not run. Returns the withdrawn ids.
	 */
	withdraw(ids: string[]): string[] {
		const wanted = new Set(ids);
		const batches = this.batches.filter((b) => b.questions.some((q) => wanted.has(q.id)));
		if (batches.length) this.settle(batches, true, false);
		return batches.flatMap((b) => b.questions.map((q) => q.id));
	}

	/** Cancels every open batch. */
	cancelAll(): void {
		this.settle([...this.batches], true);
	}

	/** Open questions: one per page, answered or not, until their call settles. */
	get count(): number {
		return this.pages.length;
	}

	/** One dim line per question, shown below the prompt box while the user types: a reminder, not a call to act. */
	summary(width: number): string[] {
		return this.pages.map((p, i) => {
			const first = stripTerminalSequences(p.prompt.render(width).find((line) => line.trim() !== "") ?? "").trim();
			return this.theme.fg("dim", truncateToWidth(` ${i + 1}. ${p.question.label}: ${first}`, width));
		});
	}

	get isEmpty(): boolean {
		return this.batches.length === 0;
	}

	invalidate(): void {
		this.cachedLines = undefined;
		for (const page of this.pages) page.prompt.invalidate();
	}

	private get isMulti(): boolean {
		return this.tabs.length > 1;
	}

	private refresh(): void {
		this.cachedLines = undefined;
		this.tui.requestRender();
	}

	private settle(batches: Batch[], cancelled: boolean, notify = true): void {
		const current = this.tabs[this.tab];
		const done = new Set(batches);
		this.batches = this.batches.filter((b) => !done.has(b));
		const removed = this.pages.filter((p) => done.has(p.batch));
		this.pages = this.pages.filter((p) => !done.has(p.batch));
		for (const batch of batches) {
			const answers = cancelled
				? []
				: removed.flatMap((p) => (p.batch === batch && this.answers.get(p.key) ? [this.answers.get(p.key)!] : []));
			if (notify) batch.settle({ questions: batch.questions, answers, cancelled });
		}
		for (const page of removed) {
			this.answers.delete(page.key);
			this.contextDrafts.delete(page.key);
		}
		this.rebuildTabs();
		if (this.batches.length === 0) {
			this.events.onEmpty();
			return;
		}
		// Stay on the tab that was current, or on the tab that moved into its place.
		const kept = current ? this.indexOf(current) : -1;
		this.selectTab(kept >= 0 ? kept : Math.min(this.tab, this.tabs.length - 1));
	}

	private currentPage(): Page | undefined {
		const tab = this.tabs[this.tab];
		return tab && "page" in tab ? tab.page : undefined;
	}

	/** The call whose send tab is current, if any. */
	private currentSend(): Batch | undefined {
		const tab = this.tabs[this.tab];
		return tab && "send" in tab ? tab.send : undefined;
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
		this.selectTab(Math.min(this.tab + 1, this.tabs.length - 1));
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
			const batch = this.currentPage()?.batch ?? this.currentSend();
			if (batch) this.settle([batch], true);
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
			this.selectTab((this.tab + 1) % this.tabs.length);
			return;
		}

		const send = this.currentSend();
		if (send) {
			if (matchesKey(data, Key.enter) && this.batchAnswered(send)) this.settle([send], false);
			else if (matchesKey(data, Key.escape)) this.events.onLeave();
			return;
		}
		if (!page) return;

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

		// Calls with several questions sit in brackets and end in a send tab; single questions stand alone.
		if (this.isMulti) {
			const parts: string[] = [];
			const mark = (text: string, active: boolean, color: "success" | "muted" | "dim") =>
				active ? theme.bg("selectedBg", theme.fg("text", ` ${text} `)) : theme.fg(color, ` ${text} `);
			this.tabs.forEach((tab, i) => {
				const active = i === this.tab;
				if ("send" in tab) {
					parts.push(mark(SEND, active, this.batchAnswered(tab.send) ? "success" : "dim"), theme.fg("dim", ")"));
					return;
				}
				const grouped = tab.page.batch.questions.length > 1;
				if (grouped && tab.page.batch.questions[0] === tab.page.question) parts.push(theme.fg("dim", "("));
				parts.push(mark(tab.page.question.label, active, this.answers.has(tab.page.key) ? "success" : "muted"));
			});
			addWrappedWithPrefix(" ", parts.join(""));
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
			// The send tab lists its own call's answers. Enter sends them, Ctrl+C cancels this call only.
			const batch = this.currentSend();
			const missing: string[] = [];
			for (const p of this.pages) {
				if (p.batch !== batch) continue;
				const answer = this.answers.get(p.key);
				if (!answer) {
					missing.push(p.question.label);
					continue;
				}
				const prefix = answer.wasCustom ? "(wrote) " : "";
				addWrappedWithPrefix(" ", `${theme.fg("muted", `${p.question.label}: `)}${theme.fg("text", prefix + answer.label)}`);
				if (answer.context) addWrappedWithPrefix("   ", theme.fg("muted", `Context: ${answer.context}`));
			}
			if (missing.length) {
				lines.push("");
				addWrappedWithPrefix(" ", theme.fg("warning", `Unanswered: ${missing.join(", ")}`));
			}
		}

		this.cachedWidth = width;
		this.cachedLines = lines;
		return lines;
	}
}
