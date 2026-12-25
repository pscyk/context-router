# Context Router

**Stop lobotomizing your models with bloated context.**

Laya MLX routes each prompt on your device. Your coding agent does the work.

<img src="docs/whiteboard/routes.svg" width="710" alt="Your prompt goes to Laya. Main reads and updates project context. Side uses that context but keeps the exchange separate. Fresh gets no history or tools.">

| Route | Example | What happens |
| --- | --- | --- |
| Main | “Follow TigerStyle throughout this project.” | The rule stays in context. |
| Side | “Write a test for this shortcut and run it.” | The file stays on disk. Later main requests skip the exchange and tool output. |
| Fresh | “Why do cats knead blankets?” | The model gets just the question, without tools. |

## Quick install

On an Apple Silicon Mac with [uv](https://docs.astral.sh/uv/), choose `pi`, `opencode` or `both`. The installer sets up the plugin and model (about 843 MB per host).

```sh
curl -fsSL https://raw.githubusercontent.com/pscyk/context-router/main/install.sh | sh -s -- opencode
```

## Native install

Run the command for your host, then run `/router setup` once inside it.

```sh
opencode plugin add 'github:pscyk/context-router#main'
```

```sh
pi install git:github.com/pscyk/context-router
```

Check `/router status`, then type normally. Use `/router main`, `/router side` or `/router fresh` before a message to override one turn.

[OpenCode](opencode/README.md) · [Pi](docs/pi.md) · [Codex and Antigravity](clients/README.md)
