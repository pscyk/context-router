import assert from "node:assert/strict";
import { test } from "node:test";
import { codex } from "../codex.ts";
import type { HostOptions, Rpc } from "../host.ts";

type Started = { threadId: string; turnId: string };
function fake(extra: Partial<HostOptions> = {}) {
	const calls: { method: string; params: any }[] = [];
	const approvals: string[] = [];
	let emit!: Parameters<Rpc["onNotification"]>[0];
	let ask!: Parameters<Rpc["onRequest"]>[0];
	let disconnect!: () => void;
	let ready!: (value: Started) => void;
	const started = new Promise<Started>((resolve) => {
		ready = resolve;
	});
	const closed = new Promise<void>((resolve) => {
		disconnect = resolve;
	});
	const mock = {
		hang: false,
		isolated: true,
		fail: false,
		serial: 0,
		request: async (method: string, params: any) => {
			calls.push({ method, params });
			if (method.startsWith("thread/") && method !== "thread/unsubscribe") {
				const id = method === "thread/resume" ? params.threadId : "thread-" + ++mock.serial;
				return {
					thread: { id, ephemeral: !!params.ephemeral, status: { type: "idle" } },
					isolatedDynamicTools: mock.isolated && params.isolatedDynamicTools,
				};
			}
			if (method === "turn/start") {
				const initial = { id: "turn-" + calls.length, status: "inProgress", items: [] };
				const ids = { threadId: params.threadId, turnId: initial.id };
				emit("turn/started", { threadId: ids.threadId, turn: initial });
				ready(ids);
				if (!mock.hang) {
					// Stdio notifications may arrive before the turn/start reply.
					const item = { id: "reply", type: "agentMessage", text: params.input[0].text, phase: "final_answer" };
					emit("item/completed", { ...ids, item });
					emit("item/completed", { ...ids, turnId: "stale", item: { ...item, text: "wrong turn" } });
					emit("item/completed", { ...ids, threadId: "another", item: { ...item, text: "wrong thread" } });
					emit("item/completed", { ...ids, item: { ...item, text: "commentary", phase: "commentary" } });
					emit("turn/completed", {
						threadId: ids.threadId,
						turn: { ...initial, status: mock.fail ? "failed" : "completed" },
					});
				}
				return { turn: initial };
			}
			return {};
		},
	};
	const rpc: Rpc = {
		request: ((method, params) => mock.request(method, params)) as Rpc["request"],
		notify: (method, params) => {
			calls.push({ method, params });
		},
		onNotification: (fn) => {
			emit = fn;
		},
		onRequest: (fn) => {
			ask = fn;
		},
		closed,
		close: async () => disconnect(),
	};
	const host = codex({
		cwd: "/workspace",
		spawn(bin, args) {
			assert.equal(bin, "codex");
			assert.deepEqual(args, ["app-server", "--listen", "stdio://"]);
			return rpc;
		},
		confirm: async (details) => {
			approvals.push(details);
			return true;
		},
		status: () => {},
		...extra,
	});
	return { host, mock, started, calls, ask, emit, approvals, disconnect };
}

const signal = new AbortController().signal;
test("main is durable, consecutive side requests share only their own fork, and fresh is isolated", async () => {
	const { host, calls } = fake({ model: "chosen" });
	for (const route of ["main", "side", "side", "fresh", "main", "side"] as const) {
		assert.equal(await host.send(route, route, signal), route);
	}
	assert.equal(host.mainID, "thread-1");
	assert.equal(calls[0].method, "initialize");
	assert.equal(calls[0].params.capabilities.experimentalApi, true);
	assert.equal(calls[1].method, "initialized");
	assert.deepEqual(calls[2], { method: "thread/start", params: { cwd: "/workspace", model: "chosen" } });
	assert.deepEqual(
		calls.filter((c) => c.method === "turn/start").map((c) => c.params.threadId),
		["thread-1", "thread-2", "thread-2", "thread-3", "thread-1", "thread-4"],
	);
	for (const call of calls.filter((c) => c.method === "thread/fork")) {
		assert.deepEqual(call.params, {
			threadId: "thread-1",
			ephemeral: true,
			excludeTurns: true,
			experimentalPredictionMode: true,
		});
	}
	const fresh = calls.find((c) => c.params.isolatedDynamicTools)?.params;
	assert.equal(fresh.ephemeral, true);
	assert.deepEqual(fresh.environments, []);
	assert.deepEqual(fresh.dynamicTools, []);
	assert.ok(fresh.baseInstructions && fresh.developerInstructions);
	assert.deepEqual(
		calls.filter((c) => c.method === "thread/unsubscribe").map((c) => c.params.threadId),
		["thread-2", "thread-3"],
	);
	await host.close();
});

