import { stripVTControlCharacters } from "node:util";
import type { Host, HostOptions, Rpc } from "./host.ts";

type Route = Parameters<Host["send"]>[0];
type Thread = { id: string; ephemeral: boolean; status?: { type: string } };
type Opened = { thread: Thread; isolatedDynamicTools?: boolean };
type Item = { type: string; id: string; text?: string; phase?: string; changes?: unknown[] };
type Turn = { id: string; status: string; items?: Item[] };
type Run = {
	threadId: string;
	turnId?: string;
	route: Route;
	signal: AbortSignal;
	receive(method: string, event: any): void;
	changes: Map<string, unknown[]>;
};

// Transport requests support cancellation. Turn completion is a separate notification.
function until<T>(signal: AbortSignal, promise: Promise<T>): Promise<T> {
	return new Promise((resolve, reject) => {
		const cancel = () => reject(signal.reason);
		if (signal.aborted) cancel();
		else signal.addEventListener("abort", cancel, { once: true });
		promise.then(resolve, reject).finally(() => signal.removeEventListener("abort", cancel));
	});
}

function lastAnswer(items: Item[]): string {
	const messages = items.filter((item) => item.type === "agentMessage" && item.text?.trim());
	const final = messages.findLast((item) => item.phase === "final_answer") ?? messages.findLast((item) => !item.phase);
	if (!final?.text) throw new Error("Codex returned no final answer.");
	return stripVTControlCharacters(final.text);
}

