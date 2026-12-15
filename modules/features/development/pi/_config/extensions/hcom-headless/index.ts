import { fileURLToPath } from "node:url";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

export const PROMOTE_SCRIPT = fileURLToPath(new URL("../../skills/hcom/scripts/promote-to-window.sh", import.meta.url));

export interface HeadlessAgent {
  name: string;
  /** The hcom agent that launched this one; undefined when the user did. */
  launcher?: string;
}

type Env = Record<string, string | undefined>;
type Exec = (command: string, args: string[], options?: { timeout?: number }) => Promise<{ code: number; stdout: string; stderr: string }>;

/** hcom sets HCOM_BACKGROUND only for an agent it runs without a terminal window. */
export function headlessAgent(env: Env): HeadlessAgent | undefined {
  const name = env.HCOM_INSTANCE_NAME;
  if (env.HCOM_LAUNCHED !== "1" || !env.HCOM_BACKGROUND || !name) return undefined;
  const by = env.HCOM_LAUNCHED_BY;
  return by && by !== "user" && by !== name ? { name, launcher: by } : { name };
}

function promoteCommand(agent: HeadlessAgent): string {
  return `${PROMOTE_SCRIPT} --name ${agent.name}${agent.launcher ? ` --notify ${agent.launcher}` : ""}`;
}

export function headlessSection(agent: HeadlessAgent): string {
  const promote = `run \`${promoteCommand(agent)}\`, then end your turn at once without another tool call. The session reopens in a window on the user's screen, and your next instructions arrive there over hcom.`;
  if (agent.launcher) {
    return [
      `You run headless: the user cannot see this session. Agent ${agent.launcher} launched you.`,
      `Send questions, decisions and reports to ${agent.launcher} over hcom, for example \`hcom send @${agent.launcher} --intent request --name ${agent.name} -- '<question>'\`, and end your turn to wait for the answer.`,
      `Move into a window only when you critically need the user's attention, or when your brief or skill explicitly tells you to ask the user. Then ${promote}`,
      "questionnaire does not work while you are headless.",
    ].join("\n");
  }
  return [
    "You run headless: the user cannot see this session, and no agent launched you, so the user is your only contact.",
    `Whenever you need the user's input, ${promote}`,
    "questionnaire does this for you.",
  ].join("\n");
}

type ToolResult = { content: { type: "text"; text: string }[]; details: unknown };

/** questionnaire's answer while headless: route to the launcher, or schedule a promotion and end the turn. */
export async function headlessQuestion(agent: HeadlessAgent, exec: Exec, details: unknown): Promise<ToolResult> {
  const text = (value: string) => [{ type: "text" as const, text: value }];
  if (agent.launcher) {
    return {
      content: text(
        `Not asked: you run headless and the user cannot see this session. Send the question to ${agent.launcher} over hcom with --intent request and end your turn. ` +
          `Only if you critically need the user's attention, or your brief or skill explicitly tells you to ask the user, run \`${promoteCommand(agent)}\` and end your turn at once.`,
      ),
      details,
    };
  }
  const result = await exec(PROMOTE_SCRIPT, ["--name", agent.name], { timeout: 15000 });
  if (result.code !== 0) {
    return {
      content: text(`Not asked: you run headless, and moving into a window failed (${(result.stderr || result.stdout).trim()}). Report this in your final message.`),
      details,
    };
  }
  return {
    content: text(
      "Not asked yet: you ran headless, so this session moves into a window on the user's screen once your turn ends. End your turn now with one short line and call no other tool. Ask the question again when the window's message arrives.",
    ),
    details,
  };
}

export default function (pi: ExtensionAPI) {
  pi.on("before_agent_start", (event, ctx) => {
    const agent = ctx.hasUI ? headlessAgent(process.env) : undefined;
    if (agent && event.systemPromptOptions) event.systemPromptOptions.sections.hcom_headless = headlessSection(agent);
  });
}
