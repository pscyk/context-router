import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));

test("the Git package carries Pi and both OpenCode entry points with all local imports", () => {
	const manifest = JSON.parse(readFileSync(root + "package.json", "utf8"));
	const [pack] = JSON.parse(
		execFileSync("npm", ["pack", "--dry-run", "--offline", "--ignore-scripts", "--json"], {
			cwd: root,
			encoding: "utf8",
		}),
	);
	const paths = new Set(pack.files.map((entry: { path: string }) => entry.path));
	assert.deepEqual(manifest.pi.extensions, ["./index.ts"]);
	assert.equal(manifest.exports["./server"], "./opencode/index.ts");
	assert.equal(manifest.exports["./tui"], "./opencode/tui.tsx");
	for (const path of [
		"index.ts",
		"setup.sh",
		"worker.py",
		"setup-model.py",
		"requirements.txt",
		"model.sha256",
		"classifier.ts",
		"policy.ts",
		"types.ts",
		"config.ts",
		"text.ts",
		"opencode/index.ts",
		"opencode/tui.tsx",
		"opencode/setup.sh",
		"opencode/local.ts",
		"opencode/routes.ts",
	]) {
		assert.ok(paths.has(path), path);
	}
	for (const peer of Object.keys(manifest.peerDependencies))
		assert.equal(manifest.peerDependenciesMeta[peer].optional, true, peer);
});

test("the curl bootstrap rejects unknown targets before touching either host", () => {
	assert.throws(() => execFileSync("/bin/sh", [root + "install.sh", "other"], { stdio: "pipe" }), { status: 2 });
});
