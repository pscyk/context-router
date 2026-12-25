import assert from "node:assert/strict";
import { getEventListeners } from "node:events";
import { test } from "node:test";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { answer, buildAnswerContext } from "../answer.ts";

const question = {
	route: "side" as const,
	message: "Why three?",
	history: [{ question: "Do we retry?", answer: "Up to three times." }],
	signal: new AbortController().signal,
};

function fakePi(messages: unknown[], result: () => unknown = () => undefined) {
	const requests: Parameters<ExtensionContext["modelRegistry"]["streamSimple"]>[] = [];
	const ctx = {
		model: { provider: "local", maxTokens: 1024 },
		sessionManager: { buildSessionProjection: () => ({ messages }) },
		modelRegistry: {
			streamSimple(...args: (typeof requests)[number]) {
				requests.push(args);
				return { result };
			},
		},
	} as unknown as ExtensionContext;
	return { ctx, requests };
}

const reply = {
	stopReason: "stop",
	content: [
		{ type: "thinking", thinking: "private reasoning" },
		{ type: "text", text: "Visible answer." },
	],
};

test("fresh makes one independent request without reading any project or side history", async () => {
	const { ctx, requests } = fakePi([], () => reply);
	ctx.sessionManager.buildSessionProjection = () => {
		throw new Error("touched project");
	};
	assert.equal(await answer(ctx, { ...question, route: "fresh" }), "Visible answer.");
	assert.equal(requests.length, 1);
	const [model, context, options] = requests[0]!;
	assert.equal(model, ctx.model);
	assert.deepEqual(context, {
		messages: [{ role: "user", content: question.message, timestamp: context.messages[0]?.timestamp }],
	});
	assert.equal(options?.signal?.aborted, false);
	assert.equal(options?.timeoutMs, 90_000);
	assert.equal(options?.sessionId, undefined);
	assert.equal(options?.apiKey, undefined);
	assert.equal(options?.cacheRetention, "none");
	assert.equal(options?.maxTokens, 1024);
});

test("side uses only visible text, selected tool results and its own recent replies", () => {
	const { ctx } = fakePi([
		{ role: "system", content: "excluded system" },
		{
			role: "user",
			content: [
				{ type: "text", text: "Write a client." },
				{ type: "image", data: "excluded image" },
			],
		},
		{
			role: "assistant",
			content: [
				{ type: "thinking", thinking: "excluded reasoning" },
				{ type: "text", text: "Three retries.", textSignature: "excluded signature" },
				{ type: "toolCall", arguments: { path: "excluded argument" } },
			],
		},
		{ role: "custom", content: "excluded extension data" },
		{ role: "toolResult", toolName: "unknown", content: [{ type: "text", text: "excluded unknown" }] },
		{ role: "toolResult", toolName: "read", content: [{ type: "text", text: "PROVIDER_API_KEY=excluded" }] },
		{
			role: "toolResult",
			toolName: "bash",
			details: "excluded details",
			content: [{ type: "text", text: "\x1b[31mTimeout\x1b[0m" }],
		},
	]);
	const context = buildAnswerContext(ctx, question);
	assert.equal(context.tools, undefined);
	const text = JSON.stringify(context.messages);
	for (const value of [
		"Write a client.",
		"Three retries.",
		"Timeout",
		"Do we retry?",
		"Up to three times.",
		"Why three?",
	]) {
		assert.ok(text.includes(value), value);
	}
	assert.doesNotMatch(text, /excluded|31m/);
	assert.match(text, /sensitive excerpt omitted/);
});

test("a long tool run and side conversation stay bounded and preserve recent instructions", () => {
	const long = "a".repeat(50_000);
	const { ctx } = fakePi([
		{ role: "user", content: "Keep this instruction" },
		...Array.from({ length: 50 }, (_, i) => ({
			role: "toolResult",
			toolName: "bash",
			content: [{ type: "text", text: long + "log-" + i }],
		})),
	]);
	const history = Array.from({ length: 20 }, (_, i) => ({ question: "turn-" + i, answer: long }));
	const body = JSON.stringify(buildAnswerContext(ctx, { ...question, history }));
	assert.ok(body.length < 13_000);
	assert.match(body, /Keep this instruction/);
	assert.match(body, /log-49/);
	assert.match(body, /turn-19/);
	assert.doesNotMatch(body, /turn-0|log-47/);
});

