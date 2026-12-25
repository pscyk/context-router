import { isAbsolute, join } from "node:path";
import { stripVTControlCharacters } from "node:util";
import {
	getAgentDir,
	getMarkdownTheme,
	type ExtensionAPI,
	type ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import { Box, Markdown, Text, matchesKey } from "@earendil-works/pi-tui";
import { answer } from "./answer.ts";
import { defaults, readConfig } from "./config.ts";
import {
	beforeModel,
	decide,
	ENTRY,
	isExchange,
	projectText,
	requestsAction,
	recent,
	previousReply,
	type Decision,
	type Exchange,
} from "./policy.ts";
import { classifierName, setupNotice } from "./portable.ts";
import { createClassifier, setupScript } from "./runtime.ts";
import { registerSideTurns } from "./side.ts";
import { Store } from "./store.ts";
import type { RouteClassifier } from "./types.ts";

const help = "/router status | on | off | setup | retry | main <text> | side <text> | fresh <text>";
const statusKey = "context-router";

export default function contextRouter(pi: ExtensionAPI) {
	const home = process.env.PI_CONTEXT_ROUTER_DIR || join(getAgentDir(), "context-router");
	let config = { ...defaults };
	let classifier: RouteClassifier | undefined;
	let store: Store | undefined;
	let last: Decision | undefined;
	let retry: string | undefined;
	let active: AbortController | undefined;
	let setup: AbortController | undefined;
	let warned = false;
	let invalid = false;
	const side = registerSideTurns(pi);

	function close() {
		setup?.abort();
		setup = undefined;
		side.reset();
		active?.abort();
		active = undefined;
		classifier?.close();
		classifier = undefined;
		store?.close();
		store = undefined;
		last = retry = undefined;
	}

	function log(
		ctx: ExtensionContext,
		decision: Decision,
		role: "user" | "assistant",
		text: string,
		parent = ctx.sessionManager.getLeafId(),
	) {
		if (!config.enabled || !store || !text) return;
		try {
			store.save(ctx.sessionManager.getSessionId(), parent, decision, role, text);
		} catch {
			store.close();
			store = undefined;
			ctx.ui.notify("Router history paused. SQLite could not save this message.", "warning");
		}
	}

	pi.on("session_start", (_event, ctx) => {
		close();
		ctx.ui.setStatus(statusKey, undefined);
		warned = invalid = false;
		if (!isAbsolute(home)) {
			invalid = true;
			config = { ...defaults, enabled: false };
			ctx.ui.notify("Router disabled. PI_CONTEXT_ROUTER_DIR must be an absolute path.", "warning");
			return;
		}
		try {
			config = readConfig(home);
		} catch {
			invalid = true;
			config = { ...defaults, enabled: false };
			ctx.ui.notify(`Router disabled. Check ${join(home, "config.json")} and /reload.`, "warning");
			return;
		}
		if (!ctx.hasUI || !config.saveHistory || !ctx.sessionManager.getSessionFile()) return;
		try {
			store = new Store(home);
		} catch {
			ctx.ui.notify("Router history unavailable. Check the SQLite directory.", "warning");
		}
	});
	pi.on("session_shutdown", close);
	pi.on("session_tree", () => {
		side.reset();
		active?.abort();
		last = retry = undefined;
	});

	pi.registerEntryRenderer<Exchange>(ENTRY, ({ data }, _options, theme) => {
		if (!isExchange(data) || data.native) return;
		const box = new Box(1, 1, (line) => theme.bg("customMessageBg", line));
		const tag = theme.fg("accent", theme.bold(data.route === "side" ? "Side" : "Fresh"));
		box.addChild(new Text(`${tag} · read-only   ${stripVTControlCharacters(data.question)}`, 0, 0));
		box.addChild(new Markdown(stripVTControlCharacters(data.answer), 0, 0, getMarkdownTheme()));
		return box;
	});

	// Use Pi's normal message events for the optional SQLite copy. Only visible
	// text is recorded. Tool calls, images and private reasoning stay out.
	pi.on("message_end", ({ message }, ctx) => {
		// Pi calls message_end before appending the message. The current leaf is its parent.
		if (message.role === "user" && !side.decision) {
			retry = undefined;
			if (last?.route !== "main") last = { route: "main", reason: "Pi" };
		}
		if (!store || !config.enabled || (message.role !== "user" && message.role !== "assistant")) return;
		const text =
			typeof message.content === "string"
				? message.content
				: message.content
						.filter((c) => c.type === "text")
						.map((c) => c.text)
						.join("\n");
		const decision: Decision = side.decision ?? (last?.route === "main" ? last : { route: "main", reason: "Pi" });
		log(ctx, decision, message.role, text);
	});

	async function classify(ctx: ExtensionContext, message: string, signal: AbortSignal): Promise<Decision> {
		const task = requestsAction(message);
		const project = task ? "" : projectText(ctx);
		const direct = beforeModel(message, project, task);
		if (direct) return direct;
		if (task && (!config.sideTools || !pi.getActiveTools().length)) {
			return { route: "main", reason: "side tools unavailable" };
		}
		try {
			classifier ??= createClassifier(config, home, ctx);
			const input = task
				? { task: true, project: "", previous: "-", message }
				: { project, previous: previousReply(ctx), message };
			const prediction = await classifier.classify(input, signal);
			warned = false;
			const decision = decide(prediction, config.minScore, config.minMargin);
			if (task && decision.route === "fresh") return { route: "main", reason: "task needs tools", prediction };
			return decision;
		} catch (e) {
			if (!warned && !signal.aborted) {
				ctx.ui.notify(
					`Router kept this on main. ${e instanceof Error ? e.message : "Classification failed."}`,
					"warning",
				);
				warned = true;
			}
			return { route: "main", reason: "classifier unavailable" };
		}
	}

	async function intercept(ctx: ExtensionContext, message: string, manual?: "side" | "fresh"): Promise<boolean> {
		const controller = new AbortController();
		const { signal } = controller;
		active = controller;
		const off =
			ctx.mode === "tui"
				? ctx.ui.onTerminalInput((data) => {
						if (matchesKey(data, "escape")) {
							controller.abort();
							return { consume: true };
						}
					})
				: undefined;
		try {
			ctx.ui.setStatus(statusKey, "Routing…");
			const decision: Decision = manual ? { route: manual, reason: "manual" } : await classify(ctx, message, signal);
			if (signal.aborted) return true;
			last = decision;
			const { route } = decision;
			if (route === "main") {
				retry = undefined;
				return false;
			}
			if (route === "side" && config.sideTools && pi.getActiveTools().length) {
				// Pass through to the existing Pi agent. Never automatically replay
				// an action-capable side turn with /router retry.
				retry = undefined;
				side.schedule(message, decision);
				return false;
			}
			retry = message;
			ctx.ui.setStatus(statusKey, `${route} · read-only · Esc to cancel`);
			const reply = await answer(ctx, {
				route,
				message,
				history: route === "side" ? recent(ctx) : [],
				signal,
			});
			if (signal.aborted) return true;
			const parent = ctx.sessionManager.getLeafId();
			pi.appendEntry<Exchange>(ENTRY, { route, question: message, answer: reply });
			if (ctx.mode === "rpc") ctx.ui.notify(`${route} · read-only\n${reply}`, "info");
			log(ctx, decision, "user", message, parent);
			log(ctx, decision, "assistant", reply, parent);
			return true;
		} catch {
			// A failed side call must never silently retry with the coding agent's tools.
			if (!signal.aborted) {
				retry = message;
				ctx.ui.notify(
					"Could not answer. Check the Pi model or use /router retry to send the question to main.",
					"error",
				);
			}
			return true;
		} finally {
			off?.();
			if (active === controller) {
				active = undefined;
				ctx.ui.setStatus(statusKey, undefined);
				if (signal.aborted) {
					last = retry = undefined;
					ctx.ui.notify("Router cancelled.", "info");
				}
			}
		}
	}

	pi.on("input", async (event, ctx) => {
		if (!ctx.hasUI) return { action: "continue" };
		// A failed Pi preflight can return to idle without agent_settled.
		if (ctx.isIdle() && event.source !== "extension") side.reset();
		if (event.source === "extension") {
			// Never swallow another extension's input or append a late side reply to its turn.
			active?.abort();
			return { action: "continue" };
		}

		// Pi remains idle during our separate call. Check our own lock first,
		// including when automatic routing is off but a manual question is pending.
		if (setup || active || side.decision) {
			ctx.ui.notify(
				setup
					? "Laya setup in progress. Resend when ready."
					: "Router busy. Wait or cancel with Esc, then resend your message.",
				"warning",
			);
			if (ctx.mode === "tui" && event.text) ctx.ui.setEditorText(event.text);
			return { action: "handled" };
		}
		const message = event.text.trim();
		if (!message && !event.images?.length) return { action: "continue" };
		if (!config.enabled || event.images?.length || event.streamingBehavior || !ctx.isIdle() || /^[!/]/.test(message)) {
			last = retry = undefined;
			return { action: "continue" };
		}
		return (await intercept(ctx, message)) ? { action: "handled" } : { action: "continue" };
	});

	pi.registerCommand("router", {
		description: "Inspect or override context routing. " + help,
		handler: async (args, ctx) => {
			const [, command = "status", text = ""] = /^(\S+)(?:\s+([\s\S]+))?$/.exec(args.trim()) ?? [];
			if (ctx.isIdle()) side.reset();
			if (command === "status") {
				const detail = last ? `Last route: ${last.route} (${last.reason})` : "No routed turns yet.";
				const timing = last?.prediction ? ` · ${Math.round(last.prediction.ms)} ms` : "";
				ctx.ui.notify(
					`Router ${config.enabled ? "on" : "off"} · ${classifierName(config, home)} · Side tools ${config.sideTools ? "on" : "off"} · SQLite ${store && config.enabled ? "on" : "off"}\n${detail}${timing}\n${help}`,
					"info",
				);
				return;
			}
			if (setup) return ctx.ui.notify("Laya setup is already running.", "warning");
			if (active || !ctx.isIdle()) return ctx.ui.notify("Wait for the current answer to finish.", "warning");
			if (invalid) return ctx.ui.notify("Fix the router path or config, then /reload.", "warning");
			if (command === "on" || command === "off") {
				config.enabled = command === "on";
				if (!config.enabled) {
					classifier?.close();
					classifier = undefined;
					last = retry = undefined;
				}
				ctx.ui.notify(`Router ${command} for this session.`, "info");
			} else if (command === "setup") {
				const notice = setupNotice(config);
				if (notice) return ctx.ui.notify(notice, "info");
				classifier?.close();
				classifier = undefined;
				const controller = new AbortController();
				setup = controller;
				try {
					ctx.ui.notify("Preparing English Laya MLX with uv…", "info");
					const result = await pi.exec("/bin/sh", [setupScript, home], { timeout: 600_000, signal: controller.signal });
					if (controller.signal.aborted) return;
					warned = false;
					ctx.ui.notify(
						result.code === 0
							? "English Laya MLX is ready."
							: "Laya setup failed. Check uv and run setup.sh for details.",
						result.code === 0 ? "info" : "error",
					);
				} finally {
					if (setup === controller) setup = undefined;
				}
			} else if (command === "main" || command === "retry") {
				const prompt = command === "main" ? text : retry;
				if (!prompt) return ctx.ui.notify(command === "retry" ? "No diverted question to retry." : help, "warning");
				last = { route: "main", reason: command };
				retry = undefined;
				pi.sendUserMessage(prompt);
			} else if ((command === "side" || command === "fresh") && text && ctx.hasUI) {
				if (!(await intercept(ctx, text.trim(), command))) pi.sendUserMessage(text);
			} else {
				ctx.ui.notify(help, "info");
			}
		},
	});
}
