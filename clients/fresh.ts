import { execFile } from "node:child_process";
import { join } from "node:path";
import { tmpdir } from "node:os";

export function localFresh(dir: string, text: string, signal: AbortSignal, check = false) {
	return new Promise<string>((resolve, reject) => {
		signal.throwIfAborted();
		const app = execFile(
			join(dir, "fresh"),
			check ? ["--check"] : [],
			{ cwd: tmpdir(), signal, timeout: 90_000, maxBuffer: 2_000_000, encoding: "utf8" },
			(error, out) => {
				if (signal.aborted) reject(signal.reason);
				else if (error || !out.trim())
					reject(
						new Error(
							"The isolated Apple model is unavailable or could not answer. No question was sent to the main agent.",
						),
					);
				else resolve(out.trim());
			},
		);
		app.stdin?.on("error", () => {});
		app.stdin?.end(text);
	});
}
