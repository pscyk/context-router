import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { portableClassifier } from "./portable.ts";
import { RemoteClassifier } from "./remote.ts";
import type { Config } from "./config.ts";
import type { RouteClassifier } from "./types.ts";

const extensionDir = fileURLToPath(new URL(".", import.meta.url));
export const setupScript = join(extensionDir, "setup.sh");

export function createClassifier(config: Config, home: string, ctx: ExtensionContext): RouteClassifier {
	if (typeof config.classifier !== "string" || !config.classifier.includes("/"))
		return portableClassifier(config, home, join(extensionDir, "worker.py"));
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
