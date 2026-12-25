import { execFileSync } from "node:child_process";
import { cpSync, existsSync, lstatSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

function install() {
	const { values } = parseArgs({ options: { "apple-fresh": { type: "boolean" }, help: { type: "boolean" } } });
	if (values.help) return console.log("Usage: node clients/dist/install.mjs [--apple-fresh]");
	const source = fileURLToPath(new URL(".", import.meta.url));
	if (!existsSync(join(source, "router.mjs"))) {
		// In a source checkout, compile once and run the self-contained installer.
		execFileSync(process.execPath, [join(source, "build.mjs")], { stdio: "inherit" });
		execFileSync(process.execPath, [join(source, "dist", "install.mjs"), ...process.argv.slice(2)], {
			stdio: "inherit",
		});
		return;
	}
	const windows = process.platform === "win32";
	const data =
		process.env.CONTEXT_ROUTER_DIR ||
		(windows && process.env.LOCALAPPDATA
			? join(process.env.LOCALAPPDATA, "context-router")
			: join(homedir(), ".local", "share", "context-router"));
	const bin = process.env.CONTEXT_ROUTER_BIN_DIR || (windows ? join(data, "bin") : join(homedir(), ".local", "bin"));
	if (!isAbsolute(data) || !isAbsolute(bin)) throw new Error("Installation paths must be absolute.");
	const root = join(data, "terminal");
	const commands = ["codex", "agy"].map((host) => ({
		host,
		path: join(bin, host + "-router" + (windows ? ".mjs" : "")),
	}));
	if (values["apple-fresh"] && process.platform !== "darwin") {
		throw new Error("--apple-fresh requires macOS and the Foundation Models SDK.");
	}
	for (const path of [root, ...commands.map((command) => command.path)]) {
		if (lstatSync(path, { throwIfNoEntry: false })) throw new Error("Installation already exists at " + path);
	}
	mkdirSync(bin, { recursive: true, mode: 0o700 });
	mkdirSync(data, { recursive: true, mode: 0o700 });
	mkdirSync(root, { mode: 0o700 });
	const created = [];
	try {
		cpSync(source, root, { recursive: true, filter: (path) => path !== join(source, "fresh") });
		if (values["apple-fresh"]) {
			execFileSync("swiftc", ["-parse-as-library", join(root, "Fresh.swift"), "-o", join(root, "fresh")], {
				stdio: "inherit",
			});
		}
		const entry = JSON.stringify(pathToFileURL(join(root, "router.mjs")).href);
		for (const { host, path } of commands) {
			const launcher = [
				"#!/usr/bin/env node",
				"process.env.CONTEXT_ROUTER_DIR ||= " + JSON.stringify(data) + ";",
				"process.argv.splice(2, 0, " + JSON.stringify(host) + ");",
				"import(" + entry + ");",
				"",
			].join("\n");
			writeFileSync(path, launcher, { flag: "wx", mode: 0o700 });
			created.push(path);
		}
	} catch (error) {
		for (const path of created) rmSync(path, { force: true });
		rmSync(root, { recursive: true, force: true });
		throw error;
	}
	for (const { path } of commands) console.log("Installed " + path + (windows ? " (run with node)" : ""));
	console.log("Optional host plugins are in " + join(root, "plugins"));
}
try {
	install();
} catch (error) {
	console.error(error.message);
	process.exitCode = 1;
}
