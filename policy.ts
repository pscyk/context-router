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

// Keep direct action requests on main unless the user explicitly selects side.
const preamble =
	/^(?:(?:hey|ok(?:ay)?|yes|yeah|please|actually|also|now|and|then|so|sure|go ahead and|(?:can|could|would|will) (?:you|we))[,!.?\s]+)*/i;
const actionVerbs = new Set([
	"add",
	"implement",
	"edit",
	"change",
	"modify",
	"make",
	"update",
	"fix",
	"patch",
	"write",
	"create",
	"delete",
	"remove",
	"install",
	"uninstall",
	"run",
	"build",
	"replace",
	"rename",
	"switch",
	"revert",
	"refactor",
	"deploy",
	"push",
	"commit",
	"merge",
	"test",
	"continue",
	"stop",
	"never",
]);
function requestsAction(message: string) {
	const request = message.replace(preamble, "").toLowerCase();
	return (
		actionVerbs.has(request.split(/\b/, 1)[0]) ||
		/^(?:do (?:it|that|not)|go ahead|keep going|don['’]?t)\b/.test(request)
	);
}

export function beforeModel(message: string, project: string): Decision | undefined {
	if (!project) return { route: "main", reason: "first project message" };
	if (message.length > 1200 || message.includes("```")) return { route: "main", reason: "long or code input" };
	if (containsCredential(message)) return { route: "main", reason: "possible credential" };
	if (requestsAction(message)) return { route: "main", reason: "action or constraint" };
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
