import { execFile } from "node:child_process";
import { createInterface } from "node:readline/promises";
import { stripVTControlCharacters, parseArgs, promisify } from "node:util";
import { fileURLToPath } from "node:url";
import { isAbsolute, join } from "node:path";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { readConfig } from "../config.ts";
import { portableClassifier, classifierName, hasLaya } from "../portable.ts";
import { hostCommand } from "./executable.ts";
import { antigravity } from "./antigravity.ts";
import { codex } from "./codex.ts";
import { Conversation } from "./router.ts";
import { localFresh } from "./fresh.ts";
import type { Route } from "../types.ts";
import type { Host, HostOptions } from "./host.ts";
import { spawnRpc } from "./rpc.ts";

const [bin, ...args] = process.argv.slice(2);
const program = bin + "-router";
const here = fileURLToPath(new URL("../", import.meta.url));
const data =
	process.env.CONTEXT_ROUTER_DIR ||
	(process.platform === "win32" && process.env.LOCALAPPDATA
		? join(process.env.LOCALAPPDATA, "context-router")
		: join(homedir(), ".local", "share", "context-router"));
const commandHelp = "/router status | on | off | main <text> | side <text> | fresh <text> · /quit";
const clean = (s: string) => stripVTControlCharacters(s).replace(/[\x00-\x08\x0b-\x1f\x7f]/g, "");
const status = (s: string) => process.stderr.write(clean(s) + "\n");
const usage = `Usage: ${program} [--resume ID] [--model MODEL] [--route main|side|fresh] [message]

With a terminal and no message, start a routed conversation. Otherwise read
one message from arguments or stdin. Host tools can affect workspace files.
Noninteractive clients decline requests for additional permissions.

  --doctor       Check installation locally without sending a prompt
  --classify     Preview the route using the configured classifier. No agent is started.
  --resume ID    Resume this host's main session
  --model MODEL  Choose the agent model
  --route NAME   Override a single message's route

${commandHelp}`;

