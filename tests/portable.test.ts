import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtempSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test, type TestContext } from "node:test";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { defaults, parseConfig, readConfig } from "../config.ts";
import { localRouter } from "../opencode/local.ts";
import { requestsAction } from "../policy.ts";
import { classifierName, portableClassifier, supportsLaya } from "../portable.ts";
import { createClassifier } from "../runtime.ts";
import { isPrediction } from "../types.ts";

function fixture(t: TestContext) {
	const home = mkdtempSync(join(tmpdir(), "router-"));
	const original = process.env.OPENCODE_CONTEXT_ROUTER_DIR;
	process.env.OPENCODE_CONTEXT_ROUTER_DIR = home;
	t.after(() => {
		if (original === undefined) delete process.env.OPENCODE_CONTEXT_ROUTER_DIR;
		else process.env.OPENCODE_CONTEXT_ROUTER_DIR = original;
		rmSync(home, { recursive: true, force: true });
	});
	return home;
}

test("clean profiles route offline without any files or worker", async (t) => {
	const home = fixture(t);
	const oc = localRouter("unused");
	t.after(() => oc.classifier.close());
	assert.equal(oc.name(), "rules");
	assert.equal(oc.issue(), undefined);
	const pi = createClassifier(readConfig(home), home, {} as ExtensionContext);
	t.after(() => pi.close());
	const project = "We are adding shortcuts to a terminal.";
	for (const [message, expected] of [
		["Follow TigerStyle code", "main"],
		["Can you implement a keyboard shortcut?", "main"],
		["Add a test runner to the project", "main"],
		["Run the tests and fix the bugs", "main"],
		["Implement a test for this shortcut and run it.", "side"],
		["Write a regression test for failed uploads.", "side"],
		["Please check the results", "side"],
		["Run the unit tests.", "side"],
		["Why is this broken?", "side"],
		["How does the terminal interpret key presses?", "side"],
		["What about retries?", "side"],
		["Why do cats knead blankets?", "fresh"],
		["What's the capital of France?", "fresh"],
	]) {
		for (const classifier of [pi, oc.classifier]) {
			const prediction = await classifier.classify({
				message,
				task: requestsAction(message),
				project,
				previous: "Retries",
			});
			assert.ok(isPrediction(prediction));
			assert.equal(prediction.route, expected, message);
		}
	}
	assert.deepEqual(readdirSync(home), []);
});

test("auto recognizes a local Laya installation only on a supported platform and rules always overrides it", (t) => {
	const home = fixture(t);
	assert.throws(() => portableClassifier(parseConfig({ classifier: "laya" }), home, "unused"), /Laya/);
	for (const path of [
		".venv/bin/python",
		"model/model.safetensors",
		"model/encoder/config.json",
		"model/tokenizer/tokenizer.json",
		"model/tokenizer/tokenizer_config.json",
		"model/mlx_config.json",
		"model/rl_agent_config.json",
	]) {
		mkdirSync(dirname(join(home, path)), { recursive: true });
		writeFileSync(join(home, path), "");
	}
	assert.equal(classifierName(defaults, home), supportsLaya ? "laya" : "rules");
	assert.equal(classifierName(parseConfig({ classifier: "rules" }), home), "rules");
});

test("HTTP settings reject unknown keys, malformed URLs and unencrypted remote endpoints", () => {
	const valid = { type: "http", url: "https://example.org/route" };
	for (const extra of [
		{ type: "unknown" },
		{ url: "oops" },
		{ url: "https://user:pw@example.org/route" },
		{ url: "http://example.org" },
		{ url: "http://localhost.example.org" },
		{ url: "file:///etc" },
		{ format: "other" },
		{ apiKey: "secret" },
		{ apiKeyEnv: "key-with-dashes" },
		{ model: " " },
	])
		assert.throws(() => parseConfig({ classifier: { ...valid, ...extra } }));
	for (const format of ["router", "openai", "jev"]) {
		const classifier = { ...valid, format, model: "model", apiKeyEnv: "ROUTER_KEY" };
		assert.deepEqual(parseConfig({ classifier }).classifier, classifier);
	}
});

test("Pi and OpenCode both use a user-configured endpoint without a Pi registry or a local model", async (t) => {
	const home = fixture(t);
	const calls: unknown[] = [];
	const server = createServer(async (request, response) => {
		const chunks = [];
		for await (const chunk of request) chunks.push(chunk);
		calls.push(JSON.parse(Buffer.concat(chunks).toString()));
		response.end(JSON.stringify({ route: "side" }));
	});
	server.listen(0, "127.0.0.1");
	await once(server, "listening");
	t.after(() => {
		server.close();
		server.closeAllConnections();
	});
	const address = server.address();
	assert.ok(address && typeof address !== "string");
	const url = "http://127.0.0.1:" + address.port + "/route";
	writeFileSync(join(home, "config.json"), JSON.stringify({ classifier: { type: "http", url } }));
	const oc = localRouter("unused");
	assert.equal(oc.error, undefined);
	assert.equal(oc.name(), "HTTP");
	assert.match((await oc.setup())!, /no Laya setup/);
	const pi = createClassifier(readConfig(home), home, {} as ExtensionContext);
	const message = "Find all usages.";
	for (const classifier of [pi, oc.classifier]) {
		t.after(() => classifier.close());
		assert.equal(
			(await classifier.classify({ message, task: true, project: "excluded", previous: "excluded" })).route,
			"side",
		);
	}
	assert.deepEqual(calls, Array(2).fill({ message, task: true, routes: ["main", "side"] }));
});
