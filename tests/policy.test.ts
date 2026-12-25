import assert from "node:assert/strict";
import test from "node:test";
import { parseConfig } from "../config.ts";
import { beforeModel, decide, ENTRY, previousReply, projectText, recent, requestsAction } from "../policy.ts";

const project = "We are adding shortcuts to a terminal.";
test("project setup, approvals and standing rules stay on main", () => {
	for (const message of [
		"Always write a test for every shortcut.",
		"Can you add a regression test for every shortcut going forward?",
		"From now on, require a test for every new keybinding.",
		"ok implement that",
		"Could you please fix it?",
		"Change that",
		"Actually, don't do that",
		"keep going",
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

test("action verbs ask the classifier about scope instead of forcing a destination", () => {
	for (const message of [
		"implement a test for this shortcut",
		"Implement the keyboard shortcut manager.",
		"Can you add a test for the shortcut?",
		"Write a regression test for failed uploads.",
		"Run the integration suite.",
		"Follow tiger style code",
	]) {
		assert.equal(requestsAction(message), true, message);
		assert.equal(beforeModel(message, project), undefined, message);
	}
	assert.equal(beforeModel("implement a test for this shortcut", ""), undefined);
	assert.equal(requestsAction("Why does this test fail?"), false);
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

test("likely credentials bypass automatic classification", () => {
	for (const message of [
		"Can you explain PASSWORD=example?",
		'{"apiKey": "hidden"}',
		'{"accessToken": "secret"}',
		"My API key is abcdefg",
		"Why did ACCESS_TOKEN=test fail?",
		"How does Authorization: Bearer xyz work?",
		"How do I rotate sk-test123456789?",
		"-----BEGIN OPENSSH PRIVATE KEY-----",
		"Why does pass\x1b[31mword\x1b[0m: hidden fail?",
	]) {
		assert.equal(beforeModel(message, project)?.route, "main", message);
	}
	assert.equal(beforeModel("How does password hashing work?", project), undefined);
});

test("redact whole first and latest prompts before clipping", () => {
	const user = (content: unknown) => ({ role: "user", content });
	const first = user("first private " + "a".repeat(270) + " API_KEY=example");
	const latest = user([{ type: "text", text: "last private " + "b".repeat(270) + " token: example" }]);
	const clean = user("ordinary prompt");
	const omitted = "[sensitive excerpt omitted]";
	assert.equal(projectText(session([], [first, clean])), omitted + " ordinary prompt");
	assert.equal(projectText(session([], [clean, latest])), "ordinary prompt " + omitted);
	assert.equal(projectText(session([], [first, clean, latest])), omitted);
});

test("redact the previous side reply before clipping and respect thread boundaries", () => {
	const side = (answer: string) => ({
		type: "custom",
		customType: ENTRY,
		data: { route: "side", question: "why?", answer },
	});
	const secret = side("private " + "x".repeat(320) + " -----BEGIN RSA PRIVATE KEY-----");
	assert.equal(previousReply(session([secret])), "[sensitive excerpt omitted]");
	assert.equal(previousReply(session([secret, side("ok")])), "ok");
	assert.equal(previousReply(session([side("x".repeat(500))])), "x".repeat(320));
	assert.equal(previousReply(session([side("ok"), { type: "message" }])), "-");
	assert.equal(previousReply(session([])), "-");
});

test("native side runs expose only the side answer excerpt to the classifier", () => {
	const task = { role: "user", content: "Build the uploader" };
	const raw = [
		{ type: "message", id: "main", message: task },
		{ type: "message", id: "u", message: { role: "user", content: "side task" } },
		{ type: "message", id: "t", message: { role: "toolResult", content: "private tool result" } },
		{ type: "context_edit", targetId: "t", replacement: null },
		{
			type: "custom",
			customType: ENTRY,
			data: { route: "side", question: "side task", answer: "Test passed.", native: { parent: "main" } },
		},
	];
	const ctx = session(raw, [task]);
	assert.equal(projectText(ctx), task.content);
	assert.equal(previousReply(ctx), "Test passed.");
	assert.equal(previousReply(session([...raw, { type: "message", message: task }], [task])), "-");
	assert.equal(parseConfig({}).sideTools, true);
	assert.equal(parseConfig({ sideTools: false }).sideTools, false);
	assert.throws(() => parseConfig({ sideTools: "false" }));
});
