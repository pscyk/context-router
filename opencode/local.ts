import { fileURLToPath } from "node:url";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { homedir } from "node:os";
import { join, isAbsolute } from "node:path";
import { classifierName, hasLaya, portableClassifier, setupNotice } from "../portable.ts";
import { defaults, readConfig } from "../config.ts";
import type { RouteClassifier } from "../types.ts";

export function localRouter(worker: string) {
	const home =
		process.env.OPENCODE_CONTEXT_ROUTER_DIR ??
		join(process.env.XDG_DATA_HOME || join(homedir(), ".local", "share"), "opencode", "context-router");
	let config = { ...defaults };
	let error: string | undefined;
	try {
		if (!isAbsolute(home)) throw new Error();
		config = readConfig(home);
		if (typeof config.classifier === "string" && config.classifier.includes("/"))
			error = "Pi provider/model requires Pi. Configure an HTTP classifier.";
	} catch {
		// Preserve request filtering for existing messages even with a bad config.
		error = "Check context-router/config.json";
		config.enabled = false;
	}
	const name = () => classifierName(config, home);
	function issue() {
		if (config.classifier === "laya" && !hasLaya(home)) return setupNotice(config) ?? "Run /router setup for Laya";
		if (
			typeof config.classifier === "object" &&
			config.classifier.apiKeyEnv &&
			!process.env[config.classifier.apiKeyEnv]?.trim()
		)
			return "HTTP classifier API key is missing";
	}
	let installing = false;
	let current: RouteClassifier | undefined;
	let timer: ReturnType<typeof setTimeout> | undefined;
	let running = 0;
	const classifier: RouteClassifier = {
		async classify(input, signal) {
			if (error) throw new Error(error);
			if (installing) throw new Error("Laya setup in progress.");
			clearTimeout(timer);
			running++;
			try {
				current ??= portableClassifier(config, home, worker);
				return await current.classify(input, signal);
			} finally {
				// OpenCode keeps a server alive even after the terminal closes.
				if (--running === 0 && current) timer = setTimeout(() => classifier.close(), 300_000).unref();
			}
		},
		close() {
			clearTimeout(timer);
			current?.close();
			current = undefined;
		},
	};
	async function setup() {
		if (error) throw new Error(error);
		const notice = setupNotice(config);
		if (notice) return notice;
		if (installing || running) throw new Error("Router busy. Try /router setup again when idle.");
		installing = true;
		classifier.close();
		try {
			await promisify(execFile)("/bin/sh", [fileURLToPath(new URL("./setup.sh", import.meta.url)), home], {
				timeout: 600_000,
			});
			if (!hasLaya(home)) throw new Error();
		} catch {
			throw new Error("Laya setup failed. Check uv, network access.");
		} finally {
			installing = false;
		}
	}
	return { config, error, classifier, setup, name, issue };
}
