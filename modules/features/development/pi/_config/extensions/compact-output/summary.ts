import { shortToolName } from "./activity.js";
import { duration } from "./timing.js";

export const SUMMARY_ENTRY = "cc-tools-summary";

export interface Timings {
  thinkingMs: number;
  workedMs: number;
  /** Unix milliseconds when the turn settled; absent in entries from older versions. */
  endedAt?: number;
}

export class Summary {
  private readonly counts = {
    read: 0,
    search: 0,
    shell: 0,
    edit: 0,
    agents: 0,
  };
  private readonly other = new Map<string, number>();
  private readonly counted = new Set<string>();

  has(id: string): boolean {
    return this.counted.has(id);
  }

  count(id: string, name: string): void {
    if (!id || this.counted.has(id)) return;
    this.counted.add(id);
    switch (name) {
      case "read":
        this.counts.read++;
        break;
      case "grep":
      case "find":
      case "glob":
        this.counts.search++;
        break;
      case "bash":
      case "shell":
      case "powershell":
        this.counts.shell++;
        break;
      case "edit":
      case "write":
      case "apply_patch":
      case "multi_edit":
        this.counts.edit++;
        break;
      case "Agent":
      case "agent":
      case "task":
        this.counts.agents++;
        break;
      default: {
        const short = shortToolName(name);
        this.other.set(short, (this.other.get(short) ?? 0) + 1);
      }
    }
  }

  text(timings: Timings): string {
    const plural = (count: number, noun: string): string =>
      `${count} ${noun}${count === 1 ? "" : "s"}`;
    const phrases: string[] = [];
    const worked = duration(Math.max(1, Math.round(timings.workedMs / 1000)));
    if (timings.endedAt !== undefined) phrases.push(`Took ${worked}`);
    const thought = Math.round(timings.thinkingMs / 1000);
    if (thought >= 1)
      phrases.push(`${phrases.length ? "thought" : "Thought"} for ${duration(thought)}`);
    const { search, read, edit, shell, agents } = this.counts;
    if (search) phrases.push(`searched for ${plural(search, "pattern")}`);
    if (read) phrases.push(`read ${plural(read, "file")}`);
    if (edit) phrases.push(`edited ${plural(edit, "file")}`);
    if (shell) phrases.push(`ran ${plural(shell, "shell command")}`);
    if (agents) phrases.push(`spawned ${plural(agents, "agent")}`);
    const others = [...this.other];
    const only = others[0];
    if (others.length === 1 && only)
      phrases.push(`used ${plural(only[1], only[0])}`);
    else if (others.length > 1)
      phrases.push(
        `used ${others.map(([name, count]) => `${name} ×${count}`).join(", ")}`,
      );
    if (!phrases.length) phrases.push(`Worked for ${worked}`);
    return phrases.join(", ");
  }
}
