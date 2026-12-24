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
	const pi = { on: (name: string, handler: Parameters<typeof hooks.set>[1]) => hooks.set(name, handler) };
	const side = registerSideTurns(pi as unknown as ExtensionAPI);
	const ctx = {
		sessionManager: { getLeafId: () => "main", getBranch: () => entries },
		ui: { setStatus() {}, notify() {} },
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
	const { side, fire, turn } = session();
	fire("before_agent_start", { messageType: "user", prompt: "Main" });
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
