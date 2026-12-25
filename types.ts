export const routes = ["main", "side", "fresh"] as const;
export type Route = (typeof routes)[number];
export type ClassifierInput = { project: string; previous: string; message: string; task?: boolean };
export type Prediction = { route: Route; probabilities: Record<Route, number>; ms: number };
export type RemoteConfig = { provider: string; model: string; timeoutMs: number };

export interface RouteClassifier {
	classify(input: ClassifierInput, signal?: AbortSignal): Promise<Prediction>;
	close(): void;
}

export function isPrediction(value: unknown): value is Prediction {
	if (!value || typeof value !== "object") return false;
	const { route, probabilities, ms } = value as Prediction;
	if (!routes.includes(route) || !Number.isFinite(ms) || ms < 0) return false;
	if (!probabilities || typeof probabilities !== "object" || Object.keys(probabilities).length !== routes.length)
		return false;
	const scores = routes.map((key) => probabilities[key]);
	return (
		scores.every((n) => Number.isFinite(n) && n >= 0 && n <= 1) &&
		Math.abs(scores.reduce((a, b) => a + b, 0) - 1) < 0.002 &&
		probabilities[route] === Math.max(...scores)
	);
}

export type HttpConfig = {
	type: "http";
	url: string;
	apiKeyEnv?: string;
	model?: string;
	format?: "router" | "openai" | "jev";
};
