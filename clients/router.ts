import type { Route, RouteClassifier } from "../types.ts";
import { beforeModel, decide, requestsAction, type Decision } from "../policy.ts";
import { redactCredentials } from "../text.ts";
import type { Host } from "./host.ts";
import { defaults, type Config } from "../config.ts";

export class Conversation {
	private seedMain: boolean;
	private first = "";
	private latest = "";
	private sideReply = "";
	enabled = true;
	last?: Decision;
	private classifier: RouteClassifier;
	private host: Host;
	private config: Config;
	constructor(
		classifier: RouteClassifier,
		host: Host,
		mode: "new" | "resume" | "preview" = "new",
		config: Config = defaults,
	) {
		this.config = config;
		this.enabled = config.enabled;
		// The first message in this process is not necessarily the start of a project.
		this.seedMain = mode === "new";
		this.classifier = classifier;
		this.host = host;
	}

	async classify(text: string, signal: AbortSignal): Promise<Decision> {
		const task = requestsAction(text);
		const project = task ? "" : [...new Set([this.first, this.latest])].join(" ").trim();
		const direct = beforeModel(text, project, task, this.seedMain);
		if (direct) return direct;
		const previous = task ? "-" : this.sideReply || "-";
		try {
			const prediction = await this.classifier.classify({ message: text, project, previous, task }, signal);
			if (task && prediction.route === "fresh") return { route: "main", reason: "task needs tools" };
			return decide(prediction, this.config.minScore, this.config.minMargin);
		} catch {
			signal.throwIfAborted();
			// Never silently send an unrelated question to a tool-enabled agent.
			throw new Error("Classifier unavailable. Check the routing configuration or choose /router main, side or fresh.");
		}
	}
	async send(text: string, signal: AbortSignal, show: (decision: Decision) => void, forced?: Route) {
		signal.throwIfAborted();
		const choice: Decision = forced
			? { route: forced, reason: "manual" }
			: this.enabled
				? await this.classify(text, signal)
				: { route: "main", reason: "disabled" };
		if (choice.route === "side" && !this.config.sideTools) {
			throw new Error("These clients require tools for side sessions. Choose another route or enable sideTools.");
		}
		this.last = choice;
		show(choice);
		signal.throwIfAborted();
		this.sideReply = "";
		const answer = await this.host.send(choice.route, text, signal);
		this.seedMain = false;
		if (choice.route === "main") {
			this.latest = redactCredentials(text).replace(/\s+/g, " ").trim().slice(0, 270);
			this.first ||= this.latest;
		}
		if (choice.route === "side") this.sideReply = redactCredentials(answer).slice(0, 320);
		return answer;
	}
}
