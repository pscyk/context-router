import type { Route } from "../types.ts";

export interface Rpc {
	request<T = any>(method: string, params: unknown, signal?: AbortSignal): Promise<T>;
	notify(method: string, params: unknown): void;
	onNotification(callback: (method: string, params: any) => void): void;
	onRequest(callback: (method: string, params: any) => Promise<unknown>): void;
	close(): Promise<void>;
	closed: Promise<void>;
}

export interface HostOptions {
	cwd: string;
	resume?: string;
	model?: string;
	spawn: (bin: string, args: string[]) => Rpc;
	confirm: (details: string) => Promise<boolean>;
	status: (text: string) => void;
	fresh?: (text: string, signal: AbortSignal) => Promise<string>;
}

export interface Host {
	send(route: Route, text: string, signal: AbortSignal): Promise<string>;
	close(): Promise<void>;
	mainID?: string;
}
