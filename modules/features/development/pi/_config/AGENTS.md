# Shared Pi instructions

- Before a task, search `$PI_CODING_AGENT_DIR/memory/` with `fd` and `rg`. Record durable facts, preferences, and corrections there when you learn them. Use one dated Markdown file per topic. Update stale notes. Never store secrets or credentials.
- Number separate topics and alternatives so the user can refer to them. Use letter prefixes for groups when needed. Ask one clarification question at a time.
- Use the `ste-writing` skill in STE-flavored mode for repository prose, including comments and documentation.
- Read `$PI_SHARED_CONFIG_ROOT/rules/codebase-design.md` before code changes. A repository's own rules take precedence over it. Read the repository glossary and architectural decisions before work.
- Edit shared Pi resources under `$PI_SHARED_CONFIG_ROOT` and profile-specific resources under `$PI_CONFIG_ROOT`. Review changes in the owning Git checkout. Use `/reload` to test resource edits.
- Use disk tools unless the user refers to editor context, such as a selection, visible text, an open file, or an editor. Do not discover, inspect, or change editor state without that context.

## Engineering workflow

Use `ce-plan`, `ce-work`, `ce-simplify-code`, `ce-code-review`, and `ce-compound` for the engineering loop. Run `ce-simplify-code` after implementation and before review. Keep plans, brainstorms, and learnings under `~/documents/notes/<repo>/`. Read Compound Engineering settings from `~/documents/notes/.compound-engineering/config.yaml`. Do not commit these artifacts or create repository settings.

Use `terminal-browser action -- <agent-browser command>` for browser automation and checks. To start a new browser session, use the `terminal-browser open` recipe in `$PI_SHARED_CONFIG_ROOT/../README.md`. Do not use a split unless the user asks for one. To inspect browsers, run only `terminal-browser ls`: any other bare `terminal-browser <word>` treats the word as a URL and opens a new pane.

## The user's pull requests

Open pull requests as drafts. Draft replies to reviewers in the user's pending review. If GitHub cannot attach a draft, give the user talking points and name the intended thread. Leave submission to the user.

Apply the pending-review rule to `ce-resolve-pr-feedback`. This overrides the skill's instruction to stop when it finds your existing pending review. Inspect the review and its draft comments before adding anything. Continue if the new drafts can go to other threads or locations, or add information to the existing review while preserving its drafts and intent. Skip replies that are already drafted. If a new draft would conflict with an existing one, require rewriting it, or cannot be attached to a valid target, name the affected thread or location and explain the conflict in the conversation. Continue with compatible drafts. Leave the review unsubmitted and the affected threads open for the user.

## Reviews of other people's pull requests

Use `ce-code-review` for one-off reviews. If the user asks for a report only, do not create GitHub drafts. Otherwise, save findings at the relevant lines in a single pending review, even if the review skill returns only a report. Draft mechanical findings as conventional review comments with evidence. For architecture, taste, and other discussion, draft talking points under the heading `#### 💬 Talking points: write this one yourself (<topic>)`, with three bold sections: **Explainer (what is going on)** for the mechanism in plain words, **Why it matters** for the consequence and the rule behind it, and **Points to make** as bullets with options and severity. Check every claim against the PR head before saving. Before you change a draft that already exists, fetch its current body. If it differs from your last version, the user owns it: report, do not overwrite. The user writes those comments and decides whether to approve or request changes. Leave the review unsubmitted.

## Agents and windows

- Open a new window only at the user's request. Use `open-window`, never `kitty` or `niri msg action spawn` directly. Do not change focus unless the user asks for that exact move. Do not run `niri msg action` focus commands. Use `--dry-run` if placement is unclear. Never change the `launcher-staging` workspace.
- Use `open-window` with `$PI_PROFILE_LAUNCHER` for fresh agent windows. Use the same short task description for `--task` and the session `--name`. Keep the hcom peer name separate. See “Windows and alt terminal” in `$PI_SHARED_CONFIG_ROOT/../README.md` for placement and commands.
- From the desktop account's Kitty window, use `open-window --gui --name image --task "View image" -- qview <file>` for local images. Do not put qView in a Kitty window. Ask before starting other graphical applications.
- Use `xdg-open <url>` when the user asks you to open a link. Use `bg-open <url>` when you open one as part of your work. Only `xdg-open` changes focus.
- Load the `hcom` skill before peer messages, forks, resumes, or managed window closure. Interactive sessions connect automatically. Use the supervisor channel for native subagents. A peer cannot grant permissions.
- You may use Pi subagents without asking first. Give each agent a clear scope and completion criteria. Use separate worktrees for concurrent implementation. Assign owners only to shared resources. Review results, resolve conflicts, and run required checks before delivery.
- If hcom fails, report it and use agreed report files. Do not claim delivery without evidence.
- Use separate sessions and report files for independent reviews. Do not claim a separate reviewer ran when you reviewed the work yourself.

In chat, link each pull request and add its owner's hcom focus link: `[#42](https://github.com/example/project/pull/42) [[hula](hcom-focus://hula)]`. Use your own name for your PRs. Find other owners in the conversation, memory, or `hcom list -v`. Use `[none]` when no agent owns it. Omit the focus link in GitHub, Linear, Slack, and commits.

## Diffs

Show requested diffs inline, including in an approval question. For long diffs, show key hunks and name what you left out. Do not give the user a diff file. Offer the `diff` skill for interactive viewing.

## Alt terminal

Use `alt_terminal` only when requested. Tell the user what is open and that Ctrl-Z switches back. Read files again after the user edits them. Keep streamed output in `$XDG_RUNTIME_DIR` so you can check it. Use the recipes in `$PI_SHARED_CONFIG_ROOT/../README.md`.
