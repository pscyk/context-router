import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer, type ServerResponse } from "node:http";
import { test } from "node:test";
import { HttpClassifier } from "../http.ts";
import type { HttpConfig } from "../types.ts";

const chat = { message: "Explain the retry limit.", project: "Uploading files", previous: "Three retries." };
const task = { ...chat, message: "Test backoff.", task: true };
const scores = { main: 0.1, side: 0.85, fresh: 0.05 };
type Request = { path?: string; method?: string; auth?: string; body: unknown };
type Fixture = { url: string; calls: Request[]; respond: (res: ServerResponse) => void };

async function withServer(run: (fixture: Fixture) => Promise<void>) {
	const fixture: Fixture = { url: "", calls: [], respond: (res) => res.end('{"route":"side"}') };
	const server = createServer(async (req, res) => {
		const chunks = [];
		for await (const chunk of req) chunks.push(chunk);
		const body = JSON.parse(Buffer.concat(chunks).toString());
		fixture.calls.push({ path: req.url, method: req.method, auth: req.headers.authorization, body });
		res.setHeader("Content-Type", "application/json");
		fixture.respond(res);
	});
	server.listen(0, "127.0.0.1");
	await once(server, "listening");
	try {
		const address = server.address();
		assert.ok(address && typeof address === "object");
		fixture.url = `http://127.0.0.1:${address.port}`;
		await run(fixture);
	} finally {
		server.close();
		server.closeAllConnections();
	}
}

function config(url: string, extra: Partial<HttpConfig> = {}): HttpConfig {
	return { type: "http", url, ...extra };
}

test("generic routing posts only allowed fields to the exact URL, and accepts label-only and scored decisions", async () => {
	await withServer(async (f) => {
		const classifier = new HttpClassifier(config(f.url + "/custom/classify"), 2000);
		const payload = { ...chat, unused: "private" };
		const result = await classifier.classify(payload);
		assert.equal(result.route, "side");
		assert.deepEqual(result.probabilities, { main: 0, side: 1, fresh: 0 });
		assert.ok(result.ms >= 0);
		assert.deepEqual(f.calls, [
			{
				path: "/custom/classify",
				method: "POST",
				auth: undefined,
				body: { ...chat, task: false, routes: ["main", "side", "fresh"] },
			},
		]);
		f.respond = (res) => res.end(JSON.stringify({ route: "side", probabilities: scores }));
		assert.deepEqual((await classifier.classify(chat)).probabilities, scores);
		f.respond = (res) => res.end('{"route":"fresh"}');
		assert.equal((await classifier.classify(chat)).route, "fresh");
		classifier.close();
	});
});

test("tasks omit history, reject missing credentials before dispatch and use bearer auth from the specified variable", async () => {
	await withServer(async (f) => {
		const apiKeyEnv = "ROUTER_MOCK_API_KEY_" + process.pid;
		const classifier = new HttpClassifier(config(f.url, { apiKeyEnv, model: "local-model" }), 2000);
		await assert.rejects(classifier.classify(chat), /key is missing/);
		assert.equal(f.calls.length, 0);
		process.env[apiKeyEnv] = "fake-only";
		try {
			f.respond = (res) => res.end('{"route":"main","probabilities":{"main":0.8,"side":0.2}}');
			const result = await classifier.classify({ ...task, project: "x".repeat(20_000) });
			assert.deepEqual(result.probabilities, { main: 0.8, side: 0.2, fresh: 0 });
			assert.equal(f.calls[0].auth, "Bearer fake-only");
			assert.deepEqual(f.calls[0].body, {
				message: task.message,
				task: true,
				routes: ["main", "side"],
				model: "local-model",
			});
		} finally {
			delete process.env[apiKeyEnv];
			classifier.close();
		}
	});
});

test("OpenAI Decisions uses a named choice array with JSON text input, and matches scores by value", async () => {
	await withServer(async (f) => {
		const classifier = new HttpClassifier(config(f.url + "/v1/decisions", { format: "openai" }), 2000);
		const probabilities = Object.entries(scores)
			.reverse()
			.map(([value, probability]) => ({ value, probability }));
		const answer = { name: "route", type: "choice", choice: "side", probabilities, confidence: 0.64 };
		f.respond = (res) => res.end(JSON.stringify({ answers: [answer] }));
		assert.deepEqual((await classifier.classify(chat)).probabilities, scores);
		const { model, input, questions } = f.calls[0].body as {
			model: string;
			input: string;
			questions: Array<{ name: string; type: string; choices: { value: string }[] }>;
		};
		assert.equal(model, "gpt-6-luna");
		assert.deepEqual(JSON.parse(input), chat);
		assert.equal(questions.length, 1);
		assert.equal(questions[0].name, "route");
		assert.equal(questions[0].type, "choice");
		assert.deepEqual(
			questions[0].choices.map((c) => c.value),
			["main", "side", "fresh"],
		);
		for (const bad of [
			{ ...answer, name: "other" },
			{ ...answer, type: "refusal" },
			{ ...answer, probabilities: [...probabilities, probabilities[0]] },
		]) {
			f.respond = (res) => res.end(JSON.stringify({ answers: [bad] }));
			await assert.rejects(classifier.classify(chat), /invalid/);
		}
		classifier.close();
	});
});

