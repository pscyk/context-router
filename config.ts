import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

export const defaults = {
	classifier: "laya",
	enabled: true,
	saveHistory: false,
	sideTools: true,
	minScore: 0.45,
	minMargin: 0.1,
	timeoutMs: 5000,
};
export type Config = typeof defaults;

export function parseConfig(input: unknown): Config {
	if (!input || typeof input !== "object" || Array.isArray(input)) throw new Error("Expected a JSON object");
	for (const key of Object.keys(input)) {
		if (!Object.hasOwn(defaults, key)) throw new Error("Unknown configuration option");
	}
	const config = { ...defaults, ...input };
	const { classifier, enabled, saveHistory, minScore, minMargin, timeoutMs } = config;
	if (typeof classifier !== "string" || (classifier !== "laya" && !/^[^/\s]+\/\S+$/.test(classifier))) {
		throw new Error("Use laya or a Pi provider/model for classifier");
	}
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
