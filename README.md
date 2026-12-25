# Context Router

**Stop lobotomizing your models with bloated context.**

Keep project decisions in your coding agent’s conversation. Send one-off tasks and unrelated questions to separate contexts automatically.

<img src="docs/whiteboard/routes.svg" width="710" alt="Main reads and updates project context. Side uses it but keeps the exchange separate. Fresh gets no history or tools.">

| You type | Route | What happens |
| --- | --- | --- |
| “Follow TigerStyle throughout this project.” | Main | The rule stays in context. |
| “Write a test for this shortcut and run it.” | Side | The test stays on disk. Later main requests skip the exchange and tool output. |
| “Why do cats knead blankets?” | Fresh | The model gets just the question, without tools. |

## Install

Run the command for your agent on macOS, Linux or Windows.

```sh
opencode plugin add 'github:pscyk/context-router#main'
```

```sh
pi install git:github.com/pscyk/context-router
```

Or install both with curl on macOS or Linux.

```sh
curl -fsSL https://raw.githubusercontent.com/pscyk/context-router/main/install.sh | sh -s -- both
```

<details>
<summary>Install both with PowerShell on Windows</summary>

```powershell
& ([scriptblock]::Create((Invoke-RestMethod https://raw.githubusercontent.com/pscyk/context-router/main/install.ps1))) both
```

</details>

Open your agent, check `/router status` and type normally. Prefix one message with `/router main`, `/router side` or `/router fresh` to override the route.

## Choose a classifier

Fresh installs use built-in English rules. Routing needs no model download or API key. Laya MLX is optional.

To use your own decision API, put its endpoint in the [router config file](docs/classifiers.md) for your agent.

```json
{ "classifier": { "type": "http", "url": "http://127.0.0.1:8080/route" } }
```

[API contract, Jev and OpenAI Decisions](docs/classifiers.md) · [OpenCode](opencode/README.md) · [Pi](docs/pi.md) · [Codex and Antigravity](clients/README.md)
