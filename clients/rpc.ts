import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import type { Rpc } from "./host.ts";

type Pending = { resolve: (value: unknown) => void; reject: (reason: Error) => void; cleanup: () => void };
type Frame = {
	id?: number | string;
	method?: string;
	params?: unknown;
	result?: unknown;
	error?: { code: number; message: string };
};

// Both supported transports use newline-delimited JSON-RPC over private stdio.
export function spawnRpc(bin: string, args: string[]): Rpc {
	const child = spawn(bin, args, { stdio: ["pipe", "pipe", "ignore"] });
	const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
	const pending = new Map<number, Pending>();
	let id = 0,
		ended = false;
	let notify: Parameters<Rpc["onNotification"]>[0] = () => {};
	let respond: Parameters<Rpc["onRequest"]>[0] = async () => {
		throw new Error("Unsupported request");
	};
	let finish!: () => void;
	const closed = new Promise<void>((resolve) => {
		finish = resolve;
	});
	function remove(n: number) {
		const job = pending.get(n);
		pending.delete(n);
		job?.cleanup();
		return job;
	}
	function terminate() {
		if (ended) return;
		ended = true;
		for (const n of pending.keys()) remove(n)?.reject(new Error(bin + " disconnected."));
		lines.close();
		child.stdin.end();
		const stop = setTimeout(() => child.kill("SIGTERM"), 1000).unref();
		const kill = setTimeout(() => child.kill("SIGKILL"), 3000).unref();
		void closed.then(() => {
			clearTimeout(stop);
			clearTimeout(kill);
		});
	}
	child.on("close", () => {
		terminate();
		finish();
	});
	child.on("error", () => {
		terminate();
		if (!child.pid) finish();
	});
	child.stdout.on("error", terminate);
	child.stdin.on("error", terminate);
	lines.on("close", terminate);
	function send(frame: Frame) {
		if (ended) return;
		child.stdin.write(JSON.stringify({ jsonrpc: "2.0", ...frame }) + "\n");
	}
	lines.on("line", (line) => {
		let frame: Frame;
		try {
			frame = JSON.parse(line);
		} catch {
			return;
		}
		if (!frame || typeof frame !== "object") return;
		if (typeof frame.method === "string") {
			const { method, params, id } = frame;
			if (id == null) {
				notify(method, params);
				return;
			}
			void Promise.resolve()
				.then(() => respond(method, params))
				.then(
					(result) => send({ id, result: result ?? null }),
					() => send({ id, error: { code: -32601, message: "Unsupported client request" } }),
				);
			return;
		}
		if (typeof frame.id !== "number") return;
		const job = remove(frame.id);
		if (frame.error) job?.reject(Object.assign(new Error(frame.error.message), { code: frame.error.code }));
		else job?.resolve(frame.result);
	});
	return {
		closed,
		onRequest(fn) {
			respond = fn;
		},
		onNotification(fn) {
			notify = fn;
		},
		notify(method, params) {
			send({ method, params });
		},
		request<T>(method: string, params: unknown, signal?: AbortSignal) {
			return new Promise<T>((resolve, reject) => {
				if (ended) return reject(new Error(bin + " is closed."));
				signal?.throwIfAborted();
				const n = ++id;
				const cancel = () => {
					remove(n);
					reject(signal?.reason);
				};
				signal?.addEventListener("abort", cancel, { once: true });
				pending.set(n, {
					resolve: (value) => resolve(value as T),
					reject,
					cleanup: () => signal?.removeEventListener("abort", cancel),
				});
				send({ id: n, method, params });
			});
		},
		async close() {
			terminate();
			await closed;
		},
	};
}
