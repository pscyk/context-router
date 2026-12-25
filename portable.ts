import { existsSync } from "node:fs";
import { join } from "node:path";
import { Classifier } from "./classifier.ts";
import type { Config } from "./config.ts";
import { HttpClassifier } from "./http.ts";
import { RulesClassifier } from "./rules.ts";
import type { RouteClassifier } from "./types.ts";

export const supportsLaya = process.platform === "darwin" && process.arch === "arm64";

export function hasLaya(home: string) {
	return (
		supportsLaya &&
		[
			".venv/bin/python",
			"model/model.safetensors",
			"model/encoder/config.json",
			"model/tokenizer/tokenizer.json",
			"model/tokenizer/tokenizer_config.json",
			"model/mlx_config.json",
			"model/rl_agent_config.json",
		].every((path) => existsSync(join(home, path)))
	);
}

function resolve(config: Config, home: string) {
	if (config.classifier === "auto") return hasLaya(home) ? "laya" : "rules";
	return config.classifier;
}

export function classifierName(config: Config, home: string): string {
	const value = resolve(config, home);
	if (typeof value === "string") return value;
	return { router: "HTTP", jev: "Jev", openai: "OpenAI Decisions" }[value.format ?? "router"];
}

export function setupNotice(config: Config) {
	if (config.classifier !== "auto" && config.classifier !== "laya") return "This classifier needs no Laya setup.";
	if (!supportsLaya) return "Optional Laya MLX requires macOS arm64. Use auto, rules or an HTTP classifier here.";
}

export function portableClassifier(config: Config, home: string, worker: string): RouteClassifier {
	const value = resolve(config, home);
	if (typeof value === "object") return new HttpClassifier(value, config.timeoutMs);
	if (value === "rules") return new RulesClassifier();
	if (value !== "laya") throw new Error("provider/model requires Pi. Use an HTTP classifier here.");
	if (!hasLaya(home)) throw new Error(setupNotice(config) ?? "Run /router setup to install English Laya MLX");
	return new Classifier({ python: join(home, ".venv/bin/python"), model: join(home, "model"), worker });
}
