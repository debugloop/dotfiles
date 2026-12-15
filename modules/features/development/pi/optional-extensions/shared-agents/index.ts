import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

// The overlay's agent-directory AGENTS.md is the overlay file. Pi loads one AGENTS.md per
// directory, so the shared guidance would otherwise reach the model only if it followed a pointer.
// This adds the shared file as a context file ahead of the overlay file, which then takes precedence.

type ContextFile = { path: string; content: string };

/** The context files with the shared AGENTS.md first, unless Pi already loaded that file. */
export function withSharedAgents(files: ContextFile[], shared: ContextFile | undefined): ContextFile[] {
	if (!shared || files.some((file) => file.path === shared.path)) return files;
	return [shared, ...files];
}

function readShared(root: string | undefined): ContextFile | undefined {
	if (!root) return undefined;
	const path = join(root, "AGENTS.md");
	try {
		return { path, content: readFileSync(path, "utf8").trim() };
	} catch {
		return undefined;
	}
}

export default function (pi: ExtensionAPI) {
	pi.on("before_agent_start", (event) => {
		const options = event.systemPromptOptions;
		if (!options) return;
		// Read on every run, so an edit to the shared file applies without /reload, like the link it replaces.
		options.contextFiles = withSharedAgents(options.contextFiles, readShared(process.env.PI_SHARED_CONFIG_ROOT));
	});
}
