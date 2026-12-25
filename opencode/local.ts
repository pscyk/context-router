import { fileURLToPath } from "node:url";
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { promisify } from "node:util";
import { homedir } from "node:os";
import { join, isAbsolute } from "node:path";
import { Classifier } from "../classifier.ts";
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
		if (config.classifier !== "laya") throw new Error();
	} catch {
		// Preserve request filtering for existing messages even with a bad config.
		error = "Check local Laya config";
		config.enabled = false;
	}
	const python = join(home, ".venv", "bin", "python");
	const model = join(home, "model");
	const ready = () => existsSync(python) && existsSync(join(model, "model.safetensors"));
	let installing = false;
	let current: Classifier | undefined;
	let timer: ReturnType<typeof setTimeout> | undefined;
	let running = 0;
	const classifier: RouteClassifier = {
		async classify(input, signal) {
			if (error) throw new Error(error);
			if (installing || !ready()) throw new Error("Run /router setup to prepare Laya.");
			clearTimeout(timer);
			running++;
			try {
				current ??= new Classifier({
					python,
					worker,
					model,
				});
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
		if (installing || running) throw new Error("Router busy. Try /router setup again when idle.");
		installing = true;
		classifier.close();
		try {
			await promisify(execFile)("/bin/sh", [fileURLToPath(new URL("./setup.sh", import.meta.url)), home], {
				timeout: 600_000,
			});
			if (!ready()) throw new Error();
		} catch {
			throw new Error("Laya setup failed. Check uv, network access and Apple Silicon support.");
		} finally {
			installing = false;
		}
	}
	return { config, error, classifier, setup, ready };
}
