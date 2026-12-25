import assert from "node:assert/strict";
import test from "node:test";
import { Conversation } from "../router.ts";
import type { ClassifierInput, Route } from "../../types.ts";

const signal = new AbortController().signal;
function session() {
	const inputs: ClassifierInput[] = [];
	const turns: { route: Route; text: string }[] = [];
	const router = new Conversation(
		{
			async classify(input) {
				inputs.push(input);
				const route = input.message.includes("ocean") ? "fresh" : "side";
				return {
					route,
					probabilities: { main: 0, side: route === "side" ? 1 : 0, fresh: route === "fresh" ? 1 : 0 },
					ms: 10,
				};
			},
			close() {},
		},
		{
			async send(route, text) {
				turns.push({ route, text });
				return route + " response";
			},
			async close() {},
		},
	);
	const send = (s: string, forced?: Route) => router.send(s, signal, () => {}, forced);
	return { router, send, inputs, turns };
}
test("automatic tasks stay side and project instructions remain on main", async () => {
	const { send, inputs, turns } = session();
	await send("We're building a terminal.");
	await send("implement a test for this shortcut");
	await send("Why this key?");
	await send("why is the ocean blue?");
	await send("How many shortcuts are left?");
	await send("Always add a test for each new binding.");
	assert.deepEqual(
		turns.map((t) => t.route),
		["main", "side", "side", "fresh", "side", "main"],
	);
	assert.equal(inputs[0].task, true);
	assert.equal(inputs[0].project, "");
	assert.equal(inputs[1].previous, "side response");
	assert.equal(inputs[3].previous, "-");
	assert.equal(inputs[3].project, "We're building a terminal.");
});
test("single overrides and manual mode bypass the classifier", async () => {
	const { router, send, inputs, turns } = session();
	router.enabled = false;
	await send("implement a test");
	await send("temporary answer", "fresh");
	await send("check it", "side");
	assert.equal(inputs.length, 0);
	assert.deepEqual(
		turns.map((t) => t.route),
		["main", "fresh", "side"],
	);
});
test("classification failure never silently resends to main", async () => {
	const c = new Conversation(
		{
			classify: async () => {
				throw Error("unavailable");
			},
			close() {},
		},
		{
			async send() {
				throw Error("sent");
			},
			async close() {},
		},
	);
	await assert.rejects(
		c.send("implement a test", signal, () => {}),
		/Local Laya/,
	);
});
