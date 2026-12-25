import assert from "node:assert/strict";
import { mkdtempSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { Store } from "../store.ts";

test("private SQLite file preserves route, role and text across sessions", (t) => {
	const dir = mkdtempSync(join(tmpdir(), "pi-router-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const path = join(dir, "routes.sqlite");
	for (const id of ["s1", "s2"]) {
		const store = new Store(dir);
		store.save(id, null, { route: "side", reason: "manual" }, "user", "What's that?");
		store.close();
	}
	if (process.platform !== "win32") assert.equal(statSync(path).mode & 0o077, 0);
	const db = new DatabaseSync(path, { readOnly: true });

	const rows = db.prepare("SELECT session_id,route,role,text FROM messages ORDER BY id").all();
	db.close();
	assert.deepEqual(
		rows.map((x) => Object.values(x)),
		["s1", "s2"].map((id) => [id, "side", "user", "What's that?"]),
	);
});
