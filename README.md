# Pi Context Router

Keep asking questions in the same Pi window while keeping your coding agent focused on the build. The extension chooses a route for each message. You can override it with `/router`.

| Route | Example while building a file uploader | What happens |
| --- | --- | --- |
| Main | “Follow [TigerStyle](https://github.com/tigerbeetle/tigerbeetle/blob/main/docs/TIGER_STYLE.md) throughout this project. Give every loop an explicit upper bound.” | Pi can use tools and keeps this rule in context for later turns in the conversation. |
| Side | “Why do we stop retrying after three attempts?” | Your selected Pi model sees recent project excerpts and can answer follow-ups. It has no tools. |
| Fresh | “Why do cats knead blankets?” | Your selected Pi model gets just this question, with no project history or tools. |

Side and fresh answers appear inline. Pi stores them as custom entries outside the main model's conversation. The classifier chooses the route. Your normal Pi model writes the answers.

## Install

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
| `provider/model` | Any [Pi classifier](https://docs.earendil.com/pi/latest/models#use-classifier-models) that supports a three-way choice with probabilities |

Keep keys out of the JSON file. The first slash separates provider from model. A custom Pi agent directory moves the config with it. Set `PI_CONTEXT_ROUTER_DIR` to an absolute path to override the whole router directory.

Remote classifiers receive the message, short excerpts of the first and latest visible project prompts, and up to 320 characters of the latest consecutive side reply. The router skips classification for recognizable credentials and filters likely secrets from earlier excerpts before clipping. Filtering is best effort. A remote classifier can still see sensitive text even when it chooses fresh. Use `/router fresh` to bypass classification entirely. A local classifier only makes the routing decision local. Generation still uses the selected Pi provider.

## Use

- `/router status` shows the classifier, the last decision and whether SQLite is active.
- `/router main <message>`, `/router side <question>` and `/router fresh <question>` force one route.
- `/router retry` sends the last diverted question to the main agent once, with tools. It leaves the side answer out.
- `/router off` and `/router on` control automatic routing for this session. Press Escape in the terminal to cancel a side answer.

The first ordinary prompt starts the project. Recognized action requests, long prompts and fenced code stay on main. A diversion requires both a minimum top score and a minimum lead over the next choice. These are heuristics. If the classifier fails or times out, Pi keeps the prompt on main. A failed side answer is never silently retried with tools. The timeout setting applies to Pi classifiers. Laya gets 20 seconds for startup and 5 seconds once warm.

Side calls can see excerpts from up to three recent user messages, three assistant messages, two selected tool results and three consecutive side exchanges. Main or fresh turns end the side conversation. There is no automatic retrieval. After a side suggestion, say “Add random jitter to the upload retries” on main so the coding agent knows what to implement.

Automatic routing covers idle text input in the terminal and RPC. Print mode, images, extension-generated input, slash commands, and mid-run steering keep Pi's normal behavior. RPC clients receive side answers through UI notifications.

## Storage

Pi's own session files can contain side questions and replies even when SQLite is off. Treat exports as private. With `saveHistory` enabled, `routes.sqlite` in the router directory stores an additional plaintext copy of visible user and assistant text and decisions. It skips tool messages, hidden reasoning, and image blocks. SQLite is disabled for `--no-session`. Turning the router off pauses SQLite logging for every route, including manual questions. Deleting Pi sessions does not delete the independent SQLite history.

## Development

```sh
npm ci
npm run check
npm test
pi -e .
```

Unit tests need Python 3 for the worker fixtures. After local Laya setup, `npm run smoke` runs Pi in an isolated profile, routes real inputs through MLX, inspects requests to a local test server, and checks SQLite. It does not use paid APIs.

To remove the package, run `pi remove git:git@github.com:pscyk/pi-context-router`. Pi leaves your model, configuration and optional history in the router directory.
