# OpenCode Context Router

A native OpenCode V2 server plugin with a terminal footer. It uses English Laya MLX on your Mac to decide which turns belong in the project conversation. OpenCode's selected model handles the work.

| Type normally | Route | What the model receives |
| --- | --- | --- |
| Follow TigerStyle throughout this project. | Main | The project conversation and normal OpenCode tools. |
| Implement a test for this shortcut and run it. | Side | Project context, recent consecutive side replies and normal tools. Files stay on disk. The exchange drops out of future main requests. |
| Why do cats knead blankets? | Fresh | Only the text of this question, without project instructions or tools. |

## Install the built package

Use OpenCode V2, an Apple Silicon Mac and uv. Tested on OpenCode 2.6.7. From the extracted package directory run `sh setup.sh` once. It prepares a local Python environment and verifies the pinned model. It can reuse Pi's English Laya weights. Otherwise it downloads the checkpoint from Hugging Face.

Copy the whole package directory, including `package.json`, into `~/.config/opencode/plugins/opencode-context-router/`. Use the corresponding config directory if XDG paths are customized. OpenCode discovers this [local plugin](https://opencode.ai/docs/build/plugins/) automatically. Check `opencode plugin list`. Use `opencode reload` if the running service has not picked up the change.

## Use

The terminal footer shows the latest route. `/router status` shows session settings. `/router off` and `/router on` toggle automatic routing for this session without calling a model. You can override a single message with `/router main <text>`, `/router side <text>` or `/router fresh <text>`. Send attachments, agent mentions and skills normally on main.

This uses the host's [prompt and request hooks](https://opencode.ai/docs/build/plugins/server/#model-requests). Prompt metadata persists across restarts. The plugin filters model requests, including tool continuations, transient generation and summaries. The visible transcript and files remain in OpenCode. Keep the plugin loaded to continue filtering. This feature manages context. It provides no security or privacy boundary. Session identifiers, billing, files and permissions still belong to the original session. Side tasks can run commands. Existing permission checks still apply.

A first ordinary prompt establishes the project. Brief action requests get a separate scope decision. Ambiguous scores and classifier failures fall back to main. If the footer shows Laya unavailable, check the model setup. A rule mixed with a one-off task can be misclassified. Explicitly state decisions you want copied to main. There is no automatic side-history retrieval.

## Configuration

The defaults work without a file. Optional settings live in `~/.local/share/opencode/context-router/config.json` (under `XDG_DATA_HOME` when set). `OPENCODE_CONTEXT_ROUTER_DIR` can point at an absolute directory containing the configuration, worker environment and model.

```json
{
  "enabled": true,
  "sideTools": true,
  "minScore": 0.45,
  "minMargin": 0.1
}
```

Set `sideTools` to false for tool-free side questions. Automatic actions then stay on main. Reload OpenCode after editing this file. Only local Laya classification is supported in this package. The Python worker starts on demand and is released after five minutes idle. OpenCode retains its normal session storage.

## Development in the source tree

From the repository root run `npm ci`. Then, inside `opencode/`, run `npm ci`, `npm run check`, `npm test` and `npm run build`. The build bundles the shared classifier and policy into `dist/` and leaves the official OpenCode SDK to the host. Run `sh dist/setup.sh` for the built package or `sh setup.sh` in the source directory. Then `npm run smoke` exercises real OpenCode processes against a disposable loopback provider and temporary home directories.
