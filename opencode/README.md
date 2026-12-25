# OpenCode Context Router

A native OpenCode V2 server plugin with a terminal footer. It uses English Laya MLX on your Mac to decide which turns belong in the project conversation. OpenCode's selected model handles the work.

| Type normally | Route | What the model receives |
| --- | --- | --- |
| Follow TigerStyle throughout this project. | Main | The project conversation and normal OpenCode tools. |
| Implement a test for this shortcut and run it. | Side | Project context, recent consecutive side replies and normal tools. Files stay on disk. The exchange drops out of future main requests. |
| Why do cats knead blankets? | Fresh | Only the text of this question, without project instructions or tools. |

## Install

Use OpenCode V2, an Apple Silicon Mac and [uv](https://docs.astral.sh/uv/). Tested on OpenCode 2.6.7. Install the repository root so OpenCode can load the server, terminal footer and shared classifier together.

```sh
opencode plugin add 'github:pscyk/context-router#main'
opencode plugin list
```

Open OpenCode, run `/router setup` once and check `/router status`. Setup prepares Python 3.12 and verifies the pinned English Laya checkpoint. It can reuse Pi's weights. Otherwise it downloads about 843 MB. The [curl installer](../README.md#quick-install) performs both steps.

The [OpenCode plugin manager](https://opencode.ai/docs/plugins/#manage) follows the main branch. To update or remove this installation, use the same source.

```sh
opencode plugin update 'github:pscyk/context-router#main'
opencode plugin remove 'github:pscyk/context-router#main'
```

### Local package

If you already installed a local copy under `~/.config/opencode/plugins/opencode-context-router/`, keep just one installation active. To install a built package manually, run `sh setup.sh` from the extracted directory and copy the whole directory there. OpenCode discovers [local plugins](https://opencode.ai/docs/build/plugins/) automatically. Use `opencode reload` if needed.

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
