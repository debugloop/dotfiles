// Facts the board reads by itself: agent liveness from hcom and the draft flag of each pull request from GitHub.
// Both collectors take an injected exec, so tests can feed recorded command output.

export type Exec = (
	command: string,
	args: string[],
	options?: { timeout?: number },
) => Promise<{ code: number; stdout: string; stderr: string }>;

export interface AgentFact {
	/** hcom status: active, listening or blocked. */
	status: string;
	/** Start of the current state, in ms: the last idle event, or the first event of the running turn. */
	since?: number;
	/** hcom status context, such as `tool:bash`. */
	context: string;
	headless: boolean;
	/** The name without its hcom tag: `nara` for `mide-nara`. */
	baseName?: string;
	/** Live hcom agents that this agent launched. Native Pi subagents do not count. */
	children: number;
	/** Who launched the agent's current instance, and the id of that launch event. */
	launcher?: string;
	launchId?: number;
}

export interface HcomFacts {
	/** The supervisor's own hcom name, if this session has one. */
	self?: string;
	/** Live agents only. An agent hcom does not list has exited. */
	agents: Map<string, AgentFact>;
	/** Agents that messaged the supervisor in the message window, with their last message. */
	senders: Map<string, { id: number; at: number }>;
}

const TIMEOUT = 10_000;
const MESSAGE_WINDOW_MS = 24 * 3600_000;
const NAME = /^[A-Za-z0-9_-]+$/;
const IDLE = "json_extract(data,'$.status')='listening'";

interface HcomEvent {
	id: number;
	ts: string;
	type: string;
	instance: string;
	data: Record<string, unknown>;
}

function jsonLines(stdout: string): HcomEvent[] {
	const events: HcomEvent[] = [];
	for (const line of stdout.split("\n")) {
		if (!line.trim()) continue;
		try {
			const event = JSON.parse(line);
			if (typeof event?.id === "number") events.push(event);
		} catch {
			// hcom may print a notice line; skip it.
		}
	}
	return events.sort((a, b) => a.id - b.id);
}

function sqlList(names: Iterable<string>): string {
	return [...names].filter((name) => NAME.test(name)).map((name) => `'${name}'`).join(",") || "''";
}

/** Reads liveness, launches and messages to the supervisor from hcom. Returns undefined when hcom fails. */
export async function collectHcom(exec: Exec, sessionId: string, now: number): Promise<HcomFacts | undefined> {
	const list = await exec("hcom", ["list", "--json"], { timeout: TIMEOUT });
	if (list.code !== 0) return undefined;
	let instances: Array<{ name: string; base_name?: string; session_id?: string; status?: string; status_context?: string; headless?: boolean }>;
	try {
		instances = JSON.parse(list.stdout);
	} catch {
		return undefined;
	}
	const self = instances.find((instance) => instance.session_id === sessionId)?.name;
	const identity = self ? ["--name", self] : [];
	const alive = sqlList(instances.map((instance) => instance.name));
	const events = (args: string[]) => exec("hcom", ["events", "--full", ...args, ...identity], { timeout: TIMEOUT });
	const lastIdle = (instance: string) =>
		`coalesce((select max(l.id) from events l where l.type='status' and l.instance=${instance} and json_extract(l.data,'$.status')='listening'),0)`;

	const [idles, turns, launches, messages] = await Promise.all([
		events(["--last", "500", "--sql", `id in (select max(id) from events where type='status' and ${IDLE} group by instance) and instance in (${alive})`]),
		events([
			"--last",
			"500",
			"--sql",
			`id in (select min(e.id) from events e where e.type='status' and json_extract(e.data,'$.status')<>'listening' and e.id > ${lastIdle("e.instance")} group by e.instance) and instance in (${alive})`,
		]),
		events(["--last", "2000", "--type", "life", "--action", "ready", "--sql", `instance in (${alive})`]),
		self
			? events([
					"--last",
					"1000",
					"--type",
					"message",
					"--after",
					new Date(now - MESSAGE_WINDOW_MS).toISOString(),
					"--sql",
					`exists (select 1 from json_each(msg_delivered_to) where value='${self}')`,
				])
			: Promise.resolve({ code: 0, stdout: "", stderr: "" }),
	]);

	const idleSince = new Map<string, number>();
	for (const event of jsonLines(idles.stdout)) idleSince.set(event.instance, Date.parse(event.ts));
	const turnSince = new Map<string, number>();
	for (const event of jsonLines(turns.stdout)) turnSince.set(event.instance, Date.parse(event.ts));

	// The latest `ready` event of an agent names who launched its current instance.
	const launch = new Map<string, { by: string; id: number }>();
	for (const event of jsonLines(launches.stdout)) {
		const by = event.data.by;
		if (typeof by === "string") launch.set(event.instance, { by, id: event.id });
	}
	const children = new Map<string, number>();
	for (const [child, { by }] of launch) if (by !== child) children.set(by, (children.get(by) ?? 0) + 1);

	const senders = new Map<string, { id: number; at: number }>();
	for (const event of jsonLines(messages.stdout)) {
		const from = event.data.from;
		if (typeof from === "string" && from !== self && !from.startsWith("[")) {
			senders.set(from, { id: event.id, at: Date.parse(event.ts) });
		}
	}

	const agents = new Map<string, AgentFact>();
	for (const instance of instances) {
		const status = instance.status ?? "unknown";
		agents.set(instance.name, {
			status,
			since: status === "listening" ? idleSince.get(instance.name) : turnSince.get(instance.name),
			context: instance.status_context ?? "",
			headless: Boolean(instance.headless),
			...(instance.base_name ? { baseName: instance.base_name } : {}),
			children: children.get(instance.name) ?? 0,
			launcher: launch.get(instance.name)?.by,
			launchId: launch.get(instance.name)?.id,
		});
	}
	return { self, agents, senders };
}

