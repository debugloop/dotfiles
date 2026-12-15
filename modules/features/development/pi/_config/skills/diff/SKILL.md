---
name: diff
description: Opens one window per diff target on the current niri workspace, each running diffbandit, or with "here" one diff in this Pi session's own terminal. A target is a pull request, a branch, a commit, a range, the working tree, or the staged changes, optionally limited to paths. Use on "/diff", or when the user wants to look at a PR, a branch, a commit or local changes in diffbandit.
---

# Diffs in diffbandit

```bash
bash scripts/open-diff.sh [--paths <path>...] <target>...
```

By default, open new windows. Show the diff in this session's own terminal instead only when the
user says "here" ("/diff here 42") or asks for it in this terminal, or when a task tells you to
show your own draft PR this way. That needs the `alt_terminal` tool and takes one target. Call
`alt_terminal` with the name `diff-<target>`, `foreground: false`, and the command
`["bash", "<this skill's directory>/scripts/open-diff.sh", "--here", "<target>"]`. The diff starts
hidden. Tell the user to press Ctrl-Z to switch to it; Ctrl-Z switches back, and quitting diffbandit
returns to Pi. Bring it to the front at once only when the user asks for that. There is no window id.

Run it with the sandbox off, from the repository or worktree the targets belong to. With no
target it opens the working tree. Paths apply to every target.

| Target | diffbandit gets |
|---|---|
| PR number or PR URL | the merge base with `origin/<base>`, against the head branch's worktree; without a worktree `origin/<base>...origin/<head>` |
| `wip` | no revision: the working tree, with its commit panel |
| `staged` | `--cached` |
| `a...b` or `a..b` | the range as given |
| a branch name | the merge base with `origin/main`, against the branch's worktree; without a worktree `origin/main...<branch>` |
| a commit | `show <commit>` |

- `A...B` compares B with its merge base with A, so it shows only B's side, also when A moved on.
  `A..B` compares the two tips and shows A's new commits in reverse. (In `git log` the operators
  mean something else: there `...` is both sides.)
- With a worktree, the right side is that working copy: the user can edit and leave comments for the
  agent in place, and uncommitted changes show too. Without one, the review is read-only.
- A stacked PR has its parent branch as base, so its window shows only its own commits.
- For `wip` and `staged`, run the script from the worktree whose changes the user means.
- `open-window` opens the windows unfocused on the workspace of this session's window, and the focus
  goes back to where it was. Never rename, create or reorder workspaces.

For windows, report the window id and diffbandit arguments per target in a table.

## Steer an open diff

To walk the user through a diff, move its window to a file and line without focusing it:

```bash
bash scripts/goto.sh <window-id> <path> [<line>] [--left]
```

- `<path>` is the repository path, or a unique suffix of it such as `query.go`. An ambiguous or
  unknown path fails and names the problem.
- The line is in the right (new) pane; `--left` uses the old side.
- It prints `ok <index> <path>`. It uses diffbandit internals through the window's nvim socket, so
  an `error:` after a diffbandit update means the script needs adapting, not that the file is gone.