test("Jev System One uses object state and named criteria, with two choices for tasks", async () => {
	await withServer(async (f) => {
		const classifier = new HttpClassifier(config(f.url + "/v1/systemone", { format: "jev" }), 2000);
		const answer = { type: "choice", choice: "side", probabilities: { main: 0.2, side: 0.8 }, confidence: 0.66 };
		f.respond = (res) => res.end(JSON.stringify({ answers: { route: answer } }));
		assert.deepEqual((await classifier.classify(task)).probabilities, { ...answer.probabilities, fresh: 0 });
		const { model, state, questions } = f.calls[0].body as {
			model: string;
			state: unknown;
			questions: { route: { type: string; criteria: object } };
		};
		assert.equal(model, "jev-latest");
		assert.deepEqual(state, { message: task.message });
		assert.equal(questions.route.type, "choice");
		assert.deepEqual(Object.keys(questions.route.criteria), ["main", "side"]);
		await assert.rejects(classifier.classify(chat), /invalid/);
		f.respond = (res) => res.end(JSON.stringify({ answers: { route: { ...answer, confidence: 2 } } }));
		await assert.rejects(classifier.classify(task), /invalid/);
		classifier.close();
	});
});

test("rejects malformed responses, unknown labels, inconsistent distributions and fresh tasks", async () => {
	await withServer(async (f) => {
		const classifier = new HttpClassifier(config(f.url), 2000);
		for (const response of [
			null,
			{},
			{ route: "other" },
			{ route: "fresh" },
			{ route: "main", probabilities: scores },
			{ route: "side", probabilities: null },
			{ route: "side", probabilities: { main: 0, side: 1, unexpected: 0 } },
			{ route: "side", probabilities: { main: -0.5, side: 1.5 } },
			{ route: "side", probabilities: { main: "0", side: 1 } },
			{ route: "side", probabilities: { main: 0.1, side: 0.2 } },
			{ route: "side", probabilities: scores },
		]) {
			f.respond = (res) => res.end(JSON.stringify(response));
			await assert.rejects(classifier.classify(task), /invalid/);
		}
		classifier.close();
	});
});

test("bad input never goes on the wire, HTTP errors stay private, redirects and oversized bodies fail closed", async () => {
	await withServer(async (f) => {
		const classifier = new HttpClassifier(config(f.url + "/private-url"), 2000);
		for (const message of [" ", "é".repeat(8193)])
			await assert.rejects(classifier.classify({ ...chat, message }), /empty|large/);
		assert.equal(f.calls.length, 0);
		for (const respond of [
			(res: ServerResponse) => res.writeHead(307, { Location: f.url + "/redirected" }).end(),
			(res: ServerResponse) => res.writeHead(401).end("private credential"),
			(res: ServerResponse) => res.end("not JSON"),
			(res: ServerResponse) => res.end('{"route":"main"}' + " ".repeat(65536)),
			(res: ServerResponse) => {
				res.write('{"route":"side"}');
				res.end(" ".repeat(65536));
			},
		]) {
			f.respond = respond;
			const before: number = f.calls.length;
			await assert.rejects(classifier.classify(chat), { message: "HTTP classification request failed" });
			assert.equal(f.calls.length, before + 1);
		}
		classifier.close();
	});
});

test("caller abort, deadline during body streaming, and close cancel pending requests", async () => {
	await withServer(async (f) => {
		const controller = new AbortController();
		const classifier = new HttpClassifier(config(f.url), 200);
		controller.abort();
		await assert.rejects(classifier.classify(chat, controller.signal), { name: "AbortError" });
		assert.equal(f.calls.length, 0);
		f.respond = (res) => {
			res.write("{");
		};
		await assert.rejects(classifier.classify(chat), /timed out/);
		f.respond = (res) => res.end('{"route":"main"}');
		assert.equal((await classifier.classify(chat)).route, "main");
		const caller = new AbortController();
		f.respond = () => caller.abort();
		await assert.rejects(classifier.classify(chat, caller.signal), { name: "AbortError" });
		f.respond = () => classifier.close();
		await assert.rejects(classifier.classify(chat), /closed/);
		await assert.rejects(classifier.classify(chat), /closed/);
	});
});