/** Owner, repository and number of a GitHub pull request URL. */
export function parsePrUrl(url: string): { owner: string; repo: string; number: number } | undefined {
	const match = /^https:\/\/github\.com\/([\w.-]+)\/([\w.-]+)\/pull\/(\d+)/.exec(url);
	return match ? { owner: match[1], repo: match[2], number: Number(match[3]) } : undefined;
}

/** One GraphQL query for the draft flag of all pull requests, grouped by repository. */
export function prQuery(urls: string[]): { query: string; aliases: Map<string, string> } {
	const repos = new Map<string, { owner: string; repo: string; numbers: Set<number> }>();
	for (const url of urls) {
		const pr = parsePrUrl(url);
		if (!pr) continue;
		const key = `${pr.owner}/${pr.repo}`;
		if (!repos.has(key)) repos.set(key, { owner: pr.owner, repo: pr.repo, numbers: new Set() });
		repos.get(key)!.numbers.add(pr.number);
	}
	const aliases = new Map<string, string>();
	const parts = [...repos.values()].map((repo, i) => {
		const pulls = [...repo.numbers].map((number) => {
			aliases.set(`r${i}.p${number}`, `https://github.com/${repo.owner}/${repo.repo}/pull/${number}`);
			return `p${number}: pullRequest(number: ${number}) { isDraft }`;
		});
		return `r${i}: repository(owner: ${JSON.stringify(repo.owner)}, name: ${JSON.stringify(repo.repo)}) { ${pulls.join(" ")} }`;
	});
	return { query: `{ ${parts.join(" ")} }`, aliases };
}

/** Reads the draft flag of each pull request URL with one `gh` call. A missing entry means unknown. */
export async function collectDrafts(exec: Exec, urls: string[]): Promise<Map<string, boolean>> {
	const drafts = new Map<string, boolean>();
	const { query, aliases } = prQuery(urls);
	if (!aliases.size) return drafts;
	const result = await exec("gh", ["api", "graphql", "-f", `query=${query}`], { timeout: 30_000 });
	let data: Record<string, Record<string, { isDraft?: boolean } | null>> | undefined;
	try {
		data = JSON.parse(result.stdout).data;
	} catch {
		return drafts;
	}
	for (const [alias, url] of aliases) {
		const [repo, pull] = alias.split(".");
		const pr = data?.[repo]?.[pull];
		if (pr) drafts.set(url, Boolean(pr.isDraft));
	}
	return drafts;
}