async function main() {
	if (bin !== "codex" && bin !== "agy") throw new Error("Use codex-router or agy-router.");
	const { values, positionals } = parseArgs({
		args,
		allowPositionals: true,
		options: {
			classify: { type: "boolean" },
			doctor: { type: "boolean" },
			help: { type: "boolean", short: "h" },
			route: { type: "string" },
			resume: { type: "string" },
			model: { type: "string" },
		},
	});
	if (values.help) {
		console.log(usage);
		return;
	}
	if (!isAbsolute(data)) throw new Error("CONTEXT_ROUTER_DIR must be an absolute path.");
	if (values.resume !== undefined && !/^[a-zA-Z0-9_-]+$/.test(values.resume))
		throw new Error("Invalid main session ID.");
	const override = values.route;
	if (override !== undefined && override !== "main" && override !== "side" && override !== "fresh")
		throw new Error("Choose main, side, or fresh.");
	if (values.doctor && values.classify) throw new Error("Choose either --doctor or --classify.");
	let config;
	try {
		config = readConfig(data);
	} catch {
		throw new Error("Cannot read routing settings. Check config.json in the router data directory.");
	}
	const name = classifierName(config, data);
	if (name === "laya" && !hasLaya(data)) {
		throw new Error("Laya is unavailable in the client data directory. Use auto or rules, or set up Laya first.");
	}
	const model = portableClassifier(config, data, join(here, "worker.py"));
	const interactive = !!process.stdin.isTTY && !positionals.length && !values.classify && !values.doctor;
	const terminal = interactive
		? createInterface({ input: process.stdin, output: process.stderr, historySize: 0 })
		: undefined;
	let active: AbortController | undefined;
	let host: Host | undefined;
	const lifetime = new AbortController();
	let ended = false;
	let tail = Promise.resolve();
	const local =
		process.platform === "darwin" && existsSync(join(here, "fresh"))
			? (text: string, signal: AbortSignal) => localFresh(here, text, signal)
			: undefined;
	async function confirm(details: string) {
		if (!terminal || !active || ended) return false;
		const signal = active.signal;
		let answer = false;
		tail = tail
			.then(async () => {
				if (signal.aborted || ended) return;
				status("\nPermission requested\n" + details);
				const input = await terminal.question("Allow once? Type yes to approve [no] ", { signal });
				answer = input.trim() === "yes" && !signal.aborted;
			})
			.catch(() => {});
		await tail;
		return answer;
	}
	function connect() {
		const options: HostOptions = {
			cwd: process.cwd(),
			resume: values.resume,
			model: values.model,
			spawn(host, args) {
				const cmd = hostCommand(host, args);
				return spawnRpc(cmd.bin, cmd.args);
			},
			confirm,
			status,
			fresh: local,
		};
		return bin === "codex" ? codex(options) : antigravity(options);
	}
	const conversation = new Conversation(
		model,
		{
			send(route, text, signal) {
				host ??= connect();
				return host.send(route, text, signal);
			},
			async close() {
				await host?.close();
			},
		},
		values.classify ? "preview" : values.resume ? "resume" : "new",
		config,
	);
	function end() {
		ended = true;
		lifetime.abort();
		active?.abort();
		terminal?.close();
	}
	function interrupt() {
		if (active) active.abort();
		else end();
	}
	terminal?.on("SIGINT", interrupt);
	terminal?.on("close", () => {
		ended = true;
		lifetime.abort();
		active?.abort();
	});
	process.on("SIGINT", interrupt);
	process.on("SIGTERM", end);

	const route: Route | undefined = override;
	async function send(message: string, forced: Route | undefined = route) {
		active = new AbortController();
		const scope = AbortSignal.any([active.signal, AbortSignal.timeout(30 * 60_000)]);
		try {
			if (values.classify) {
				const decision = await conversation.classify(message, scope);
				console.log(JSON.stringify({ route: decision.route, reason: decision.reason, ms: decision.prediction?.ms }));
				return;
			}
			const reply = await conversation.send(
				message,
				scope,
				(choice) => {
					const dest = bin === "agy" && choice.route === "fresh" ? (local ? "Apple on device" : "unavailable") : bin;
					status("[" + choice.route + " · " + dest + "]");
				},
				forced,
			);
			console.log(clean(reply));
		} finally {
			active.abort();
			active = undefined;
		}
	}
	function session() {
		if (host?.mainID && /^[a-zA-Z0-9_-]+$/.test(host.mainID))
			status("Resume with " + program + " --resume " + host.mainID);
	}
	try {
		if (values.doctor) {
			const cmd = hostCommand(bin, ["--version"]);
			const version = await promisify(execFile)(cmd.bin, cmd.args, { timeout: 12000 });
			const localOK =
				local &&
				(await localFresh(here, "", AbortSignal.timeout(8000), true).then(
					() => true,
					() => false,
				));
			const fresh = bin === "codex" ? "requires Codex isolation" : localOK ? "Apple on device" : "unavailable";
			status(`${version.stdout.trim()} · classifier ${name} · fresh ${fresh}`);
			return;
		}
		if (!terminal) {
			const message = (positionals.length ? positionals.join(" ") : readFileSync(0, "utf8")).trim();
			if (!message) throw new Error("Provide a message or start an interactive terminal.");
			await send(message);
			return;
		}
		if (override) throw new Error("Use --route with a single message or use /router inside the conversation.");
		status(program + " · " + name + " · side tasks share files");
		status(commandHelp);
		while (!ended) {
			const line = (await terminal.question("\n› ", { signal: lifetime.signal }).catch(() => "")).trim();
			if (ended || line === "/quit" || line === "/exit") break;
			if (!line) continue;
			const [, command, body] = /^\/router(?:\s+(\S+))?(?:\s+([\s\S]+))?$/.exec(line) ?? [];
			try {
				if (line === "/router" || command) {
					if (command === "on" || command === "off") conversation.enabled = command === "on";
					else if ((command === "main" || command === "side" || command === "fresh") && body) {
						await send(body, command);
						continue;
					} else if (command && command !== "status") {
						status(commandHelp);
						continue;
					}
					status(
						`Router ${conversation.enabled ? "on" : "off"} · ${name} · Last route ${conversation.last?.route ?? "none"}`,
					);
					session();
				} else await send(line);
			} catch (error) {
				status(error instanceof Error ? error.message : "Request failed.");
			}
		}
	} finally {
		if (!values.classify) session();
		end();
		process.off("SIGINT", interrupt);
		process.off("SIGTERM", end);
		model.close();
		await host?.close();
	}
}
main().catch((e) => {
	status(e instanceof Error ? e.message : "Router failed.");
	process.exitCode = 1;
});
