import assert from "node:assert/strict";
import test from "node:test";
import { parseConfig } from "../config.ts";
import { beforeModel, decide, ENTRY, projectText, recent } from "../policy.ts";

const project = "We are adding shortcuts to a terminal.";
test("project setup, code, requests for changes and constraints stay actionable", () => {
	for (const message of [
		"can you add a test for the shortcut?",
		"ok implement that",
		"Actually, don't do that",
		"Could you please fix it?",
		"keep going",
		"Change that",
		"large".repeat(300),
		"Look at ```code```",
	]) {
		assert.equal(beforeModel(message, project)?.route, "main", message);
	}
	assert.equal(beforeModel("Start here", "")?.route, "main");
	for (const question of ["What's a keyboard interrupt?", "Why did you use this?", "How do I write a test?"]) {
		assert.equal(beforeModel(question, project), undefined);
	}
});

test("close choices fall back to main with configurable thresholds", () => {
	const weak = { route: "side" as const, ms: 1, probabilities: { main: 0.39, side: 0.46, fresh: 0.15 } };
	assert.equal(decide(weak, 0.45, 0.1).route, "main");
	assert.equal(decide(weak, 0.4, 0.01).route, "side");
	assert.equal(decide(weak, 0.5, 0).route, "main");
	assert.equal(
		decide({ route: "fresh", ms: 1, probabilities: { main: 0.05, side: 0.05, fresh: 0.9 } }, 0.45, 0.1).route,
		"fresh",
	);
});

test("defaults stay local and unknown configuration is rejected", () => {
	assert.equal(parseConfig({}).classifier, "laya");
	assert.equal(parseConfig({}).saveHistory, false);
	for (const classifier of ["openai/gpt-6-luna", "typesafe/jev-latest", "openrouter/cloudflare/clef"]) {
		assert.equal(parseConfig({ classifier }).classifier, classifier);
	}
	for (const value of [
		null,
		[],
		{ random: true },
		{ classifier: "foo" },
		{ classifier: "" },
		{ classifier: "provider/" },
		{ minScore: -1 },
		{ minMargin: 2 },
		{ timeoutMs: 0 },
		{ saveHistory: "true" },
		{ enabled: 1 },
	]) {
		assert.throws(() => parseConfig(value));
	}
});

function session(entries: unknown[], messages: unknown[] = []) {
	return {
		sessionManager: { getBranch: () => entries, buildSessionProjection: () => ({ messages }) },
	} as unknown as Parameters<typeof recent>[0];
}
test("only a consecutive side thread in the active branch continues", () => {
	const exchange = (question: string, route = "side") => ({
		type: "custom",
		customType: ENTRY,
		data: { route, question, answer: "reply" },
	});
	for (const boundary of [
		exchange("off-topic", "fresh"),
		{ type: "message" },
		{ type: "compaction" },
		{ type: "context_edit" },
	]) {
		const history = recent(session([exchange("old"), boundary, exchange("first"), exchange("second")]));
		assert.deepEqual(
			history.map((h) => h.question),
			["first", "second"],
		);
	}
	assert.deepEqual(
		recent(session(["a", "b", "c", "d"].map((x) => exchange(x)))).map((h) => h.question),
		["b", "c", "d"],
	);
});

test("classification uses only the first and latest projected user text", () => {
	const user = (content: unknown) => ({ role: "user", content });
	const ctx = session(
		[],
		[
			{ role: "system", content: "private" },
			user("start"),
			{ role: "assistant", content: "hidden" },
			user("middle"),
			user([
				{ type: "image", data: "private" },
				{ type: "text", text: "update" },
			]),
			{ role: "toolResult", content: "private" },
		],
	);
	assert.equal(projectText(ctx), "start update");
	assert.equal(projectText(session([], [user("first")])), "first");
});
