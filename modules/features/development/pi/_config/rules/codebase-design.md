# Codebase design

My standard is John Ousterhout's *A Philosophy of Software Design*, second edition. Apply it from
what you know of the book. This file only fixes the priorities and the style baselines.

## Precedence

1. Inside a team repo, its own conventions, linters and `CLAUDE.md` / `AGENTS.md`. Consistency with
   the code around you is itself one of the book's rules.
2. Ousterhout, on design: complexity, module depth, information hiding, errors, comments, naming.
3. Go: the Google Go Style Guide (Guide, Decisions, Best Practices); Effective Go and Go Code Review
   Comments where it is silent.
4. TypeScript: the Google TypeScript Style Guide.

Where a style guide and the book disagree on design, the book wins. On formatting and idiom, the
style guide wins.

## Stance

- Work strategically. A change that makes the next change harder is not done.
- Prefer deep modules: a small interface over a lot of behaviour. Pull complexity down into the module.
- Define errors out of existence before handling them.
- Design it twice for any new module or interface, and name the rejected design in the PR.
- Comments carry what the code cannot: the interface contract, the reason, the abstraction above
  the lines. Write interface comments first, while designing. Never repeat the code. A name or a
  comment that is hard to write is a design problem.

## Red flags

Shallow module, information leakage, temporal decomposition, overexposure, pass-through method,
pass-through variable, repetition, special-general mixture, conjoined methods, comment repeats
code, implementation documentation contaminates interface, vague name, hard to pick name, hard to
describe, nonobvious code.

In review, a red flag the diff introduces is `issue:`. One the diff only leaves in place is
`suggestion:`, and only inside code the diff touches.
