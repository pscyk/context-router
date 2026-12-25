# Context Router for Codex and Antigravity

Use `codex-router` or `agy-router` to route messages before they enter an agent conversation. These terminal clients use the Codex app server and Antigravity's Agent Client Protocol (ACP). They use the host CLI's existing sign-in and permission settings.

## Install

Use Node.js 22.19 or newer and npm. Install and sign in to whichever agent CLI you use. The clients were tested with Codex CLI 0.180.0 and Antigravity CLI 1.6.4. From the repository root, run these commands in a terminal or PowerShell.

```sh
npm ci
node clients/install.mjs
```

The installer builds both launchers. The existing `sh clients/build.sh` then `sh clients/dist/install.sh` workflow also works. It leaves shell profiles and agent settings alone, and stops if it would overwrite an existing installation. Built distributions can run `node install.mjs` directly without the checkout or npm dependencies.

| Platform | Launch Codex | Launch Antigravity |
| --- | --- | --- |
| macOS or Linux | `~/.local/bin/codex-router` | `~/.local/bin/agy-router` |
| Windows PowerShell | `node "$env:LOCALAPPDATA\context-router\bin\codex-router.mjs"` | `node "$env:LOCALAPPDATA\context-router\bin\agy-router.mjs"` |

Windows requires a native `codex.exe` or `agy.exe` on PATH. If your installation uses an npm shim, point `CONTEXT_ROUTER_CODEX` or `CONTEXT_ROUTER_AGY` at the absolute path of its JavaScript entry point or native executable. The clients never invoke `.cmd`, `.bat`, or PowerShell host shims.

To try a build before installing, run `node clients/build.mjs` followed by `node clients/dist/router.mjs codex --classify "Run the unit tests."`. Substitute `agy` for Antigravity.

## Routing

| Example | Route | What happens |
| --- | --- | --- |
| Follow TigerStyle throughout the project. | Main | Continues the project conversation. |
| Write a test for this shortcut and run it. | Side | Forks the project conversation with tools. |
| Why do cats knead blankets? | Fresh | Asks a standalone question without tools or project history, when supported. |

The first ordinary message establishes the project. One-off tasks can start on side. Consecutive side prompts use the same separate conversation until a main or fresh turn. Starting side without a project opens a separate session in the same directory. **Side tasks share files with main.** Commands and edits can persist. Codex uses an ephemeral fork. Antigravity may retain the side transcript.

Codex checks that the server supports isolated fresh threads before sending a fresh question. Antigravity needs the optional on-device helper for fresh turns. If isolation is unavailable and there is no helper, the question stops without entering the project conversation. An HTTP routing classifier only selects routes. It cannot answer fresh questions.

On a Mac with Apple Intelligence enabled, macOS 26+ and a compatible Swift SDK, replace the installation command with `node clients/install.mjs --apple-fresh` to build that helper. Codex also uses it when the server lacks isolation support.

## Settings

The data directory defaults to `~/.local/share/context-router` or `%LOCALAPPDATA%\context-router` on Windows. Set `CONTEXT_ROUTER_DIR` or `CONTEXT_ROUTER_BIN_DIR` to absolute paths before installation to choose another data or launcher directory. The installed program lives under `terminal/` in the data directory.

Use the [shared classifier settings](../docs/classifiers.md) in `config.json` in the data directory. Automatic mode uses an existing compatible Laya installation or built-in rules. The default setup needs no model downloads, Python or Swift. With a remote classifier, normal questions and previews can send text to that service. Routing can include excerpts from this invocation's project prompts and last side answer. These clients require tools for side sessions and stop a side request if `sideTools` is false.

To select a custom route API, put this object in `config.json` and set the named environment variable. Use the URL of your own classifier.

```json
{
  "classifier": {
    "type": "http",
    "url": "https://example.org/route",
    "apiKeyEnv": "ROUTER_API_KEY"
  }
}
```

For optional Laya on macOS arm64, install uv and run `sh opencode/setup.sh "$HOME/.local/share/context-router"` from the checkout. Substitute your data directory if you changed it. This setup is shared with OpenCode and requires no OpenCode installation.

## Commands

- `--doctor` checks the selected CLI and reports the classifier and fresh support. It does not test remote credentials or run inference.
- `--classify` previews one message with the configured classifier, without starting an agent. It lacks previous project context.
- `--resume ID` reopens an idle main conversation. Antigravity ACP can only resume CLI sessions.
- `--model MODEL` selects an agent model. `--route main|side|fresh` overrides one message from arguments or standard input.
- In an interactive conversation use `/router status`, `/router on`, `/router off`, or `/router side <message>` and its main or fresh equivalents. Use `/quit` to exit.

The clients ask for supported one-time approvals in interactive terminals. They decline unsupported requests and noninteractive approval prompts. Tools that already have permission can run.

## Optional skills

The `plugins` directory in the built package contains native skills to preview routing and start the clients. These skills do not intercept regular chat messages. From the built package directory, run only the commands for the host you want to configure.

```sh
codex plugin marketplace add ./plugins/codex
codex plugin add context-router@context-router-local
```

```sh
agy plugin install ./plugins/antigravity/context-router
```
