import assert from "node:assert/strict";
import { test } from "node:test";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { RemoteClassifier } from "../remote.ts";

type Registry = ExtensionContext["modelRegistry"];
const config = { provider: "typesafe", model: "jev-latest", timeoutMs: 2000 };
const input = { project: "Build a client", previous: "Use backoff.", message: "What does that mean?" };
const probabilities = { main: 0.1, side: 0.85, fresh: 0.05 };
const route = { type: "choice", choice: "side", probabilities, confidence: 0.75 };
const success = { stopReason: "stop", answers: { route } };

function mockRegistry(reply: () => unknown = () => success) {
	const lookups: unknown[][] = [];
	const requests: Parameters<Registry["classify"]>[] = [];
	const model = { type: "classifier" };
	const registry = {
		findOfType(...args: unknown[]) {
			lookups.push(args);
			return model;
		},
		async classify(...args: (typeof requests)[number]) {
			requests.push(args);
			return reply();
		},
	} as unknown as Registry;
	return { registry, lookups, requests, model };
}

test("Pi resolves the configured classifier and receives only the three routing fields", async () => {
	for (const [provider, model] of [
		["typesafe", "jev-latest"],
		["openai", "gpt-6-luna"],
		["custom", "model"],
	]) {
		const mock = mockRegistry();
		const classifier = new RemoteClassifier({ ...config, provider, model }, mock.registry);
		const payload = { ...input, extra: "not for the classifier" };
		const prediction = await classifier.classify(payload);
		assert.equal(prediction.route, "side");
		assert.deepEqual(prediction.probabilities, probabilities);
		assert.ok(prediction.ms >= 0);
		assert.deepEqual(mock.lookups, [["classifier", provider, model]]);
		assert.equal(mock.requests.length, 1);
		const [selected, context, options] = mock.requests[0];
		assert.equal(selected, mock.model);
		assert.deepEqual(context.state, input);
		const question = context.questions.route;
		assert.equal(question.type, "choice");
		assert.deepEqual(Object.keys(question.criteria), ["main", "side", "fresh"]);
		assert.equal(options?.timeoutMs, config.timeoutMs);
		assert.equal(options?.maxRetries, 0);
		assert.equal(options?.apiKey, undefined);
		classifier.close();
	}
});

test("task routing sends only the request and expands the two scores for the shared policy", async () => {
	for (const [message, choice, scores] of [
		["Measure startup time", "side", { main: 0.05, side: 0.95 }],
		["Change the import format and test it", "main", { main: 0.93, side: 0.07 }],
	] as const) {
		const mock = mockRegistry(() => ({
			stopReason: "stop",
			answers: { route: { ...route, choice, probabilities: scores } },
		}));
		const classifier = new RemoteClassifier(config, mock.registry);
		const result = await classifier.classify({ ...input, project: "x".repeat(17_000), message, task: true });
		const [, context] = mock.requests[0];
		assert.deepEqual(context.state, { message });
		assert.deepEqual(Object.keys(context.questions.route.criteria), ["main", "side"]);
		assert.equal(result.route, choice);
		assert.deepEqual(result.probabilities, { ...scores, fresh: 0 });
		assert.deepEqual(Object.keys(scores), ["main", "side"]);
		classifier.close();
	}
});

test("a task cannot select fresh or accept invalid binary scores", async () => {
	for (const answer of [
		route,
		{ ...route, choice: "fresh", probabilities: { main: 0, side: 1 } },
		{ ...route, probabilities: { main: 0.1, fresh: 0.9 } },
		{ ...route, probabilities: { main: 0.1, side: 0.7 } },
		{ ...route, probabilities: { main: 0.9, side: 0.1 } },
		{ ...route, probabilities: { main: -0.1, side: 1.1 } },
	]) {
		const mock = mockRegistry(() => ({ stopReason: "stop", answers: { route: answer } }));
		await assert.rejects(new RemoteClassifier(config, mock.registry).classify({ ...input, task: true }), /invalid/);
	}
});

