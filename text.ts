import { stripVTControlCharacters } from "node:util";

// Best effort only. Drop the whole source before clipping so a credential
// split at an excerpt boundary cannot leave a partial value in the request.
const assignment =
	/(?:\b|_)(?:authorization|cookie|password|passphrase|(?:client)?secret|(?:access|refresh|auth|session|id)?token|api[ _-]?key|private[ _-]?key)\b["']?\s*(?:[:=]|is\s+\S)/i;
const value = /-----(?:BEGIN|END) [\w ]*PRIVATE KEY|\bBearer\s+\S+|\b(?:sk-|gh[pousr]_|github_pat_)[\w-]{12,}/i;

export function containsCredential(text: string): boolean {
	const plain = stripVTControlCharacters(text);
	return assignment.test(plain) || value.test(plain);
}

export function redactCredentials(text: string): string {
	return containsCredential(text) ? "[sensitive excerpt omitted]" : text;
}
