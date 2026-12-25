import { stripVTControlCharacters } from "node:util";
import type { Host, HostOptions, Rpc } from "./host.ts";

type Turn = {
	sessionId: string;
	signal: AbortSignal;
	text: string;
	tools: Map<string, Record<string, unknown>>;
};
const cancelled = { outcome: { outcome: "cancelled" } };

// ACP permission requests may supply only a toolCallId. Preserve the description
// sent by the earlier tool_call update, and never choose a persistent grant.
async function permission(turn: Turn, request: any, confirm: HostOptions["confirm"]) {
	const call = request.toolCall;
	const choices = Array.isArray(request.options) ? request.options : [];
	const find = (kind: string) => choices.find((o: any) => o?.kind === kind && typeof o.optionId === "string");
	const allow = find("allow_once");
	const deny = find("reject_once");
	if (!call?.toolCallId || turn.signal.aborted) return cancelled;
	const details = { ...turn.tools.get(call.toolCallId), ...call };
	let choice = deny;
	if (allow && (details.title || details.rawInput || details.content?.length)) {
		const description = JSON.stringify(
			{
				title: details.title,
				kind: details.kind,
				locations: details.locations,
				input: details.rawInput,
				content: details.content,
			},
			null,
			2,
		);
		if (await confirm(description)) choice = allow;
	}
	if (!choice || turn.signal.aborted) return cancelled;
	return { outcome: { outcome: "selected", optionId: choice.optionId } };
}

export function antigravity(options: HostOptions): Host {
	const workspace = { cwd: options.cwd, mcpServers: [] };
	let rpc: Rpc | undefined;
	let capabilities: any;
	let mainID = options.resume;
	let sideID: string | undefined;
	let active: Turn | undefined;
	let busy = false;
	let closed = false;

	function listen(client: Rpc) {
		client.onRequest(async (method, params) => {
			if (method !== "session/request_permission") throw new Error("Unsupported ACP client request");
			if (!active || client !== rpc || params?.sessionId !== active.sessionId) return cancelled;
			return permission(active, params, options.confirm);
		});
		client.onNotification((method, params) => {
			if (client !== rpc || method !== "session/update" || !active || active.sessionId !== params?.sessionId) return;
			const u = params.update;
			if (u?.sessionUpdate === "agent_message_chunk" && u.content?.type === "text") {
				active.text += u.content.text;
			} else if (u?.sessionUpdate === "tool_call" || u?.sessionUpdate === "tool_call_update") {
				active.tools.set(u.toolCallId, { ...active.tools.get(u.toolCallId), ...u });
				if (u.title) options.status(stripVTControlCharacters(u.title));
			}
		});
		client.closed.then(() => {
			if (rpc === client) rpc = undefined;
		});
	}

	async function connect(signal: AbortSignal): Promise<Rpc> {
		if (rpc) return rpc;
		const client = options.spawn("agy", ["acp", "--stdio"]);
		rpc = client;
		sideID = undefined;
		listen(client);
		const result = await client.request("initialize", { protocolVersion: 1, clientCapabilities: {} }, signal);
		if (result?.protocolVersion !== 1) throw new Error("Antigravity requires ACP v1");
		capabilities = result.agentCapabilities ?? {};
		if (mainID) {
			const method = capabilities.sessionCapabilities?.resume ? "session/resume" : "session/load";
			if (method === "session/load" && !capabilities.loadSession)
				throw new Error("Antigravity cannot reopen this conversation");
			// History replay from session/load runs before a turn becomes active.
			await client.request(method, { ...workspace, sessionId: mainID }, signal);
		}
		return client;
	}

	function endSide() {
		if (sideID && capabilities?.sessionCapabilities?.close) {
			void rpc?.request("session/close", { sessionId: sideID }).catch(() => {});
		}
		sideID = undefined;
	}

	async function session(client: Rpc, side: boolean, signal: AbortSignal) {
		if (!side) endSide();
		const current = side ? sideID : mainID;
		if (current) return current;
		const fork = side && !!mainID;
		if (fork && !capabilities.sessionCapabilities?.fork) {
			throw new Error("This Antigravity CLI lacks session/fork. No prompt was sent.");
		}
		const { sessionId } = fork
			? await client.request("session/fork", { ...workspace, sessionId: mainID }, signal)
			: await client.request("session/new", workspace, signal);
		if (typeof sessionId !== "string" || !sessionId || (side && sessionId === mainID)) {
			throw new Error("Antigravity returned an invalid conversation ID");
		}
		if (side) sideID = sessionId;
		else mainID = sessionId;
		return sessionId;
	}

	return {
		get mainID() {
			return mainID;
		},
		async send(route, text, signal) {
			signal.throwIfAborted();
			if (closed || busy) throw new Error(closed ? "Antigravity closed" : "Antigravity busy");
			busy = true;
			try {
				// Even a new ACP workspace inherits tools and global customizations.
				if (route === "fresh") {
					endSide();
					if (!options.fresh)
						throw new Error(
							"Antigravity fresh needs a tool-free model. No fresh helper is installed. Nothing was sent to the agent.",
						);
					return await options.fresh(text, signal);
				}
				const client = await connect(signal);
				const sessionId = await session(client, route === "side", signal);
				if (options.model) await client.request("session/set_model", { sessionId, modelId: options.model }, signal);
				signal.throwIfAborted();
				active = { sessionId, signal, text: "", tools: new Map() };
				const cancel = () => client.notify("session/cancel", { sessionId });
				signal.addEventListener("abort", cancel, { once: true });
				try {
					const result = await client.request(
						"session/prompt",
						{ sessionId, prompt: [{ type: "text", text }] },
						signal,
					);
					signal.throwIfAborted();
					if (result?.stopReason === "cancelled") throw new DOMException("Antigravity cancelled", "AbortError");
					if (result?.stopReason !== "end_turn") throw new Error("Antigravity stopped before finishing");
					return active.text;
				} finally {
					signal.removeEventListener("abort", cancel);
					active = undefined;
				}
			} catch (e) {
				// Drop any partially initialized client or in-flight updates. Never
				// silently retry an operation or deliver a failed fork to main.
				if (route !== "fresh" && rpc) {
					const failed = rpc;
					rpc = undefined;
					await failed.close().catch(() => {});
				}
				throw e;
			} finally {
				busy = false;
			}
		},
		async close() {
			closed = true;
			if (active) rpc?.notify("session/cancel", { sessionId: active.sessionId });
			await rpc?.close();
			rpc = undefined;
		},
	};
}
