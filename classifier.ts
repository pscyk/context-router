import { spawn, type ChildProcessByStdio } from "node:child_process";
import { createInterface } from "node:readline";
import type { Readable, Writable } from "node:stream";
import { isPrediction, type ClassifierInput, type Prediction, type RouteClassifier } from "./types.ts";

type Options = { python: string; worker: string; model: string };
type Request = {
	resolve: (result: Prediction) => void;
	reject: (err: Error) => void;
	cleanup: () => void;
};
type Worker = {
	child: ChildProcessByStdio<Writable, Readable, null>;
	queue: Request[];
	ready: boolean;
};

export class Classifier implements RouteClassifier {
	private readonly options: Options;
	private worker?: Worker;
	private closed = false;

	constructor(options: Options) {
		this.options = options;
	}

	async classify({ project, previous, message, task }: ClassifierInput, signal?: AbortSignal): Promise<Prediction> {
		signal?.throwIfAborted();
		if (this.closed) throw new Error("Laya classifier is closed");
		if (!message.trim() || [project, previous, message].reduce((n, s) => n + Buffer.byteLength(s), 0) > 16_384) {
			throw new Error("Laya input is empty or too large");
		}
		const worker = this.worker ?? this.start();
		if (worker.queue.length >= 16) throw new Error("Laya worker is busy");
		const line = JSON.stringify({ project, previous: previous || "-", message, task });
		// One synchronous Python loop replies in order. A broken pipe or timeout
		// invalidates the whole queue so a stale result can never answer a new turn.
		return new Promise<Prediction>((resolve, reject) => {
			const timer = setTimeout(() => this.stop(worker, "timed out"), worker.ready ? 5_000 : 20_000);
			const abort = () => this.stop(worker, new DOMException("Laya classification cancelled", "AbortError"));
			signal?.addEventListener("abort", abort, { once: true });
			const cleanup = () => {
				clearTimeout(timer);
				signal?.removeEventListener("abort", abort);
			};
			worker.queue.push({ resolve, reject, cleanup });
			worker.child.stdin.write(line + "\n");
		});
	}

	private start(): Worker {
		const { python, worker: path, model } = this.options;
		const child = spawn(python, ["-u", path, model], { stdio: ["pipe", "pipe", "ignore"] });
		const worker: Worker = { child, queue: [], ready: false };
		this.worker = worker;
		const failed = () => this.stop(worker, "unavailable");
		child.on("error", failed);
		child.on("close", failed);
		child.stdin.on("error", failed);
		child.stdout.on("error", failed);
		const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
		lines.on("error", failed);
		lines.on("line", (line) => {
			const request = worker.queue[0];
			if (!request) return this.stop(worker, "sent an unexpected response");
			try {
				const result = JSON.parse(line);
				if (result.error === "truncated" || result.error === "input") {
					request.reject(new Error("Laya input rejected to avoid truncation"));
				} else if (isPrediction(result)) {
					request.resolve(result);
				} else {
					return failed();
				}
			} catch {
				return failed();
			}
			worker.ready = true;
			request.cleanup();
			worker.queue.shift();
		});
		return worker;
	}

	private stop(worker: Worker, reason: string | Error): void {
		if (worker !== this.worker) return;
		this.worker = undefined;
		for (const request of worker.queue) {
			request.cleanup();
			request.reject(typeof reason === "string" ? new Error("Laya worker " + reason) : reason);
		}
		worker.queue.length = 0;
		worker.child.kill("SIGKILL");
	}

	close(): void {
		this.closed = true;
		if (this.worker) this.stop(this.worker, "closed");
	}
}