test("cancellation before or during a request discards the reply", async () => {
	const controller = new AbortController();
	const { ctx, requests } = fakePi([], () => {
		controller.abort();
		return reply;
	});
	const input = { ...question, signal: controller.signal };
	await assert.rejects(answer(ctx, input), { name: "AbortError" });
	await assert.rejects(answer(ctx, input), { name: "AbortError" });
	assert.equal(requests.length, 1);
});

test(
	"caller cancellation releases a stalled provider and detaches the abort listeners",
	{ timeout: 2000 },
	async () => {
		const caller = new AbortController();
		const { ctx, requests } = fakePi([], () => new Promise(() => {}));
		const pending = answer(ctx, { ...question, signal: caller.signal });
		caller.abort();
		await assert.rejects(pending, { name: "AbortError" });
		const providerSignal = requests[0][2]!.signal!;
		assert.ok(providerSignal.aborted);
		assert.equal(getEventListeners(caller.signal, "abort").length, 0);
		assert.equal(getEventListeners(providerSignal, "abort").length, 0);
	},
);

test("the 90 second deadline bounds a tool-free call even when the provider ignores cancellation", async (t) => {
	t.mock.timers.enable({ apis: ["setTimeout"] });
	let stalled = true;
	const { ctx, requests } = fakePi([], () => (stalled ? new Promise(() => {}) : reply));
	const caller = new AbortController();
	const input = { ...question, route: "fresh" as const, signal: caller.signal };
	const pending = assert.rejects(answer(ctx, input), /timed out/);
	t.mock.timers.tick(89_999);
	assert.equal(requests[0][2]?.signal?.aborted, false);
	t.mock.timers.tick(1);
	await pending;
	assert.equal(requests[0][2]?.signal?.aborted, true);
	assert.equal(caller.signal.aborted, false);
	assert.equal(getEventListeners(caller.signal, "abort").length, 0);
	stalled = false;
	assert.equal(await answer(ctx, input), "Visible answer.");
	caller.abort();
	t.mock.timers.tick(90_000);
	assert.equal(requests[1][2]?.signal?.aborted, false);
	assert.equal(getEventListeners(requests[1][2]!.signal!, "abort").length, 0);
});

test("partial answers are labeled, failed calls never expose raw provider errors", async () => {
	const run = (result: () => unknown) => answer(fakePi([], result).ctx, question);
	assert.match(await run(() => ({ ...reply, stopReason: "length" })), /Visible answer.*truncated/s);
	await assert.rejects(
		run(() => ({ ...reply, stopReason: "aborted" })),
		{ name: "AbortError" },
	);
	await assert.rejects(
		run(() => ({ ...reply, stopReason: "toolUse" })),
		/did not finish/,
	);
	await assert.rejects(
		run(() => ({ ...reply, content: [] })),
		/no visible text/,
	);
	for (const result of [
		() => {
			throw new Error("private provider key");
		},
		() => ({ ...reply, stopReason: "error", errorMessage: "private provider key" }),
	]) {
		await assert.rejects(run(result), (err) => {
			assert.match(String(err), /request failed/);
			assert.doesNotMatch(String(err), /private provider key/);
			return true;
		});
	}
});

test("redaction covers prior side turns and project excerpts before clipping", () => {
	const hidden = "private " + "x".repeat(1300) + " password: example";
	const { ctx } = fakePi([{ role: "user", content: hidden }]);
	const context = buildAnswerContext(ctx, {
		...question,
		history: [{ question: "private API_KEY=example", answer: hidden }],
	});
	const body = JSON.stringify(context.messages);
	assert.doesNotMatch(body, /private|example/);
	assert.equal(body.match(/sensitive excerpt omitted/g)?.length, 3);
});

test("a provider rejecting after cancellation does not cause an unhandled rejection", async () => {
	const caller = new AbortController();
	let rejectLate!: (error: Error) => void;
	const provider = new Promise<never>((_, reject) => {
		rejectLate = reject;
	});
	const { ctx } = fakePi([], () => provider);
	const pending = answer(ctx, { ...question, signal: caller.signal });
	caller.abort();
	await assert.rejects(pending, { name: "AbortError" });
	rejectLate(new Error("late network failure"));
	// The Node test runner fails on any unhandled rejection, including late ones.
	await new Promise((resolve) => setImmediate(resolve));
});
