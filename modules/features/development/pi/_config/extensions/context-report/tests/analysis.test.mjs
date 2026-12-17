import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { analyzeContext, formatReport } from "../analysis.ts";

const root = process.env.PI_PACKAGE_ROOT;
if (!root) throw new Error("Set PI_PACKAGE_ROOT to the installed Pi package directory.");
const { buildSystemPrompt } = await import(pathToFileURL(join(root, "dist/core/system-prompt.js")).href);

const sourceInfo = (scope) => ({ path: "x", source: "local", scope, origin: "top-level" });
const options = {
  selectedTools: ["read", "bash"],
  toolSnippets: { read: "Read files", bash: "Run commands" },
  cwd: "/repo",
  contextFiles: [
    { path: "/home/u/.pi/agent/AGENTS.md", content: "Setup rules. ".repeat(200) },
    { path: "/repo/AGENTS.md", content: "Project rules & <tags>. ".repeat(400) },
  ],
  skills: [
    { name: "setup-skill", description: "Does setup things", filePath: "/s/SKILL.md", sourceInfo: sourceInfo("user"), disableModelInvocation: false },
    { name: "repo-skill", description: "Does <repo> things", filePath: "/r/SKILL.md", sourceInfo: sourceInfo("project"), disableModelInvocation: false },
    { name: "manual-only", description: "Hidden", filePath: "/h/SKILL.md", sourceInfo: sourceInfo("user"), disableModelInvocation: true },
  ],
  sections: { status: "Extension section" },
};

function inputs() {
  return {
    systemPrompt: buildSystemPrompt(options),
    contextFiles: options.contextFiles.map((file) => ({ ...file, scope: file.path.startsWith("/repo") ? "project" : "setup" })),
    skills: options.skills.map((skill) => ({
      ...skill,
      scope: skill.sourceInfo.scope === "project" ? "project" : "setup",
      hidden: skill.disableModelInvocation,
    })),
    sections: options.sections,
    appendSystemPrompt: "",
    tools: [{ name: "read", description: "Read files", parameters: { type: "object" }, source: "builtin", scope: "setup" }],
  };
}

test("prompt parts add up to Pi's rendered system prompt", () => {
  const prompt = buildSystemPrompt(options);
  const report = analyzeContext({ ...inputs(), tools: [] });
  const total = report.parts.reduce((sum, part) => sum + part.tokens, 0);
  // Each part rounds up on its own, so the sum may exceed the whole by one token per part.
  assert.ok(Math.abs(total - Math.ceil(prompt.length / 4)) <= report.parts.length, `${total} vs ${prompt.length / 4}`);
  const base = report.parts.find((part) => part.group === "Pi base prompt");
  assert.ok(base.tokens < Math.ceil(prompt.length / 4) / 2, "Templates must match Pi's rendering, or the base absorbs them");
});

test("the project part holds only project files and skills", () => {
  const report = analyzeContext(inputs());
  const project = report.parts.filter((part) => part.scope === "project").map((part) => part.label);
  assert.deepEqual(project.sort(), ["/repo/AGENTS.md", "repo-skill"]);
  assert.ok(report.project > report.setup / 2, "The project file is the largest part");
  assert.ok(!report.parts.some((part) => part.label === "manual-only"), "Skills hidden from the model cost nothing");
});

test("the report names totals and the measured first request", () => {
  const report = analyzeContext(inputs(), { firstRequest: 12345, current: 20000, contextWindow: 200000 });
  const text = formatReport(report, true).join("\n");
  assert.match(text, /setup \d/);
  assert.match(text, /first request 12\.3k/);
  assert.match(text, /P \/repo\/AGENTS\.md/);
  assert.match(text, /Tools: builtin/);
});

test("compact report shows all visible skills per scope in descending cost order", () => {
  const data = inputs();
  for (const scope of ["setup", "project"]) {
    for (const size of [2, 4, 1, 3]) {
      data.skills.push({
        name: `${scope}-${size}`,
        description: "x".repeat(size * 1000 + (scope === "project" ? 5000 : 0)),
        filePath: "/skill",
        scope,
        hidden: false,
      });
    }
  }
  const report = analyzeContext(data);
  const compact = formatReport(report, false).join("\n");
  const expanded = formatReport(report, true).join("\n");
  for (const scope of ["setup", "project"]) {
    assert.deepEqual(compact.match(new RegExp(`${scope}-[1-4]`, "g")), [4, 3, 2, 1].map((size) => `${scope}-${size}`));
    assert.ok(expanded.includes(`${scope}-1`));
  }
  assert.doesNotMatch(compact, /manual-only/);
  assert.match(compact, /Setup skills .*setup-1.*Project skills .*project-1/s);
});
