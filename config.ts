import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import type { HttpConfig } from "./types.ts";

export const defaults = {
	classifier: "auto" as string | HttpConfig,
	enabled: true,
	saveHistory: false,
	sideTools: true,
	minScore: 0.45,
	minMargin: 0.1,
	timeoutMs: 5000,
};
export type Config = typeof defaults;

function validateClassifier(value: Config["classifier"]) {
	if (typeof value === "string") {
		if (["auto", "rules", "laya"].includes(value) || /^[^/:\s]+\/[^/\s]\S*$/.test(value)) return;
		throw new Error("Use auto, rules, laya, an HTTP classifier or a Pi provider/model");
	}
	if (!value || typeof value !== "object" || value.type !== "http" || typeof value.url !== "string")
		throw new Error("Expected an HTTP classifier with a URL");
	for (const key of Object.keys(value)) {
		if (!["type", "url", "format", "apiKeyEnv", "model"].includes(key))
			throw new Error("Unknown HTTP classifier option");
	}
	const { format, apiKeyEnv, model } = value;
	if (format !== undefined && !["router", "openai", "jev"].includes(format)) throw new Error("Invalid HTTP format");
	if (apiKeyEnv !== undefined && (typeof apiKeyEnv !== "string" || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(apiKeyEnv)))
		throw new Error("Expected the name of an API key environment variable");
	if (model !== undefined && (typeof model !== "string" || !model.trim())) throw new Error("Invalid HTTP model");
	const url = URL.parse(value.url);
	const local = url && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
	if (
		!url ||
		url.username ||
		url.password ||
		url.hash ||
		!(url.protocol === "https:" || (local && url.protocol === "http:"))
	)
		throw new Error("Use an HTTPS or loopback HTTP URL without credentials or fragments");
}

export function parseConfig(input: unknown): Config {
	if (!input || typeof input !== "object" || Array.isArray(input)) throw new Error("Expected a JSON object");
	for (const key of Object.keys(input)) {
		if (!Object.hasOwn(defaults, key)) throw new Error("Unknown configuration option");
	}
	const config = { ...defaults, ...input };
	const { classifier, enabled, saveHistory, minScore, minMargin, timeoutMs } = config;
	validateClassifier(classifier);
	if (typeof config.sideTools !== "boolean" || typeof enabled !== "boolean" || typeof saveHistory !== "boolean")
		throw new Error("Expected boolean options");
	if (![minScore, minMargin].every((n) => Number.isFinite(n) && n >= 0 && n <= 1)) {
		throw new Error("Scores must be between 0 and 1");
	}
	if (!Number.isInteger(timeoutMs) || timeoutMs < 100 || timeoutMs > 60000) throw new Error("Invalid timeoutMs");
	return config;
}

export function readConfig(home: string): Config {
	const path = join(home, "config.json");
	return parseConfig(existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : {});
}
