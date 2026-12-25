import { fileURLToPath } from "node:url";
import { Plugin } from "@opencode/plugin";
import type { SessionRequest, SessionContext } from "@opencode/plugin/promise/session";
import type { Decision } from "../policy.ts";
import { classify, filterRequest, history, routeOf } from "./routes.ts";
import { localRouter } from "./local.ts";

const help = "/router setup | status | on | off | main <text> | side <text> | fresh <text>";

export default Plugin.define({
	id: "opencode-context-router",
	async setup(ctx) {
		// The source tree shares Pi's worker. The built directory ships its own copy.
		const path = import.meta.url.endsWith("/index.ts") ? "../worker.py" : "./worker.py";
		const { config, classifier, error, setup, name, issue } = localRouter(
			fileURLToPath(new URL(path, import.meta.url)),
		);
		const read = async (sessionID: string) => history(await ctx.session.context({ sessionID }));
		const enabled = (metadata?: Record<string, unknown>) => {
			const override = metadata?.contextRouterEnabled;
			return !error && (typeof override === "boolean" ? override : config.enabled);
		};

		// Own one decision per admitted prompt. The host persists its metadata
		// through reloads, restarts and forks. No session transcript is rewritten.
		await ctx.session.hook("prompt", async (event) => {
			const { sessionID, prompt } = event;
			const requested = event.metadata?.contextRouterForce;
			const info = await ctx.session.get({ sessionID });
			const auto = enabled(info.metadata);
			const state = await read(sessionID);
			const plain = !(prompt.files?.length || prompt.agents?.length || prompt.skills?.length);
			let decision: Decision = { route: "main", reason: auto ? "attachment or skill" : (error ?? "disabled") };
			if (info.parentID && !info.fork) decision = { route: "main", reason: "subagent" };
			else if (plain && prompt.text.trim()) {
				if (requested === "main" || requested === "side" || requested === "fresh")
					decision = { route: requested, reason: "manual" };
				else if (auto) decision = await classify(prompt.text.trim(), state, config, classifier);
			}
			// Finish a side tool sequence before admitting any new instructions.
			const last = state.prompts.at(-1);
			if (decision.route !== "main" || (last && last.route !== "main")) event.delivery = "queue";
			event.metadata = {
				...event.metadata,
				contextRouter: {
					v: 1,
					enabled: auto,
					route: decision.route,
					reason: decision.reason,
					...(decision.prediction ? { ms: Math.round(decision.prediction.ms) } : {}),
				},
			};
		});

		async function filter(
			event: SessionRequest & Partial<Pick<SessionContext, "tools">>,
			kind: "context" | "compaction" | "generate",
		) {
			const result = filterRequest(event.messages, await read(event.sessionID), kind, config.sideTools);
			event.messages = result.messages;
			if (result.fresh) event.system = [];
			if (result.noTools) event.tools = {};
		}
		await ctx.session.hook("context", (event) => filter(event, "context"));
		await ctx.session.hook("compaction", (event) => filter(event, "compaction"));
		await ctx.session.hook("generate", (event) => filter(event, "generate"));
		await ctx.session.hook("title", async (event) => {
			// The title hook receives a flattened transcript without route metadata.
			// Don't forward that text when only part of the conversation is relevant.
			const { prompts } = await read(event.sessionID);
			if (prompts.some((p) => p.route !== "main")) {
				event.result = prompts.some((p) => p.route === "main") ? "Project session" : "Side conversation";
			}
		});

		// Settings are per session. Status and toggles never submit a synthetic
		// user message, wake the agent, or trigger a provider request.
		await ctx.command.transform((editor) => {
			editor.add({
				name: "router",
				description: help,
				execute: async ({ sessionID, delivery, prompt }) => {
					const [, action = "status", text = ""] = /^(\S+)(?:\s+([\s\S]+))?$/.exec(prompt.text.trim()) ?? [];
					if ((action === "main" || action === "side" || action === "fresh") && text) {
						if (prompt.files?.length || prompt.agents?.length || prompt.skills?.length)
							throw new Error(
								"Router overrides accept text only. Send attachments, mentions and skills directly on main.",
							);
						await ctx.session.prompt({
							...prompt,
							sessionID,
							delivery,
							text,
							metadata: { contextRouterForce: action },
						});
						return;
					}
					if (!["on", "off", "status", "setup"].includes(action) || text) throw new Error(help);
					const notice = action === "setup" ? await setup() : undefined;
					const info = await ctx.session.get({ sessionID });
					const state = await ctx.session.context({ sessionID });
					const previous = state.findLast((m) => m.type === "user");
					const route = routeOf(previous?.metadata);
					const toggle = action === "on" || action === "off";
					const auto = toggle ? !error && action === "on" : enabled(info.metadata);
					const status =
						error ??
						notice ??
						issue() ??
						`${name()} ${auto ? "on" : "off"} · tools ${config.sideTools ? "on" : "off"}${route ? " · last " + route : ""}`;
					await ctx.session.update({
						sessionID,
						metadata: {
							...info.metadata,
							...(toggle ? { contextRouterEnabled: auto } : {}),
							contextRouterStatus: { messageID: previous?.id ?? "", text: status },
						},
					});
				},
			});
		});
		return () => classifier.close();
	},
});
