import assert from "node:assert/strict";
import test from "node:test";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { registerSideTurns } from "../side.ts";

function session() {
	const entries = [
		{ id: "main", type: "message", message: { role: "user", content: "Project" } },
		{ id: "u", type: "message", message: { role: "user", content: "Side request" } },
		{ id: "x", type: "custom_message", customType: "test", content: "Side hook data" },
		{ id: "a", type: "message", message: { role: "assistant", content: [], stopReason: "aborted" } },
	];
	const hooks = new Map<
		string,
		(
			event: object,
			ctx: object,
		) => { entries?: { targetId?: string; customType?: string }[]; messages?: unknown[] } | undefined
	>();
	const saved: unknown[] = [];
	const statuses: (string | undefined)[] = [];
	const pi = {
		appendEntry: (_type: string, data: unknown) => saved.push(data),
		on: (name: string, handler: Parameters<typeof hooks.set>[1]) => hooks.set(name, handler),
	};
	const side = registerSideTurns(pi as unknown as ExtensionAPI);
	const ctx = {
		sessionManager: { getLeafId: () => "main", getBranch: () => entries },
		ui: {
			setStatus(_key: string, status?: string) {
				statuses.push(status);
			},
			notify() {},
		},
	};
	const fire = (name: string, event: object) => hooks.get(name)!(event, ctx);
	side.schedule("Side request", { route: "side", reason: "manual" });
	fire("before_agent_start", { messageType: "user", prompt: "Transformed side request" });
	const contextEntries = entries.map((sourceEntry) => ({
		sourceEntry,
		messages: [sourceEntry.message ?? { role: "custom", content: sourceEntry.content }],
	}));
	return {
		side,
		saved,
		statuses,
		fire,
		contextEntries,
		turn: { entries: [], context: { contextEntries }, messageEntryId: "a", toolResultEntryIds: [] },
	};
}

test("an aborted turn hides its transformed prompt, injected hook message, and assistant without touching main", () => {
	const { side, fire, turn } = session();
	const result = fire("turn_end", { ...turn, outcome: "aborted" });
	assert.deepEqual(
		result?.entries?.map((e) => e.targetId),
		["u", "x", "a"],
	);
	fire("agent_settled", { aborted: true });
	assert.equal(side.decision, undefined);
	assert.equal(fire("context", { messages: [] }), undefined);
});

test("a failed preflight cannot remove a subsequent main turn", () => {
	const { side, fire, turn, statuses } = session();
	assert.equal(statuses.at(-1), "Side · Pi tools");
	fire("before_agent_start", { messageType: "user", prompt: "Main" });
	assert.equal(statuses.at(-1), undefined);
	assert.equal(side.decision, undefined);
	assert.equal(fire("turn_end", turn), undefined);
});

test("automatic retry sees the original question but no failed output or placeholder", () => {
	const { fire, turn } = session();
	const entries = fire("turn_end", { ...turn, outcome: "error" })?.entries;
	const marker = entries?.at(-1);
	assert.ok(marker?.customType);
	const messages = fire("context", { messages: [{ role: "custom", customType: marker.customType }] })?.messages;
	assert.deepEqual(messages, [
		{ role: "user", content: "Side request" },
		{ role: "custom", content: "Side hook data" },
	]);
	const contextEntries = [{ sourceEntry: { ...marker, id: "retry" }, messages: [{}] }];
	for (const outcome of ["error", "aborted", "completed"]) {
		if (outcome === "completed") fire("agent_settled", { aborted: true });
		const cleared = fire("agent_before_settle", { outcome, entries: [], context: { contextEntries } });
		assert.deepEqual(cleared?.entries, [{ type: "context_edit", targetId: "retry", replacement: null }]);
	}
});

test("an error after tool narration never turns that narration into an answer", () => {
	const { fire, turn, contextEntries, saved } = session();
	const toolRound = {
		sourceEntry: { id: "a", type: "message" },
		messages: [
			{ role: "assistant", stopReason: "toolUse", content: [{ type: "text", text: "I'll run the test now" }] },
		],
	};
	fire("turn_end", {
		...turn,
		outcome: "completed",
		context: { contextEntries: [...contextEntries.slice(0, -1), toolRound] },
	});
	fire("turn_end", {
		...turn,
		outcome: "error",
		messageEntryId: "b",
		context: {
			contextEntries: [
				{
					sourceEntry: { id: "b", type: "message" },
					messages: [{ role: "assistant", stopReason: "error", content: [] }],
				},
			],
		},
	});
	fire("agent_settled", { aborted: false });
	assert.deepEqual(saved, []);
});

test("the first request after interrupted backoff strips the retry marker even with no prior side history", () => {
	const { fire, turn, side } = session();
	const error = fire("turn_end", { ...turn, outcome: "error" });
	const marker = { role: "custom", customType: error?.entries?.at(-1)?.customType };
	fire("agent_settled", { aborted: true });
	side.schedule("New side", { route: "side", reason: "manual" });
	fire("before_agent_start", { messageType: "user", prompt: "New side" });
	const next = { role: "user", content: "New side" };
	assert.deepEqual(fire("context", { messages: [marker, next] })?.messages, [next]);
});
