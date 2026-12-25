import { routes, type Prediction, type Route } from "./types.ts";
import { containsCredential, redactCredentials } from "./text.ts";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";

export type Decision = { route: Route; reason: string; prediction?: Prediction };
export type Exchange = {
	route: "side" | "fresh";
	question: string;
	answer: string;
	native?: { parent: string | null };
};
export const ENTRY = "pi-context-router.exchange.v1";

// The verb selects a classifier question, never the destination. Both
// "implement a feature" and "implement a test" need access to project tools.
const preamble =
	/^(?:(?:hey|ok(?:ay)?|yes|yeah|please|just|quickly|actually|also|now|and|then|so|sure|go ahead and|let['’]?s|i (?:need|want) you to|(?:can|could|would|will) (?:you|we|u))[,!.?\s]+)*/i;
const taskVerbs = new Set(
	`add implement edit change modify make update fix patch write create delete remove install uninstall
    run build replace rename switch revert refactor deploy push commit merge test cover exercise check verify
    measure benchmark profile inspect look investigate debug trace review validate reproduce compare find
    search show list print execute generate try diagnose audit examine follow`.split(/\s+/),
);

export function requestText(message: string) {
	return message.trim().replace(preamble, "").toLowerCase();
}

export function requestsAction(message: string) {
	const request = requestText(message);
	return taskVerbs.has(request.split(/\b/, 1)[0]);
}

// A standing rule, approval or prohibition belongs to the project even if
// it mentions tests. Do not hand a terse approval to a new side thread.
function projectDirective(message: string, task: boolean) {
	const request = requestText(message);
	if (/^(?:do|implement|apply|change|fix) (?:it|this|that)[.!? ]*$/i.test(request)) return true;
	if (/^(?:do not|go ahead|keep going|continue|stop|never|don['’]?t)\b/i.test(request)) return true;
	const ongoing =
		/\b(?:always|from now on|going forward|whenever|for (?:each|every)|throughout (?:this|the) (?:project|repo)|project[- ]wide)\b/i;
	return ongoing.test(request) && (task || !message.endsWith("?") || /^always\b/i.test(request));
}

export function beforeModel(
	message: string,
	project: string,
	task = requestsAction(message),
	seedMain = true,
): Decision | undefined {
	if (seedMain && !project && !task) return { route: "main", reason: "first project message" };
	if (message.length > 1200 || message.includes("```")) return { route: "main", reason: "long or code input" };
	if (containsCredential(message)) return { route: "main", reason: "possible credential" };
	if (projectDirective(message, task)) return { route: "main", reason: "project directive" };
}

export function decide(prediction: Prediction, minScore: number, minMargin: number): Decision {
	const { route, probabilities: p } = prediction;
	const margin = p[route] - Math.max(...routes.filter((k) => k !== route).map((k) => p[k]));
	if (route !== "main" && (p[route] < minScore || margin < minMargin)) {
		return { route: "main", reason: "close scores", prediction };
	}
	return { route, reason: "classifier", prediction };
}

// Only the visible user messages from the active branch inform the classifier.
// The first instruction anchors the project. The most recent tells us what changed.
export function projectText(ctx: Pick<ExtensionContext, "sessionManager">): string {
	const messages = ctx.sessionManager.buildSessionProjection().messages;
	let first = "";
	let latest = "";
	for (const msg of messages) {
		if (msg.role !== "user") continue;
		const text =
			typeof msg.content === "string"
				? msg.content
				: msg.content
						.filter((part) => part.type === "text")
						.map((part) => part.text)
						.join(" ");
		const prompt = text.trim();
		if (!prompt) continue;
		first ||= prompt;
		latest = prompt;
	}
	const excerpts = [first, latest].map((text) => redactCredentials(text).replace(/\s+/g, " ").slice(0, 270));
	return [...new Set(excerpts)].filter(Boolean).join(" ");
}

export function isExchange(data: unknown): data is Exchange {
	if (!data || typeof data !== "object") return false;
	const e = data as Exchange;
	return (e.route === "side" || e.route === "fresh") && typeof e.question === "string" && typeof e.answer === "string";
}

// Only consecutive side turns. Crossing a main turn, fresh chat or compaction
// closes the side conversation. No search across sessions or earlier branches.
export function recent(ctx: Pick<ExtensionContext, "sessionManager">): Exchange[] {
	const turns: Exchange[] = [];
	const branch = ctx.sessionManager.getBranch();
	for (let i = branch.length - 1; i >= 0 && turns.length < 3; i--) {
		const e = branch[i];
		if (e.type === "custom" && e.customType === ENTRY && isExchange(e.data)) {
			if (e.data.route === "fresh") break;
			turns.unshift(e.data);
			// A native exchange has its own branch entries and context edits. Jump
			// over exactly those entries to find a preceding side exchange.
			if (e.data.native) {
				const id = e.data.native.parent;
				if (!id) break;
				while (i > 0 && branch[i - 1].id !== id) i--;
			}
		} else if (
			e.type === "message" ||
			e.type === "compaction" ||
			e.type === "branch_summary" ||
			e.type === "context_edit"
		)
			break;
	}
	return turns;
}

export function previousReply(ctx: Pick<ExtensionContext, "sessionManager">): string {
	const reply = recent(ctx).at(-1)?.answer.trim();
	return reply ? redactCredentials(reply).slice(0, 320) : "-";
}
