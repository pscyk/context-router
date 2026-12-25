import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";

const windows = process.platform === "win32";
const pi = "pi install git:github.com/pscyk/context-router";
const opencode = "opencode plugin add github:pscyk/context-router#main";

function installer(t: TestContext) {
	const home = mkdtempSync(join(tmpdir(), "installer test-"));
	t.after(() => rmSync(home, { force: true, recursive: true }));
	const project = join(home, "project");
	const log = join(home, "calls");
	mkdirSync(project);
	// No real CLI or downloader is reachable on the child PATH.
	if (!windows) {
		for (const tool of ["mktemp", "rm"]) {
			const binary = ["/usr/bin", "/bin"].map((dir) => join(dir, tool)).find(existsSync);
			assert.ok(binary);
			symlinkSync(binary, join(home, tool));
		}
	}
	const command = (name: string) => join(home, name + (windows ? ".cmd" : ""));
	for (const name of ["pi", "opencode"]) {
		writeFileSync(
			command(name),
			windows
				? `@echo off\r\necho %CD%;${name} %*>>"%LOG%"\r\nif "%FAIL%"=="${name}" exit /b 17\r\nexit /b 0\r\n`
				: `#!/bin/sh
if read -r other; then exit 29; fi
printf '%s;%s %s\\n' "$PWD" "${name}" "$*" >> "$LOG"
if [ "$FAIL" = "${name}" ]; then exit 17; fi
`,
			{ mode: 0o700 },
		);
	}
	function run(args: string[], fail = "", partial = false) {
		const env = { HOME: home, USERPROFILE: home, PATH: home, LOG: log, FAIL: fail, TEMP: home, TMP: home };
		const options = { cwd: project, timeout: 10000, encoding: "utf8" as const };
		if (windows) {
			const root = process.env.SystemRoot!;
			// PowerShell can wait on an open, redirected stdin before executing a script block.
			// Retain the system environment for module discovery, with only fixtures on PATH.
			const result = spawnSync(
				join(root, "System32", "WindowsPowerShell", "v1.0", "powershell.exe"),
				[
					"-NoProfile",
					"-NonInteractive",
					"-Command",
					"& ([scriptblock]::Create([IO.File]::ReadAllText($env:SCRIPT)))",
					...args,
				],
				{
					...options,
					stdio: ["ignore", "pipe", "pipe"],
					env: {
						...process.env,
						...env,
						Path: home,
						SCRIPT: fileURLToPath(new URL("../install.ps1", import.meta.url)),
					},
				},
			);
			if (result.error) throw result.error;
			return result;
		}
		const source = readFileSync(new URL("../install.sh", import.meta.url), "utf8");
		return spawnSync("/bin/sh", ["-s", "--", ...args], {
			...options,
			env,
			input: partial ? source.slice(0, source.lastIndexOf(")")) : source + "\n# trailing input\n",
		});
	}
	function calls() {
		if (!existsSync(log)) return [];
		return readFileSync(log, "utf8")
			.trim()
			.split(/\r?\n/)
			.map((line) => {
				const [dir, call] = line.split(";");
				assert.notEqual(dir, project);
				assert.ok(!existsSync(dir), "temporary working directory left behind");
				return call;
			});
	}
	return { run, calls, command };
}

for (const [target, expected] of Object.entries({ pi: [pi], opencode: [opencode], both: [pi, opencode] })) {
	test(`installs ${target} with native user-level commands only`, (t) => {
		const { run, calls } = installer(t);
		const result = run([target]);
		assert.equal(result.status, 0, result.stderr);
		assert.deepEqual(calls(), expected);
		assert.match(result.stdout, /router status/);
	});
}

test("invalid arguments and an incomplete pipe never run a host", (t) => {
	const { run, calls } = installer(t);
	for (const args of [[], ["unknown"], ["both", "extra"]]) assert.notEqual(run(args).status, 0);
	if (!windows) assert.notEqual(run(["both"], "", true).status, 0);
	assert.deepEqual(calls(), []);
});

test("preflights both hosts before installing either", (t) => {
	const { run, calls, command } = installer(t);
	rmSync(command("opencode"));
	assert.notEqual(run(["both"]).status, 0);
	assert.deepEqual(calls(), []);
});

test("fails before invoking the next host when a command fails", (t) => {
	const { run, calls } = installer(t);
	const result = run(["both"], "pi");
	assert.notEqual(result.status, 0);
	assert.doesNotMatch(result.stdout, /router status/);
	assert.deepEqual(calls(), [pi]);
});

test("propagates a failure from OpenCode", (t) => {
	const { run, calls } = installer(t);
	const result = run(["opencode"], "opencode");
	assert.notEqual(result.status, 0);
	assert.doesNotMatch(result.stdout, /router status/);
	assert.deepEqual(calls(), [opencode]);
});