test("side after resume forks from the requested parent", async () => {
	const { host, calls } = fake({ resume: "parent" });
	await host.send("side", "look", signal);
	assert.equal(host.mainID, "parent");
	assert.equal(calls.find((c) => c.method === "thread/resume")?.params.threadId, "parent");
	assert.equal(calls.find((c) => c.method === "thread/fork")?.params.threadId, "parent");
	await host.close();
});

test("older servers receive no fresh prompt and only lack of isolation allows a local fallback", async () => {
	const { host, mock, calls } = fake();
	mock.isolated = false;
	await assert.rejects(host.send("fresh", "private", signal), /isolation/);
	assert.ok(!JSON.stringify(calls).includes("private"));
	await host.close();

	let count = 0;
	const configured = fake({
		fresh: async () => {
			count++;
			return "offline";
		},
	});
	configured.mock.isolated = false;
	assert.equal(await configured.host.send("fresh", "hello", signal), "offline");
	configured.mock.isolated = true;
	configured.mock.fail = true;
	await assert.rejects(configured.host.send("fresh", "hello", signal), /failed/);
	assert.equal(count, 1);
	await configured.host.close();
});

test(
	"only explicit approvals on the current turn permit a single operation; abort interrupts that turn",
	{ timeout: 3000 },
	async () => {
		const { host, mock, ask, approvals, started, calls } = fake();
		mock.hang = true;
		const caller = new AbortController();
		const pending = host.send("side", "inspect", caller.signal);
		const ids = await started;
		const method = "item/commandExecution/requestApproval";
		const request = { ...ids, command: "pwd", cwd: "/workspace", itemId: "cmd" };
		assert.deepEqual(await ask(method, { ...request, threadId: "other" }), { decision: "decline" });
		assert.deepEqual(await ask(method, { ...request, availableDecisions: ["acceptForSession"] }), {
			decision: "decline",
		});
		assert.deepEqual(await ask("item/permissions/requestApproval", ids), { permissions: {}, scope: "turn" });
		assert.deepEqual(await ask(method, request), { decision: "accept" });
		assert.equal(approvals.length, 1);
		assert.match(approvals[0], /pwd/);
		await assert.rejects(host.send("main", "overlap", signal), /already/);
		caller.abort();
		await assert.rejects(pending, { name: "AbortError" });
		assert.deepEqual(calls.find((c) => c.method === "turn/interrupt")?.params, ids);
		await host.close();
	},
);

test("server EOF releases a waiting turn and fresh always declines approvals", { timeout: 3000 }, async () => {
	const { host, mock, started, ask, disconnect, approvals } = fake();
	mock.hang = true;
	const pending = host.send("fresh", "standalone", signal);
	const ids = await started;
	assert.deepEqual(await ask("item/commandExecution/requestApproval", { ...ids, command: "pwd" }), {
		decision: "decline",
	});
	assert.equal(approvals.length, 0);
	disconnect();
	await assert.rejects(pending, /disconnected/);
	await host.close();
});

test("abort before the turn ID is known closes only the owned RPC connection", { timeout: 3000 }, async () => {
	const { host, mock, calls } = fake();
	const original = mock.request;
	const controller = new AbortController();
	mock.request = (method, params) => {
		if (method !== "turn/start") return original(method, params);
		controller.abort();
		return new Promise(() => {});
	};
	await assert.rejects(host.send("main", "cancel", controller.signal), { name: "AbortError" });
	assert.ok(!calls.some((c) => c.method === "turn/interrupt"));
	await assert.rejects(host.send("main", "again", signal), /disconnected/);
	await host.close();
});

test("an active resume or a non-ephemeral fork never receives a prompt", async () => {
	for (const [method, kind] of [
		["thread/resume", "active"],
		["thread/fork", "idle"],
	]) {
		const { host, mock, calls } = fake({ resume: "parent" });
		const original = mock.request;
		mock.request = async (name, params) => {
			const reply = await original(name, params);
			if (name === method && reply.thread) {
				reply.thread.ephemeral = false;
				reply.thread.status.type = kind;
			}
			return reply;
		};
		await assert.rejects(host.send("side", "never-send", signal), /busy|ephemeral/);
		assert.ok(!calls.some((c) => c.method === "turn/start"));
		await host.close();
	}
});