test("empty or oversized input and unknown classifiers make no request", async () => {
	const { registry, requests } = mockRegistry();
	const classifier = new RemoteClassifier(config, registry);
	await assert.rejects(classifier.classify({ ...input, message: " " }), /empty/);
	await assert.rejects(classifier.classify({ ...input, message: "é".repeat(8193) }), /too large/);
	registry.findOfType = () => undefined;
	await assert.rejects(classifier.classify(input), /catalog/);
	assert.equal(requests.length, 0);
});

test("a missing or malformed choice cannot silently determine a route", async () => {
	for (const answer of [
		undefined,
		{ type: "bool", probability: 0.4 },
		{ ...route, choice: "unknown" },
		{ ...route, probabilities: undefined },
		{ ...route, probabilities: { main: 1 } },
		{ ...route, probabilities: { ...probabilities, side: NaN } },
		{ ...route, probabilities: { ...probabilities, main: 0.2 } },
		{ ...route, probabilities: { ...probabilities, unexpected: 0 } },
		{ ...route, choice: "main" },
	]) {
		const mock = mockRegistry(() => ({ stopReason: "stop", answers: { route: answer } }));
		await assert.rejects(new RemoteClassifier(config, mock.registry).classify(input), /invalid/);
	}
});

test("provider failures do not leak raw errors or partial results", async () => {
	for (const reply of [
		() => {
			throw new Error("private credential");
		},
		() => ({ ...success, stopReason: "error", errorMessage: "private credential" }),
		() => ({ ...success, stopReason: "aborted" }),
	]) {
		const mock = mockRegistry(reply);
		await assert.rejects(new RemoteClassifier(config, mock.registry).classify(input), {
			message: "Pi classification request failed",
		});
	}
});

test("timeout aborts a hung provider and leaves future calls usable", async (t) => {
	t.mock.timers.enable({ apis: ["setTimeout"] });
	let hung = true;
	const mock = mockRegistry(() => (hung ? new Promise(() => {}) : success));
	const classifier = new RemoteClassifier(config, mock.registry);
	const pending = assert.rejects(classifier.classify(input), /timed out/);
	t.mock.timers.tick(config.timeoutMs);
	await pending;
	assert.ok(mock.requests[0][2]?.signal?.aborted);
	hung = false;
	assert.equal((await classifier.classify(input)).route, "side");
	classifier.close();
});

test("close aborts every active call and blocks new requests", async () => {
	const mock = mockRegistry(() => new Promise(() => {}));
	const classifier = new RemoteClassifier(config, mock.registry);
	const pending = [classifier.classify(input), classifier.classify(input)];
	classifier.close();
	classifier.close();
	await Promise.all(pending.map((call) => assert.rejects(call, /closed/)));
	await assert.rejects(classifier.classify(input), /closed/);
	assert.equal(mock.requests.length, 2);
	assert.ok(mock.requests.every(([, , options]) => options?.signal?.aborted));
});

test(
	"caller cancellation interrupts a provider that ignores the signal and leaves future calls usable",
	{ timeout: 3000 },
	async () => {
		let hung = true;
		const mock = mockRegistry(() => (hung ? new Promise(() => {}) : success));
		const classifier = new RemoteClassifier(config, mock.registry);
		await assert.rejects(classifier.classify(input, AbortSignal.abort()), { name: "AbortError" });
		assert.equal(mock.lookups.length, 0);
		const caller = new AbortController();
		const pending = classifier.classify(input, caller.signal);
		caller.abort();
		await assert.rejects(pending, { name: "AbortError" });
		assert.ok(mock.requests[0][2]?.signal?.aborted);
		hung = false;
		const completed = new AbortController();
		assert.equal((await classifier.classify(input, completed.signal)).route, "side");
		completed.abort();
		assert.equal(mock.requests[1][2]?.signal?.aborted, false);
		classifier.close();
	},
);
