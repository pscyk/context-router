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
	let current: Classifier | undefined;
	let timer: ReturnType<typeof setTimeout> | undefined;
	let running = 0;
	const classifier: RouteClassifier = {
		async classify(input, signal) {
			if (error) throw new Error(error);
			clearTimeout(timer);
			running++;
			try {
				current ??= new Classifier({
					python: join(home, ".venv", "bin", "python"),
					worker,
					model: join(home, "model"),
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
	return { config, error, classifier };
}
