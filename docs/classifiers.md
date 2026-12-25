# Choosing a classifier

The classifier picks main, side or fresh. Your agent still uses its own model to answer. No configuration is required.

| Host | Default config file | Apply changes |
| --- | --- | --- |
| Pi | `~/.pi/agent/context-router/config.json` | Run `/reload` |
| OpenCode | `~/.local/share/opencode/context-router/config.json` | Restart the OpenCode server |
| Codex and Antigravity terminal clients | `~/.local/share/context-router/config.json` or `%LOCALAPPDATA%\context-router\config.json` on Windows | Restart the client |

Here `~` means your home directory. Pi follows its agent directory. OpenCode respects `XDG_DATA_HOME`. To override the directory, set `PI_CONTEXT_ROUTER_DIR`, `OPENCODE_CONTEXT_ROUTER_DIR` or `CONTEXT_ROUTER_DIR` to an absolute path. Create the directory and file if needed. Merge the examples into any existing JSON object.

## Local options

- `"classifier": "auto"` is the default. It uses an existing English Laya MLX installation in that host’s data directory on compatible systems. Otherwise it uses built-in rules.
- `"classifier": "rules"` always uses local English rules. They recognize common tests, checks and project references. Unusual wording or mixed requests can be misclassified. Rules never call a decision service.
- `"classifier": "laya"` requires the optional local model. For Pi or OpenCode on macOS arm64, install [uv](https://docs.astral.sh/uv/) and run `/router setup` under `auto` or `laya`. This prepares Python 3.12 and verifies the pinned [English checkpoint](https://huggingface.co/aac6fef/laya-mlx) (about 843 MB). See [terminal client setup](../clients/README.md#settings) for Codex and Antigravity.

## Your own HTTP endpoint

For a service listening on your computer, the entire config can be as short as this.

```json
{ "classifier": { "type": "http", "url": "http://127.0.0.1:8080/route" } }
```

The router sends a JSON `POST` to the exact URL. Use HTTPS for remote servers. Plain HTTP is allowed only for `localhost`, `127.0.0.1` or `[::1]`. The router rejects redirects. If your endpoint needs authentication, set `apiKeyEnv` to the **name** of an environment variable in the host process. Its value becomes a bearer token. Keep keys out of URLs and config files.

For an action, the request omits history. Only main and side are valid.

```json
{
  "message": "Implement a test for this shortcut.",
  "task": true,
  "routes": ["main", "side"]
}
```

For a question, `task` is false, `routes` also contains `fresh` and the request includes `project` and `previous` strings. The optional `model` setting adds a field with the same name to either request.

Return a successful JSON response with one of the offered labels.

```json
{ "route": "side" }
```

To use score thresholds, return probabilities that sum to one. The selected label must have the highest score. For tasks omit `fresh` or set it to zero.

```json
{ "route": "side", "probabilities": { "main": 0.1, "side": 0.9 } }
```

## OpenAI Decisions and Jev

Choose the matching wire format. The router builds the provider’s choice question and reads its scores. Both examples require the named environment variable in the process running your agent.

[OpenAI Decisions](https://developers.openai.com/api/docs/guides/decisions)

```json
{
  "classifier": {
    "type": "http",
    "format": "openai",
    "url": "https://api.openai.com/v1/decisions",
    "model": "gpt-6-luna",
    "apiKeyEnv": "OPENAI_API_KEY"
  }
}
```

[TypeSafe Jev](https://api.typesafe.ai/openapi.json)

```json
{
  "classifier": {
    "type": "http",
    "format": "jev",
    "url": "https://api.typesafe.ai/v1/systemone",
    "model": "jev-latest",
    "apiKeyEnv": "TYPESAFE_API_KEY"
  }
}
```

Pi can also use its [own classifier registry and credentials](pi.md#configure) with a string such as `"classifier": "typesafe/jev-latest"`.

## Privacy and failure handling

A remote classifier can receive the current message even if the result is fresh. For conversation routing, it can also receive excerpts from the first and latest project prompts and the last consecutive side reply. Credential detection and redaction are best effort. A manual route bypasses classification. Side tasks may use tools and change files.

The default `timeoutMs` is 5000 for HTTP and Pi registry calls. The default `minScore` is 0.45 and `minMargin` is 0.1. These top-level settings keep low-confidence or close calls on main. Rules and label-only HTTP responses make a direct choice without measuring confidence. Pi and OpenCode keep a prompt on main if classification fails. The terminal clients stop and let you choose an explicit route.
