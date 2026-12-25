# Pi Context Router

Keep asking questions in the same Pi window while keeping your coding agent focused on the build. The extension chooses a route for each message. You can override it with `/router`.

| Route | Example while building a file uploader | What happens |
| --- | --- | --- |
| Main | “Follow [TigerStyle](https://github.com/tigerbeetle/tigerbeetle/blob/main/docs/TIGER_STYLE.md) throughout this project. Give every loop an explicit upper bound.” | Pi can use tools and keeps this rule in context for later turns in the conversation. |
| Side | “Why do we stop retrying after three attempts?” | Pi can inspect the project with its usual tools. The exchange stays out of later main turns. |
| Fresh | “Why do cats knead blankets?” | Your selected Pi model gets just this question, with no project history or tools. |

For a one-off task, just type “Implement a test for this shortcut and run it.” With side tools enabled, the classifier can send that request to a side chat automatically. “Always add a test for every new shortcut” stays on main as a standing rule. **The file stays on disk.** The question, answer, tool calls and tool output stay out of later main requests. The classifier chooses a route for ordinary messages. Your selected Pi model handles the work.

## OpenCode

The [OpenCode V2 plugin](opencode/README.md) uses the same local Laya classifier and routing policy. It includes a terminal route indicator and its own installation instructions.

## Codex and Antigravity

The [terminal clients and native plugins](clients/README.md) route prompts before submitting them to Codex or Antigravity. Start a routed terminal with `codex-router` or `agy-router`. The stock chat boxes stay unchanged.

## Install in Pi

Tested with Pi 1.3.0 and Node.js 26 on Apple Silicon. Use Node.js 22.19+ with built-in SQLite and a Pi version with custom entry renderers and classifier support. GitHub access to this repository is required.

```sh
pi install git:git@github.com:pscyk/pi-context-router
pi
```

For **local English Laya MLX**, install [uv](https://docs.astral.sh/uv/) on an Apple Silicon Mac and run `/router setup` inside Pi. It prepares Python 3.12 and verifies a pinned [English Laya checkpoint](https://huggingface.co/aac6fef/laya-mlx) of about 843 MB. The first classification starts the local worker. It stays loaded until routing is turned off or the session closes.

For **Jev, OpenAI Decisions, or another Pi classifier**, skip setup and configure a classifier below. These routes use Pi's model registry and credentials. No Python or model download is needed.

## Configure

Create `~/.pi/agent/context-router/config.json` and run `/reload`. All fields are optional. These are the defaults.

```json
{
  "classifier": "laya",
  "enabled": true,
  "sideTools": true,
  "saveHistory": false,
  "minScore": 0.45,
  "minMargin": 0.1,
  "timeoutMs": 5000
}
```

| Set `classifier` to | How Pi authenticates |
| --- | --- |
| `laya` | Runs locally, offline after setup |
| `typesafe/jev-latest` | TypeSafe Jev via `TYPESAFE_API_KEY` |
| `openai/gpt-6-luna` | OpenAI Decisions via `OPENAI_API_KEY`. ChatGPT sign-in alone does not work. |
| `provider/model` | Any [Pi classifier](https://docs.earendil.com/pi/latest/models#use-classifier-models) that supports two- and three-way choices with probabilities |

Keep keys out of the JSON file. The first slash separates provider from model. A custom Pi agent directory moves the config with it. Set `PI_CONTEXT_ROUTER_DIR` to an absolute path to override the whole router directory.

For recognized action requests, remote classifiers receive only the message. For conversation routing, they also receive short excerpts of the first and latest visible project prompts and up to 320 characters of the latest consecutive side reply. The router skips classification for recognizable credentials and filters likely secrets from earlier excerpts before clipping. Filtering is best effort. A remote classifier can still see sensitive text even when it chooses fresh. Use `/router fresh` to bypass classification entirely. A local classifier only makes the routing decision local. Generation still uses the selected Pi provider.

## Use

- `/router status` shows the classifier, the last decision and whether SQLite is active.
- `/router main <message>`, `/router side <message>` and `/router fresh <question>` force one route.
- `/router retry` resends a tool-free question to main once. A side turn with tools cannot be retried this way, to avoid repeating file changes.
- `/router off` and `/router on` control automatic routing for this session. Press Escape in the terminal to cancel a side answer.

### How routing works

For a direct request such as “Implement…”, the verb selects a question about the scope of the work. Laya scores the current request for both purpose and scope in one pass and averages the scores. A one-off check or test can go to side. Product changes and ongoing instructions belong on main. Actions never route to fresh. When side tools are disabled or no tools are active, actions stay on main.

Ordinary chat uses the three-way classifier once a project has started. Explicit standing instructions, approvals, long prompts and fenced code stay on main. A side or fresh route requires both a minimum score and a minimum lead over the next choice. The router can misclassify a request, especially one that combines a feature change with a test. If the classifier fails or times out, Pi keeps the prompt on main. A failed side answer never switches to main automatically. The timeout setting applies to Pi classifiers. Laya gets 20 seconds for startup and 5 seconds once warm.

### Side tools and context

With `sideTools: true`, automatic and explicit side turns run through Pi's current agent. They see the current project context, use the active tools and respect the same permission hooks. They share the working directory. File edits, shell commands and other effects can persist. Pi records these turns in its session and applies context edits to omit them from the next main request, including after a normal session resume.

Set `"sideTools": false` in the config and run `/reload` for tool-free side answers using short recent project excerpts. This mode also applies if no tools are active. Fresh questions always run without tools or previous messages.

Consecutive side questions can see excerpts from up to three previous side exchanges. A main or fresh message ends that thread. There is no automatic retrieval. To carry a decision over to main, state it directly, for example `/router main Add random jitter to upload retries`.

Automatic routing covers idle text input in the terminal and RPC. Finish or cancel a side turn before starting another request. Tool-enabled turns use Pi's regular events. Tool-free answers arrive as UI notifications in RPC.

## Storage

Pi's own session files can contain side questions, replies and tool results even when SQLite is off. Treat exports as private. With `saveHistory` enabled, `routes.sqlite` in the router directory stores an additional plaintext copy of visible user and assistant text and decisions. It skips tool messages, hidden reasoning, and image blocks. SQLite is disabled for `--no-session`. Turning the router off pauses SQLite logging for every route, including manual questions. Deleting Pi sessions does not delete the independent SQLite history.

## Development

```sh
npm ci
npm run check
npm test
pi -e .
```

Unit tests need Python 3 for the worker fixtures. After local Laya setup, `npm run smoke` runs Pi in an isolated profile, routes real inputs through MLX, inspects requests to a local test server, and checks SQLite. It does not use paid APIs.

To remove the package, run `pi remove git:git@github.com:pscyk/pi-context-router`. Pi leaves your model, configuration and optional history in the router directory.
