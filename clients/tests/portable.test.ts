import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { hostCommand } from "../executable.ts";

function sandbox(t: TestContext) {
	const root = mkdtempSync(join(tmpdir(), "router & paths-"));
	t.after(() => rmSync(root, { recursive: true, force: true }));
	const env = {
		...process.env,
		CONTEXT_ROUTER_DIR: join(root, "data"),
		CONTEXT_ROUTER_BIN_DIR: join(root, "bin"),
		CONTEXT_ROUTER_CODEX: join(root, "fake codex.mjs"),
		CONTEXT_ROUTER_AGY: join(root, "fake agy.mjs"),
	};
	return { root, env };
}

test("host overrides do not invoke shells, batch scripts, or workspace-relative commands", () => {
	const args = ["acp", "--stdio"];
	assert.deepEqual(hostCommand("agy", args, "linux", {}), { bin: "agy", args });
	for (const path of ["cmd", ".\\codex.exe", "C:\\hosts\\codex.cmd", "C:\\hosts\\codex.bat", "C:\\hosts\\codex.ps1"]) {
		assert.throws(() => hostCommand("codex", [], "win32", { CONTEXT_ROUTER_CODEX: path }), /absolute executable/);
	}
	assert.throws(() => hostCommand("codex", [], "win32", { PATH: ";.;node_modules/bin" }), /codex.exe/);
	const exe = "C:\\Program Files\\Antigravity\\agy.exe";
	assert.deepEqual(hostCommand("agy", args, "win32", { CONTEXT_ROUTER_AGY: exe }), { bin: exe, args });
	const js = "C:\\My & local\\codex.mjs";
	assert.deepEqual(hostCommand("codex", args, "win32", { CONTEXT_ROUTER_CODEX: js }), {
		bin: process.execPath,
		args: [js, ...args],
	});
});

test("installer creates both entry points without a shell, Python, Swift, or agent CLI", (t) => {
	const { root, env } = sandbox(t);
	const source = join(root, "dist");
	mkdirSync(source);
	const installer = join(source, "install.mjs");
	copyFileSync(fileURLToPath(new URL("../install.mjs", import.meta.url)), installer);
	writeFileSync(join(source, "router.mjs"), "console.log(JSON.stringify(process.argv.slice(2)));");
	const install = () => spawnSync(process.execPath, [installer], { encoding: "utf8", env: { ...env, PATH: "" } });
	const first = install();
	assert.equal(first.status, 0, first.stderr);
	for (const host of ["codex", "agy"]) {
		const entry = join(env.CONTEXT_ROUTER_BIN_DIR, host + "-router" + (process.platform === "win32" ? ".mjs" : ""));
		const message = "Keep $HOME & %PATH% literal";
		const run = spawnSync(process.execPath, [entry, "--classify", message], { env, encoding: "utf8" });
		assert.equal(run.status, 0, run.stderr);
		assert.deepEqual(JSON.parse(run.stdout), [host, "--classify", message]);
	}
	assert.match(install().stderr, /already exists/);
});

test("CLI health and preview checks work without optional models or real agents", (t) => {
	const { root, env } = sandbox(t);
	const cli = fileURLToPath(new URL("../cli.ts", import.meta.url));
	mkdirSync(env.CONTEXT_ROUTER_DIR);
	writeFileSync(join(env.CONTEXT_ROUTER_DIR, "config.json"), JSON.stringify({ classifier: "auto" }));
	for (const host of ["codex", "agy"]) {
		const path = host === "codex" ? env.CONTEXT_ROUTER_CODEX : env.CONTEXT_ROUTER_AGY;
		writeFileSync(path, 'if (process.argv[2]!=="--version") process.exit(9); console.log("fixture 1.0");');
		const run = (...args: string[]) =>
			spawnSync(process.execPath, [cli, host, ...args], { cwd: root, encoding: "utf8", env, timeout: 15000 });
		const health = run("--doctor");
		assert.equal(health.status, 0, health.stderr);
		assert.match(health.stderr, /fixture 1.0/);
		const preview = run("--classify", "Run the unit tests.");
		assert.equal(preview.status, 0, preview.stderr);
		assert.equal(JSON.parse(preview.stdout).route, "side");
	}
});

test("a custom HTTP classifier is used for previews but never during a health check", (t) => {
	const { root, env } = sandbox(t);
	const cli = fileURLToPath(new URL("../cli.ts", import.meta.url));
	const preload = join(root, "mock.mjs");
	mkdirSync(env.CONTEXT_ROUTER_DIR);
	writeFileSync(
		join(env.CONTEXT_ROUTER_DIR, "config.json"),
		JSON.stringify({
			classifier: { type: "http", url: "https://example.invalid/route", apiKeyEnv: "ROUTER_TEST_TOKEN" },
		}),
	);
	writeFileSync(env.CONTEXT_ROUTER_CODEX, 'console.log("fake agent 1.0")');
	writeFileSync(
		preload,
		`
	globalThis.fetch = async (url, init) => {
		const body = JSON.parse(init.body);
		if (url !== "https://example.invalid/route" || init.headers.Authorization !== "Bearer mock-token" || body.message !== "Why this key?") throw Error("wrong payload");
		console.error("mock fetch");
		return Response.json({route:"fresh"});
	};
	`,
	);
	const run = (...args: string[]) =>
		spawnSync(process.execPath, ["--import", pathToFileURL(preload).href, cli, "codex", ...args], {
			cwd: root,
			encoding: "utf8",
			env: { ...env, ROUTER_TEST_TOKEN: "mock-token" },
			timeout: 15000,
		});
	const health = run("--doctor");
	assert.equal(health.status, 0, health.stderr);
	assert.doesNotMatch(health.stderr, /mock fetch|mock-token/);
	const preview = run("--classify", "Why this key?");
	assert.equal(preview.status, 0, preview.stderr);
	assert.match(preview.stderr, /mock fetch/);
	assert.equal(JSON.parse(preview.stdout).route, "fresh");
	assert.doesNotMatch(preview.stderr + preview.stdout, /mock-token/);
});
