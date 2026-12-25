import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { Classifier } from "../classifier.ts";

const input = (message: string) => ({ project: "Build a clock", previous: "", message });

function fixture(t: TestContext) {
	const dir = mkdtempSync(join(tmpdir(), "laya-test-"));
	const worker = join(dir, "test worker.py");
	writeFileSync(
		worker,
		`
import sys, json, time
assert sys.argv[1] == "model path"
for number, line in enumerate(sys.stdin, start=1):
    data = json.loads(line)
    assert data["previous"] == "-"
    message = data["message"]
    if message == "crash":
        sys.exit(1)
    if message == "hang":
        time.sleep(30)
    if message == "malformed":
        print("PRIVATE_TEXT")
    elif message == "truncated":
        print('{"error":"truncated"}')
    else:
        p = {k: float(k == message) for k in ("main", "side", "fresh")}
        print(json.dumps({"route": message, "probabilities": p, "ms": number}))
`,
	);
	const service = new Classifier({
		python: process.platform === "win32" ? "python" : "python3",
		worker,
		model: "model path",
	});
	t.after(() => {
		service.close();
		rmSync(dir, { recursive: true, force: true });
	});
	return service;
}

test("keeps a worker resident, maps concurrent calls in order, rejects clipped input", async (t) => {
	const service = fixture(t);
	const [first, second] = await Promise.all([service.classify(input("main")), service.classify(input("side"))]);
	assert.deepEqual(first, { route: "main", probabilities: { main: 1, side: 0, fresh: 0 }, ms: 1 });
	assert.equal(second.route, "side");
	assert.equal(second.ms, 2);
	await assert.rejects(service.classify(input("truncated")), /truncation/);
	assert.equal((await service.classify(input("fresh"))).ms, 4);
});

test("rejects blank and oversized messages before writing to the worker", async (t) => {
	const service = fixture(t);
	await assert.rejects(service.classify(input(" ")), /empty/);
	await assert.rejects(service.classify(input("é".repeat(9000))), /large/);
	assert.equal((await service.classify(input("main"))).ms, 1);
});

test("restarts after a crash or invalid output, without exposing content", async (t) => {
	const service = fixture(t);
	for (const response of ["crash", "malformed", "invalid"]) {
		const results = await Promise.allSettled([service.classify(input(response)), service.classify(input("fresh"))]);
		for (const result of results) {
			assert.equal(result.status, "rejected");
			assert.equal(result.reason.message, "Laya worker unavailable");
		}
		assert.equal((await service.classify(input("main"))).ms, 1);
	}
});

test("close rejects pending and future calls", async (t) => {
	const service = fixture(t);
	const pending = service.classify(input("hang"));
	service.close();
	service.close();
	await assert.rejects(pending, /closed/);
	await assert.rejects(service.classify(input("fresh")), /closed/);
});

test("handles an unavailable Python executable", async () => {
	const service = new Classifier({ python: "/nonexistent/laya-python", worker: "unused", model: "-" });
	try {
		await assert.rejects(service.classify(input("main")), /unavailable/);
	} finally {
		service.close();
	}
});

test("timing out rejects queued requests and allows a clean restart", async (t) => {
	const service = fixture(t);
	t.mock.timers.enable({ apis: ["setTimeout"] });
	const pending = [service.classify(input("hang")), service.classify(input("main"))];
	const results = pending.map((p) => assert.rejects(p, /timed out/));
	t.mock.timers.tick(20_000);
	await Promise.all(results);
	t.mock.timers.reset();
	assert.equal((await service.classify(input("side"))).ms, 1);
});

test("caller can cancel before sending or stop a hung worker and restart", { timeout: 3000 }, async (t) => {
	const service = fixture(t);
	await assert.rejects(service.classify(input("main"), AbortSignal.abort()), { name: "AbortError" });
	const completed = new AbortController();
	assert.equal((await service.classify(input("side"), completed.signal)).ms, 1);
	completed.abort();
	assert.equal((await service.classify(input("main"))).ms, 2);
	const caller = new AbortController();
	const pending = service.classify(input("hang"), caller.signal);
	const queued = service.classify(input("fresh"));
	caller.abort();
	await Promise.all([pending, queued].map((p) => assert.rejects(p, { name: "AbortError" })));
	assert.equal((await service.classify(input("fresh"))).ms, 1);
});
