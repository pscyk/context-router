import { chatRoute, taskRoute } from "./remote.ts";
import {
	isPrediction,
	routes,
	type ClassifierInput,
	type HttpConfig,
	type Prediction,
	type RouteClassifier,
} from "./types.ts";

function requestBody({ format, model }: HttpConfig, { task = false, message, project, previous }: ClassifierInput) {
	const state = task ? { message } : { message, project, previous };
	const route = task ? taskRoute : chatRoute;
	if (format === "jev") {
		return { model: model ?? "jev-latest", state, questions: { route } };
	}
	if (format === "openai") {
		const choices = Object.entries(route.criteria).map(([value, description]) => ({ value, description }));
		return {
			model: model ?? "gpt-6-luna",
			input: JSON.stringify(state),
			questions: [{ name: "route", type: "choice", instructions: route.instructions, choices }],
		};
	}
	return { ...state, task, routes: Object.keys(route.criteria), model };
}

function record(value: unknown): value is Record<string, unknown> {
	return !!value && typeof value === "object" && !Array.isArray(value);
}

function invalid(): never {
	throw new Error("HTTP classifier returned an invalid decision");
}

function choice(body: unknown, format: HttpConfig["format"]) {
	if (!record(body) || body.error != null) invalid();
	if (!format || format === "router") return { route: body.route, scores: body.probabilities };
	const { answers } = body;
	let answer: unknown;
	if (format === "openai") {
		if (!Array.isArray(answers) || answers.length !== 1) invalid();
		[answer] = answers;
	} else {
		if (!record(answers) || Object.keys(answers).length !== 1) invalid();
		answer = answers.route;
	}
	if (!record(answer) || answer.type !== "choice") invalid();
	if (typeof answer.confidence !== "number" || !(answer.confidence >= 0 && answer.confidence <= 1)) invalid();
	const { probabilities } = answer;
	if (format === "jev") {
		if (!record(probabilities)) invalid();
		return { route: answer.choice, scores: probabilities };
	}
	if (answer.name !== "route" || !Array.isArray(probabilities)) invalid();
	const scores = new Map<string, unknown>();
	for (const entry of probabilities) {
		if (!record(entry) || typeof entry.value !== "string" || scores.has(entry.value)) invalid();
		scores.set(entry.value, entry.probability);
	}
	return { route: answer.choice, scores: Object.fromEntries(scores) };
}

function prediction(body: unknown, format: HttpConfig["format"], task: boolean, ms: number): Prediction {
	const { route, scores } = choice(body, format);
	if (task && route === "fresh") invalid();
	// A label-only router already made the decision. One-hot encodes it for the
	// shared policy and does not represent a measured confidence.
	let probabilities;
	if (scores === undefined) {
		probabilities = Object.fromEntries(routes.map((key) => [key, Number(key === route)]));
	} else {
		if (!record(scores) || (task && Object.hasOwn(scores, "fresh") && scores.fresh !== 0)) invalid();
		// Native providers return exactly the choices we requested.
		const expectedCount = task ? 2 : 3;
		if (format && format !== "router" && Object.keys(scores).length !== expectedCount) invalid();
		probabilities = { fresh: 0, ...scores };
	}
	const value = { route, probabilities, ms };
	if (!isPrediction(value)) invalid();
	return value;
}

// Limit the decoded response even when the server streams or compresses it.
async function readDecision(response: Response): Promise<unknown> {
	const maxBytes = 64 * 1024;
	if (!response.ok || !response.body || Number(response.headers.get("content-length")) > maxBytes) {
		await response.body?.cancel();
		throw new Error();
	}
	const reader = response.body.getReader();
	const bytes = new Uint8Array(maxBytes);
	let offset = 0;
	for (;;) {
		const { done, value } = await reader.read();
		if (done) break;
		if (value.length > maxBytes - offset) {
			await reader.cancel();
			throw new Error();
		}
		bytes.set(value, offset);
		offset += value.length;
	}
	return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(0, offset)));
}

export class HttpClassifier implements RouteClassifier {
	private readonly config: HttpConfig;
	private readonly timeoutMs: number;
	private readonly lifetime = new AbortController();

	constructor(config: HttpConfig, timeoutMs: number) {
		this.config = config;
		this.timeoutMs = timeoutMs;
	}

	async classify(input: ClassifierInput, caller?: AbortSignal): Promise<Prediction> {
		caller?.throwIfAborted();
		if (this.lifetime.signal.aborted) throw new Error("HTTP classifier closed");
		const { task, message, project, previous } = input;
		if (!message.trim() || Buffer.byteLength(task ? message : message + project + previous) > 16_384) {
			throw new Error("Classifier input is empty or too large");
		}
		const { url, apiKeyEnv, format } = this.config;
		const headers: Record<string, string> = { "Content-Type": "application/json" };
		if (apiKeyEnv) {
			const key = Object.hasOwn(process.env, apiKeyEnv) ? process.env[apiKeyEnv]?.trim() : undefined;
			if (!key) throw new Error("HTTP classifier API key is missing");
			headers.Authorization = `Bearer ${key}`;
		}

		const start = performance.now();
		const timeout = AbortSignal.timeout(this.timeoutMs);
		const signal = AbortSignal.any([this.lifetime.signal, timeout, ...(caller ? [caller] : [])]);
		let body: unknown;
		try {
			const response = await fetch(url, {
				method: "POST",
				headers,
				body: JSON.stringify(requestBody(this.config, input)),
				redirect: "error",
				credentials: "omit",
				signal,
			});
			body = await readDecision(response);
			signal.throwIfAborted();
		} catch {
			// Never propagate the URL, provider output, credentials, or request text.
			caller?.throwIfAborted();
			if (this.lifetime.signal.aborted) throw new Error("HTTP classifier closed");
			if (timeout.aborted) throw new Error("HTTP classifier timed out");
			throw new Error("HTTP classification request failed");
		}
		return prediction(body, format, !!task, performance.now() - start);
	}

	close(): void {
		this.lifetime.abort();
	}
}