export function codex(options: HostOptions): Host {
	const rpc: Rpc = options.spawn("codex", ["app-server", "--listen", "stdio://"]);
	const lifetime = new AbortController();
	const defaults = { cwd: options.cwd, ...(options.model ? { model: options.model } : {}) };
	let initialized = false;
	let busy = false;
	let main: string | undefined;
	let side: string | undefined;
	let run: Run | undefined;
	let stopping: Promise<void> | undefined;
	const disconnected = () => lifetime.abort(new Error("Codex app-server disconnected."));
	void rpc.closed.then(disconnected, disconnected);
	function close() {
		disconnected();
		return (stopping ??= rpc.close());
	}

	rpc.onNotification((method, event) => {
		if (run && event?.threadId === run.threadId) run.receive(method, event);
	});
	rpc.onRequest(async (method, params) => {
		const active = run;
		switch (method) {
			case "item/commandExecution/requestApproval":
			case "item/fileChange/requestApproval": {
				// Only an explicit, one-time approval for a known operation on our own turn.
				if (
					!active ||
					active.signal.aborted ||
					active.route === "fresh" ||
					params.threadId !== active.threadId ||
					!active.turnId ||
					active.turnId !== params.turnId ||
					(params.availableDecisions && !params.availableDecisions.includes("accept"))
				) {
					return { decision: "decline" };
				}
				const changes = active.changes.get(params.itemId);
				if (method.includes("fileChange") ? !changes?.length : !params.command && !params.networkApprovalContext) {
					return { decision: "decline" };
				}
				const details = JSON.stringify(
					{
						route: active.route,
						kind: params.kind,
						command: params.command,
						cwd: params.cwd,
						network: params.networkApprovalContext,
						permissions: params.additionalPermissions,
						reason: params.reason,
						changes,
						grantRoot: params.grantRoot,
					},
					null,
					2,
				);
				const approved = await until(active.signal, options.confirm(details)).catch(() => false);
				return { decision: approved && active === run && !active.signal.aborted ? "accept" : "decline" };
			}
			case "item/permissions/requestApproval":
				return { permissions: {}, scope: "turn" };
			case "item/tool/requestUserInput":
				return { answers: {} };
			case "item/tool/call":
				return { success: false, contentItems: [] };
			case "mcpServer/elicitation/request":
				return { action: "decline", content: null, _meta: null };
			case "execCommandApproval":
			case "applyPatchApproval":
				return { decision: "abort" };
			default:
				throw new Error("Unsupported Codex server request.");
		}
	});

	async function release(threadId: string) {
		if (lifetime.signal.aborted || threadId === main) return;
		const signal = AbortSignal.timeout(3000);
		await until(signal, rpc.request("thread/unsubscribe", { threadId }, signal)).catch(() => {});
	}

	async function open(route: Route, signal: AbortSignal): Promise<string | undefined> {
		if (route !== "side" && side) {
			const old = side;
			side = undefined;
			await release(old);
		}
		signal.throwIfAborted();
		if (route === "fresh") {
			// Older servers ignore unknown fields. Fail closed before sending any user text.
			let result: Opened;
			try {
				result = await rpc.request<Opened>(
					"thread/start",
					{
						...defaults,
						ephemeral: true,
						isolatedDynamicTools: true,
						environments: [],
						dynamicTools: [],
						baseInstructions: "Answer the user's question directly.",
						developerInstructions: "This is a standalone question. No project context or tools are available.",
					},
					signal,
				);
			} catch (error) {
				signal.throwIfAborted();
				if (
					error instanceof Error &&
					"code" in error &&
					error.code === -32602 &&
					/unknown field.*isolatedDynamicTools|isolatedDynamicTools.*unsupported/i.test(error.message)
				)
					return;
				throw error;
			}
			if (
				result.isolatedDynamicTools !== true ||
				result.thread.ephemeral !== true ||
				!result.thread.id ||
				result.thread.id === main
			) {
				if (result.thread.ephemeral && result.thread.id) await release(result.thread.id);
				return;
			}
			return result.thread.id;
		}
		if (!main && (options.resume || route === "main")) {
			const { thread } = options.resume
				? await rpc.request<Opened>(
						"thread/resume",
						{ threadId: options.resume, excludeTurns: true, ...(options.model ? { model: options.model } : {}) },
						signal,
					)
				: await rpc.request<Opened>("thread/start", defaults, signal);
			if (
				!thread.id ||
				thread.ephemeral ||
				(options.resume && thread.id !== options.resume) ||
				(thread.status && thread.status.type !== "idle")
			)
				throw new Error("Codex main thread is unavailable or busy.");
			main = thread.id;
		}
		if (route === "main") return main!;
		if (!side) {
			// Inheriting forks preserve the parent's effective tools, configuration and environment.
			const { thread } = main
				? await rpc.request<Opened>(
						"thread/fork",
						{
							threadId: main,
							ephemeral: true,
							excludeTurns: true,
							experimentalPredictionMode: true,
						},
						signal,
					)
				: await rpc.request<Opened>("thread/start", { ...defaults, ephemeral: true }, signal);
			if (
				thread.ephemeral !== true ||
				!thread.id ||
				thread.id === main ||
				(thread.status && thread.status.type !== "idle")
			)
				throw new Error("Codex did not create an ephemeral side thread.");
			side = thread.id;
		}
		return side;
	}

	async function turn(route: Route, threadId: string, text: string, signal: AbortSignal): Promise<string> {
		signal.throwIfAborted();
		const items: Item[] = [];
		const early: [string, any][] = [];
		let settle!: (event: Turn) => void;
		const completed = new Promise<Turn>((resolve) => {
			settle = resolve;
		});
		const active: Run = {
			route,
			threadId,
			signal,
			changes: new Map(),
			receive(method, event) {
				if (method === "thread/closed") return settle({ id: "", status: "failed" });
				if (method === "turn/started") active.turnId ??= event.turn?.id;
				const id = event.turnId ?? event.turn?.id;
				if (!id) return;
				if (!active.turnId) {
					// An earlier turn may also be finishing on this connection. Wait for
					// the turn ID before consuming anything from the shared event stream.
					if (["item/started", "item/completed", "turn/completed", "error"].includes(method))
						early.push([method, event]);
					return;
				}
				if (active.turnId !== id) return;
				if (method === "item/started" && event.item?.type === "fileChange") {
					active.changes.set(event.item.id, event.item.changes);
				}
				if (method === "item/completed" && event.item?.type === "agentMessage") {
					items.push(event.item);
				}
				if (method === "turn/completed") settle(event.turn);
				if (method === "error" && event.willRetry === false) settle({ id, status: "failed" });
			},
		};
		run = active;
		try {
			const { turn: started } = await until(
				signal,
				rpc.request<{ turn: Turn }>(
					"turn/start",
					{
						threadId,
						input: [{ type: "text", text, text_elements: [] }],
					},
					signal,
				),
			);
			if (!started.id || (active.turnId && started.id !== active.turnId)) throw new Error("Unexpected Codex turn ID.");
			active.turnId = started.id;
			for (const [method, event] of early) active.receive(method, event);
			const end = started.status === "inProgress" ? await until(signal, completed) : started;
			if (end.status === "interrupted") throw new DOMException("Codex turn interrupted.", "AbortError");
			if (end.status !== "completed" || end.id !== started.id) throw new Error("Codex turn failed.");
			return lastAnswer([...items, ...(end.items ?? [])]);
		} finally {
			run = undefined;
			if (signal.aborted && !lifetime.signal.aborted) {
				// Cancellation can race the initial reply. Without an ID we cannot
				// safely interrupt this turn, so stop only this client's stdio server.
				if (active.turnId) {
					const timeout = AbortSignal.timeout(3000);
					await until(timeout, rpc.request("turn/interrupt", { threadId, turnId: active.turnId }, timeout)).catch(
						close,
					);
				} else {
					await close();
				}
			}
		}
	}

	return {
		get mainID() {
			return main;
		},
		async send(route, text, caller) {
			if (busy) throw new Error("Codex is already handling a request.");
			const signal = AbortSignal.any([caller, lifetime.signal, AbortSignal.timeout(30 * 60_000)]);
			signal.throwIfAborted();
			busy = true;
			let threadId: string | undefined;
			try {
				if (!initialized) {
					await until(
						signal,
						rpc.request(
							"initialize",
							{
								clientInfo: { name: "context_router", title: "Context Router", version: "0.1.0" },
								capabilities: { experimentalApi: true, requiredHumanApproval: true, requestAttestation: false },
							},
							signal,
						),
					);
					rpc.notify("initialized", {});
					initialized = true;
				}
				threadId = await until(signal, open(route, signal));
				signal.throwIfAborted();
				if (!threadId) {
					if (route !== "fresh" || !options.fresh)
						throw new Error(
							"Codex did not confirm fresh thread isolation. No tool-free helper is installed. Nothing was sent to the agent.",
						);
					options.status("Codex isolation unavailable. Using the on-device model for this fresh question.");
					return await until(signal, options.fresh(text, signal));
				}
				return await turn(route, threadId, text, signal);
			} finally {
				if (route === "fresh" && threadId) await release(threadId);
				busy = false;
			}
		},
		close,
	};
}
