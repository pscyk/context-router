/** @jsxImportSource @opentui/solid */
import { Plugin } from "@opencode/plugin/tui";
import { createMemo, Show } from "solid-js";

function routeLabel(value: unknown): string | undefined {
	if (!value || typeof value !== "object") return;
	const { v, enabled, route } = value as Record<string, unknown>;
	if (v !== 1 || typeof enabled !== "boolean") return;
	if (route !== "main" && route !== "side" && route !== "fresh") return;
	if ("reason" in value && value.reason === "classifier unavailable") return "Router · classifier unavailable";
	return enabled ? `Router · ${route}` : "Router · off";
}

export default Plugin.define({
	id: "opencode-context-router.tui",
	setup(ctx) {
		return ctx.ui.slot({
			append: "prompt.footer.status",
			render(props) {
				const label = createMemo(() => {
					if (props.mode !== "normal" || !props.sessionID) return;
					const messages = ctx.data.session.message.list(props.sessionID);
					const user = messages.findLast((m) => m.type === "user");
					const meta = ctx.data.session.get(props.sessionID)?.metadata;
					const status = meta?.contextRouterStatus;
					if (
						status &&
						typeof status === "object" &&
						"messageID" in status &&
						status.messageID === (user?.id ?? "") &&
						"text" in status &&
						typeof status.text === "string"
					) {
						return "Router · " + status.text.replace(/[\x00-\x1f\x7f]/g, "").slice(0, 95);
					}
					return routeLabel(user?.metadata?.contextRouter);
				});
				return (
					<Show when={label()}>
						<box flexShrink={0}>
							<text fg={ctx.theme.text.muted}>{label()}</text>
						</box>
					</Show>
				);
			},
		});
	},
});
