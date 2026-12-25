import { statSync } from "node:fs";
import { posix, win32 } from "node:path";

// Never pass host arguments through a shell. In particular, a Windows npm
// .cmd shim must be replaced by the native executable or its Node entry point.
export function hostCommand(host: string, args: string[], platform = process.platform, env = process.env) {
	if (host !== "codex" && host !== "agy") throw new Error("Unknown agent CLI.");
	const variable = "CONTEXT_ROUTER_" + host.toUpperCase();
	const override = env[variable];
	const windows = platform === "win32";
	const path = windows ? win32 : posix;
	if (override) {
		if (!path.isAbsolute(override) || /\.(?:bat|cmd|ps1)$/i.test(override)) {
			throw new Error(variable + " must be an absolute executable or JavaScript path.");
		}
		if (/\.[cm]?js$/i.test(override)) return { bin: process.execPath, args: [override, ...args] };
		if (windows && !/\.exe$/i.test(override)) throw new Error(variable + " must point to an .exe or JavaScript entry.");
		return { bin: override, args };
	}
	if (!windows) return { bin: host, args };
	for (const dir of (env.PATH || env.Path || "").split(";")) {
		if (!win32.isAbsolute(dir)) continue;
		const bin = win32.join(dir, host + ".exe");
		if (statSync(bin, { throwIfNoEntry: false })?.isFile()) return { bin, args };
	}
	throw new Error("Cannot find " + host + ".exe on PATH. Set " + variable + " to the executable or JS entry.");
}
