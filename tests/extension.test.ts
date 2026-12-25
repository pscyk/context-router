import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test, type TestContext } from "node:test";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { supportsLaya } from "../portable.ts";
import contextRouter from "../index.ts";

function fixture(t: TestContext, relative = false) {
	const home = mkdtempSync(join(tmpdir(), "pi-router-ui-"));
	writeFileSync(join(home, "config.json"), JSON.stringify({ saveHistory: true, sideTools: false }));
	type Handler = (data: unknown, ctx: ExtensionContext) => unknown;
	const hooks = new Map<string, Handler>();
	const notices: string[] = [];
	let finishSetup!: () => void;
	const setup = new Promise((resolve) => {
		finishSetup = () => resolve({ code: 0 });
	});
	const sent: string[] = [];
	const entries: unknown[] = [];
	let key: ((data: string) => unknown) | undefined;
	let complete: () => void;
	const pending = new Promise((resolve) => {
		complete = () => resolve({ stopReason: "stop", content: [{ type: "text", text: "test reply" }] });
	});
	const ctx = {
		mode: "tui",
		hasUI: true,
		isIdle: () => true,
		model: { maxTokens: 64 },
		sessionManager: {
			getSessionFile: () => "temp.jsonl",
			getSessionId: () => "S",
			getLeafId: () => null,
			getBranch: () => [],
			buildSessionProjection: () => ({ messages: [] }),
		},
		modelRegistry: { streamSimple: () => ({ result: () => pending }) },
		ui: {
			onTerminalInput(fn: typeof key) {
				key = fn;
				return () => {
					key = undefined;
				};
			},
			setStatus() {},
			setEditorText() {},
			notify: (s: string) => notices.push(s),
		},
	} as unknown as ExtensionContext;
	const previous = process.env.PI_CONTEXT_ROUTER_DIR;
	process.env.PI_CONTEXT_ROUTER_DIR = relative ? "relative-folder" : home;
	try {
		contextRouter({
			on: (event: string, fn: Handler) => hooks.set(event, fn),
			registerCommand: (_name: string, opts: { handler: Handler }) => hooks.set("command", opts.handler),
			registerEntryRenderer() {},
			exec: () => setup,
			appendEntry: (_name: string, data: unknown) => entries.push(data),
			sendUserMessage: (text: string) => sent.push(text),
		} as unknown as ExtensionAPI);
	} finally {
		if (previous === undefined) delete process.env.PI_CONTEXT_ROUTER_DIR;
		else process.env.PI_CONTEXT_ROUTER_DIR = previous;
	}
	const fire = (name: string, data: unknown) => hooks.get(name)!(data, ctx);
	fire("session_start", {});
	t.after(() => {
		fire("session_shutdown", {});
		rmSync(home, { recursive: true, force: true });
	});
	return { fire, finishSetup, notices, sent, entries, home, key: (s: string) => key?.(s), resolve: () => complete() };
}

test("manual question holds the input lock while automatic routing and history are off", async (t) => {
	const ui = fixture(t);
	await ui.fire("command", "off");
	const turn = ui.fire("command", "fresh First question");
	for (const input of [
		{ text: "image", images: [{}] },
		{ text: "/template" },
		{ text: "!echo test" },
		{ text: "normal" },
	]) {
		assert.deepEqual(await ui.fire("input", input), { action: "handled" });
	}
	ui.resolve();
	await turn;
	assert.equal(ui.entries.length, 1);
	const db = new DatabaseSync(join(ui.home, "routes.sqlite"), { readOnly: true });
	assert.equal(db.prepare("SELECT count(*) AS n FROM messages").get()?.n, 0);
	db.close();
	await ui.fire("input", { text: " " });
	await ui.fire("command", "retry");
	assert.deepEqual(ui.sent, ["First question"]);
});

test("Kitty Escape cancels the pending answer without leaking it into the transcript", async (t) => {
	const ui = fixture(t);
	const turn = ui.fire("command", "side Explain it");
	assert.deepEqual(ui.key("\x1b[27u"), { consume: true });
	ui.resolve();
	await turn;
	assert.equal(ui.entries.length, 0);
	assert.deepEqual(ui.sent, []);
	assert.deepEqual(await ui.fire("input", { text: "New project" }), { action: "continue" });
});

test("relative data paths disable the extension before it can create a database", async (t) => {
	const ui = fixture(t, true);
	assert.match(ui.notices[0], /absolute path/);
	await ui.fire("command", "on");
	await ui.fire("command", "status");
	assert.match(ui.notices.at(-1)!, /Router off.*SQLite off/);
});

test("setup holds the input lock and releases it after the installer finishes", async (t) => {
	const ui = fixture(t);
	await ui.fire("command", "status");
	assert.match(ui.notices.at(-1)!, /Router on · rules/);
	const setup = ui.fire("command", "setup");
	if (!supportsLaya) {
		await setup;
		assert.match(ui.notices.at(-1)!, /optional Laya MLX/i);
		assert.deepEqual(await ui.fire("input", { text: "New project" }), { action: "continue" });
		return;
	}
	assert.deepEqual(await ui.fire("input", { text: "Check these logs." }), { action: "handled" });
	assert.match(ui.notices.at(-1)!, /setup in progress/);
	await ui.fire("command", "setup");
	assert.match(ui.notices.at(-1)!, /already running/);
	ui.finishSetup();
	await setup;
	assert.deepEqual(await ui.fire("input", { text: "New project" }), { action: "continue" });
});
