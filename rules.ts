import { requestText } from "./policy.ts";
import type { ClassifierInput, Prediction, Route, RouteClassifier } from "./types.ts";

// Prefer main for mixed work. A test for a feature and a feature with tests
// have different lifetimes, even when both requests start with "implement".
const writeTest =
	/^(?:add|write|implement|create|generate) (?:an? |some )?(?:(?:small|simple|new|unit|regression|integration|smoke|e2e|end-to-end) )*tests?\b(?![- ](?:suite|framework|runner|harness|infrastructure|support|mode|environment|strategy))/;
const check =
	/^(?:test|check|verify|measure|benchmark|profile|inspect|investigate|trace|review|validate|reproduce|compare|find|search|show|list|print|diagnose|audit|examine|look at|run (?:the |our )?(?:tests?|lint|build|checks?|benchmarks?|(?:unit|integration|regression) (?:tests?|suite)|(?:npm|pnpm|yarn|bun) (?:run )?(?:test|lint)))\b/;
const change =
	/\b(?:fix|edit|modify|change|update|refactor|deploy|delete|remove|replace|rename|install|commit|push|merge|revert|switch|rewrite|apply|patch|ship|implement|add|make|create|write|build)\b/;
const question =
	/^(?:why|what|when|where|who|which|how|can|could|does|do|did|is|are|was|were|should|would|will|explain|tell me about)\b/;
const reference =
	/\b(?:i|you|we|our|my|it|here|this|that|these|those|above|earlier|again|project|repo|code|tests?|error|function|file|implementation|commit|diff|branch|bug|build|config|api)\b|[\x60/\\]/;

function routeFor({ task, message, project, previous }: ClassifierInput): Route {
	const text = requestText(message);
	if (task) {
		const oneOff = writeTest.exec(text) ?? check.exec(text);
		if (!oneOff || change.test(text.slice(oneOff[0].length))) return "main";
		return "side";
	}
	if (!question.test(text) || /\b(?:should we|let us|please|instead|must|need to)\b/.test(text)) return "main";
	if (reference.test(text) || text.split(/\s+/).length < 4) return "side";
	const context = new Set((project + " " + previous).toLowerCase().match(/[a-z0-9_]{4,}/g));
	const words = text.replace(question, "").match(/[a-z0-9_]{4,}/g) ?? [];
	if (words.some((word) => context.has(word))) return "side";
	return "fresh";
}

// These labels are deterministic. Their scores are not confidence estimates.
export class RulesClassifier implements RouteClassifier {
	async classify(input: ClassifierInput, signal?: AbortSignal): Promise<Prediction> {
		signal?.throwIfAborted();
		const start = performance.now();
		const route = routeFor(input);
		const probabilities = { main: 0, side: 0, fresh: 0 };
		probabilities[route] = 1;
		return { route, probabilities, ms: performance.now() - start };
	}

	close() {}
}
