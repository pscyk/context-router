import { existsSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { Classifier } from "./classifier.ts";
import { RemoteClassifier } from "./remote.ts";
import type { Config } from "./config.ts";
import type { RouteClassifier } from "./types.ts";

const extensionDir = fileURLToPath(new URL(".", import.meta.url));
export const setupScript = join(extensionDir, "setup.sh");

export function createClassifier(config: Config, home: string, ctx: ExtensionContext): RouteClassifier {
	if (config.classifier === "laya") {
		const python = join(home, ".venv/bin/python");
		const model = join(home, "model");
		if (!existsSync(python) || !existsSync(join(model, "model.safetensors"))) {
			throw new Error("Run /router setup to install English Laya MLX");
		}
		return new Classifier({ python, model, worker: join(extensionDir, "worker.py") });
	}
	const separator = config.classifier.indexOf("/");
	return new RemoteClassifier(
		{
			provider: config.classifier.slice(0, separator),
			model: config.classifier.slice(separator + 1),
			timeoutMs: config.timeoutMs,
		},
		ctx.modelRegistry,
	);
}
