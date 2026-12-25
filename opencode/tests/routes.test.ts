import { test } from "node:test";
import assert from "node:assert/strict";
import type { SessionRequestMessage } from "@opencode/plugin/promise/session";
import { classify, filterRequest, history, routeOf, type Stored } from "../routes.ts";
import type { Route, RouteClassifier } from "../../types.ts";
import { defaults } from "../../config.ts";

const prompt = (id: string, text: string, route?: Route) => ({
	type: "user",
	id,
	text,
	metadata: route ? { contextRouter: { v: 1, route } } : undefined,
});
const answer = (id: string, text: string) => ({
	type: "assistant",
	id,
	finish: "stop",
	content: [{ type: "text", text }],
});
const call = (id: string, key: string) => ({
	type: "assistant",
	id,
	finish: "tool-calls",
	content: [{ type: "tool", name: "write", id: key }],
});
const state = (...items: unknown[]) => history(items as Stored[]);
const wire = (id: string | undefined, role = "user", text = id) =>
	({ id, role, content: [{ type: "text", text }] }) as SessionRequestMessage;
const invoke = (id: string, key: string) =>
	({
		id,
		role: "assistant",
		content: [{ type: "tool-call", id: key, name: "write", input: {} }],
	}) as SessionRequestMessage;
const result = (key: string) =>
	({
		role: "tool",
		content: [{ type: "tool-result", id: key, name: "write", result: { type: "text", value: "written" } }],
	}) as SessionRequestMessage;
const main = prompt("m", "Build a terminal", "main");
const side = prompt("s", "Implement a test for this shortcut", "side");
const fresh = prompt("f", "Why do cats knead?", "fresh");

test("the active side keeps project history, native tools and its own continuation", () => {
	const raw = [wire("m"), wire("s"), invoke("a", "C"), result("C")];
	const h = state(main, side, call("a", "C"));
	assert.deepEqual(filterRequest(raw, h, "context", true), { messages: raw, fresh: false, noTools: false });
	assert.equal(filterRequest(raw, h, "context", false).noTools, true);
});

test("a main prompt after restart omits a complete side run and a fresh exchange", () => {
	const h = state(
		main,
		side,
		call("a", "C"),
		answer("b", "saved"),
		fresh,
		answer("fa", "reply"),
		prompt("next", "follow TigerStyle", "main"),
	);
	const raw = [
		wire("m"),
		wire("s"),
		invoke("a", "C"),
		result("C"),
		wire("b", "assistant"),
		wire("f"),
		wire("fa", "assistant"),
		wire("next"),
	];
	assert.deepEqual(filterRequest(raw, h, "context", true).messages, [raw[0], raw[7]]);
	assert.equal(raw.length, 8);
});

test("fresh uses only admitted question text, even if the wire prompt contains project reminders", () => {
	const r = filterRequest(
		[wire("m"), wire("f", "user", "private path and prompt")],
		state(main, fresh),
		"context",
		true,
	);
	assert.deepEqual(r, {
		messages: [{ role: "user", content: [{ type: "text", text: fresh.text }] }],
		fresh: true,
		noTools: true,
	});
});

test("compaction and transient generation both exclude completed side exchanges", () => {
	const h = state(main, side, call("a", "C"), answer("b", "done"), fresh);
	const raw = [wire("m"), wire("s"), invoke("a", "C"), result("C"), wire("b", "assistant"), wire("f")];
	assert.deepEqual(filterRequest(raw, h, "compaction", true).messages, [raw[0]]);
	const generated = wire(undefined, "user", "transient prompt");
	assert.deepEqual(filterRequest([...raw, generated], h, "generate", true).messages, [raw[0], generated]);
	assert.deepEqual(filterRequest([result("C"), wire("b", "assistant")], h, "compaction", true).messages, []);
});

test("an injected user-shaped notice cannot turn an older side answer into main", () => {
	const h = state(main, side, { type: "synthetic", id: "notice" }, answer("a", "details"), prompt("n", "next", "main"));
	const raw = [wire("m"), wire("s"), wire("notice"), wire("a", "assistant"), wire("n")];
	assert.deepEqual(filterRequest(raw, h, "context", true).messages, [raw[0], raw[4]]);
});

test("provider call IDs reused across turns still resolve to the nearest call", () => {
	const h = state(side, call("a", "C"), main, call("b", "C"));
	const raw = [wire("s"), invoke("a", "C"), result("C"), wire("m"), invoke("b", "C"), result("C")];
	assert.deepEqual(filterRequest(raw, h, "context", true).messages, raw.slice(3));
});

test("side follow-ups use bounded text without replaying tool results or hidden credentials", () => {
	const h = state(main, side, call("a", "C"), answer("b", "password: hidden"), prompt("s2", "why?", "side"));
	const raw = [wire("m"), wire("s"), invoke("a", "C"), result("C"), wire("b", "assistant"), wire("s2")];
	const body = JSON.stringify(filterRequest(raw, h, "context", true).messages);
	assert.match(body, /Implement a test/);
	assert.doesNotMatch(body, /tool-call|tool-result|hidden/);
});

test("pre-install history is main and malformed metadata is ignored", () => {
	assert.equal(routeOf({ contextRouter: { v: 2, route: "fresh" } }), undefined);
	const legacy = prompt("old", "Existing instruction");
	assert.deepEqual(filterRequest([wire("old"), wire("m")], state(legacy, main), "context", true).messages, [
		wire("old"),
		wire("m"),
	]);
});

test("action uses the scope classifier without prior messages and cannot be diverted without tools", async () => {
	let calls = 0;
	const classifier: RouteClassifier = {
		async classify(input) {
			calls++;
			assert.deepEqual(input, { task: true, message: side.text, project: "", previous: "-" });
			return { route: "side", ms: 1, probabilities: { main: 0.2, side: 0.8, fresh: 0 } };
		},
		close() {},
	};
	const h = state(main);
	assert.equal((await classify(side.text, h, defaults, classifier)).route, "side");
	assert.equal((await classify(side.text, h, { ...defaults, sideTools: false }, classifier)).route, "main");
	assert.equal((await classify("Always add a test for every new shortcut.", h, defaults, classifier)).route, "main");
	assert.equal(calls, 1);
});

test("classifier failure falls back to the main task", async () => {
	const result = await classify(side.text, state(main), defaults, {
		classify: async () => {
			throw Error("unavailable");
		},
		close() {},
	});
	assert.equal(result.route, "main");
	assert.equal(result.reason, "classifier unavailable");
});

test("a new untagged user message does not inherit a completed side or fresh request", () => {
	for (const previous of [side, fresh]) {
		const h = state(main, previous, answer("b", "omitted"));
		for (const kind of ["context", "compaction", "generate"] as const) {
			const raw = [wire("m"), wire(previous.id), wire("b", "assistant"), wire(undefined, "user", "New instruction")];
			const filtered = filterRequest(raw, h, kind, true);
			assert.deepEqual(filtered.messages, [raw[0], raw[3]]);
			assert.equal(filtered.noTools, false);
		}
	}
});
