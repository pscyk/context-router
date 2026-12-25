import { test } from "node:test";
import assert from "node:assert/strict";
import { antigravity } from "../antigravity.ts";
import type { HostOptions, Rpc } from "../host.ts";

const signal = new AbortController().signal;
function fixture(overrides: Partial<HostOptions> = {}) {
	const requests: { method: string; params: any }[] = [];
	const notify: string[] = [];
	let newId = 0,
		starts = 0;
	let update: Parameters<Rpc["onNotification"]>[0];
	let ask: Parameters<Rpc["onRequest"]>[0];
	const features = { fork: {}, close: {}, resume: {} } as Record<string, unknown>;
	const prompts: string[] = [];
	const behavior = {
		forkID: "side",
		onPrompt: async (_id: string) => {},
	};
	const api = {
		spawn(bin: string, args: string[]) {
			starts++;
			assert.equal(bin, "agy");
			assert.deepEqual(args, ["acp", "--stdio"]);
			return {
				closed: new Promise<void>(() => {}),
				onNotification(callback) {
					update = callback;
				},
				onRequest(callback) {
					ask = callback;
				},
				notify(method, params) {
					notify.push(method + " " + (params as any).sessionId);
				},
				async close() {},
				async request<T>(method: string, params: any, abort?: AbortSignal): Promise<T> {
					requests.push({ method, params });
					if (method === "initialize")
						return { protocolVersion: 1, agentCapabilities: { sessionCapabilities: features, loadSession: true } } as T;
					if (method === "session/new") return { sessionId: "new" + ++newId } as T;
					if (method === "session/fork") return { sessionId: behavior.forkID } as T;
					const id = params.sessionId;
					const chunk = (sessionId: string, text: string, sessionUpdate = "agent_message_chunk") =>
						update("session/update", { sessionId, update: { sessionUpdate, content: { type: "text", text } } });
					if (method === "session/load") chunk(id, "old conversation");
					if (method === "session/prompt") {
						prompts.push(id);
						chunk("other", "wrong session");
						chunk(id, "private", "agent_thought_chunk");
						chunk(id, "Hello");
						await behavior.onPrompt(id);
						abort?.throwIfAborted();
						chunk(id, " there");
						return { stopReason: "end_turn" } as T;
					}
					return {} as T;
				},
			} satisfies Rpc;
		},
		cwd: "/project",
		status: () => {},
		confirm: async () => false,
		...overrides,
	};
	const host = antigravity(api);
	return {
		host,
		requests,
		notify,
		behavior,
		prompts,
		features,
		starts: () => starts,
		update: (params: any) => update("session/update", params),
		ask: (params: any) => ask("session/request_permission", params),
	};
}

test("tool-capable side turns share a fork until the main thread resumes", async () => {
	const f = fixture({ model: "test-model" });
	assert.equal(await f.host.send("main", "build an uploader", signal), "Hello there");
	assert.equal(f.host.mainID, "new1");
	await f.host.send("side", "add one regression test", signal);
	await f.host.send("side", "run that test", signal);
	await f.host.send("main", "add a status page", signal);
	assert.deepEqual(f.prompts, ["new1", "side", "side", "new1"]);
	assert.equal(f.host.mainID, "new1");
	assert.equal(f.starts(), 1);
	assert.deepEqual(
		f.requests.filter((r) => r.method === "session/fork").map((r) => r.params),
		[{ sessionId: "new1", cwd: "/project", mcpServers: [] }],
	);
	assert.ok(f.requests.some((r) => r.method === "session/close" && r.params.sessionId === "side"));
	assert.ok(f.requests.some((r) => r.method === "session/set_model" && r.params.modelId === "test-model"));
	await f.host.close();
});

test("fresh never touches ACP, even when no local model is available", async () => {
	const f = fixture({ fresh: async (text) => "local:" + text });
	assert.equal(await f.host.send("fresh", "weather", signal), "local:weather");
	assert.equal(f.starts(), 0);
	const no = fixture();
	await assert.rejects(no.host.send("fresh", "weather", signal), /tool-free/);
	assert.equal(no.starts(), 0);
});

test("loads or resumes a supplied CLI ID without replaying history into output", async () => {
	for (const method of ["session/load", "session/resume"]) {
		const f = fixture({ resume: "existing" });
		if (method === "session/load") delete f.features.resume;
		assert.equal(await f.host.send("main", "continue", signal), "Hello there");
		assert.equal(f.requests[1].method, method);
		assert.deepEqual(f.prompts, ["existing"]);
		await f.host.close();
	}
});

test("never redirects failed side forks to main", async () => {
	for (const same of [false, true]) {
		const f = fixture({ resume: "existing" });
		if (same) f.behavior.forkID = "existing";
		else delete f.features.fork;
		await assert.rejects(f.host.send("side", "inspect", signal), /ID|fork/);
		assert.deepEqual(f.prompts, []);
		await f.host.close();
	}
});

test("permission requests require matching sessions, visible operations, and one-time choices", async () => {
	const shown: string[] = [];
	const f = fixture({
		confirm: async (d) => {
			shown.push(d);
			return shown.length === 1;
		},
	});
	f.behavior.onPrompt = async (sessionId) => {
		const toolCall = { toolCallId: "exec" };
		f.update({
			sessionId,
			update: { sessionUpdate: "tool_call", ...toolCall, title: "Run", rawInput: { command: "ls -lh" } },
		});
		const choices = ["allow_always", "reject_always", "allow_once", "reject_once"].map((kind) => ({
			kind,
			optionId: kind,
		}));
		const request = { sessionId, toolCall, options: choices };
		const cancel = { outcome: { outcome: "cancelled" } };
		assert.deepEqual(await f.ask({ ...request, sessionId: "wrong" }), cancel);
		assert.deepEqual(await f.ask({ ...request, options: choices.slice(0, 2) }), cancel);
		assert.deepEqual(await f.ask(request), { outcome: { outcome: "selected", optionId: "allow_once" } });
		assert.deepEqual(await f.ask(request), { outcome: { outcome: "selected", optionId: "reject_once" } });
	};
	await f.host.send("main", "list files", signal);
	assert.equal(shown.length, 2);
	assert.match(shown[0], /ls -lh/);
	await f.host.close();
});

test("cancellation targets the active fork and never replays the prompt", async () => {
	const f = fixture({ resume: "original" });
	const abort = new AbortController();
	f.behavior.onPrompt = async () => abort.abort();
	await assert.rejects(f.host.send("side", "work", abort.signal), { name: "AbortError" });
	assert.deepEqual(f.notify, ["session/cancel side"]);
	f.behavior.onPrompt = async () => {};
	await f.host.send("main", "next", signal);
	assert.deepEqual(f.prompts, ["side", "original"]);
	assert.equal(f.starts(), 2);
	await f.host.close();
});
