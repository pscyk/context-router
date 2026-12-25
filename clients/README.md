# Context Router for Codex and Antigravity

Start a routed terminal conversation in the project directory. The clients use the Codex app server or the Antigravity CLI's Agent Client Protocol (ACP). Your existing credentials and the host's permission policies still apply.

```sh
codex-router
agy-router
```

Each is an alternative entry point for its own agent. Type regular messages. The local English Laya MLX classifier chooses a route before submitting the message. The first ordinary message establishes the project. One-off tasks can go to side automatically.

| Example | Destination |
| --- | --- |
| Follow TigerStyle throughout this project. | Main, the continuing project thread |
| Implement a test for this shortcut and run it. | Side, a separate tool-enabled conversation |
| Why do cats knead blankets? | Fresh, a standalone question without tools or project history |

Side uses a fork of the main conversation when one exists. Consecutive side prompts use that fork until a main or fresh turn. A side task started before the first main turn gets an independent session in the same directory. The clients never copy side answers into main. **The working directory is shared.** File edits and commands can have lasting effects. Codex uses an ephemeral fork. Antigravity may keep a separate transcript after a side session closes.

Codex uses an isolated thread for fresh questions and verifies the server's isolation response before sending any text. If isolation is unsupported it can use Apple's on-device model. Antigravity's new sessions can inherit tools, so its fresh route always uses Apple's on-device Foundation Models. If unavailable, the question fails without sending it to main.

## Commands

- `/router status`, `/router on` and `/router off` show or change automatic routing.
- `/router side <message>`, `/router fresh <message>` and `/router main <message>` override one message.
- `/quit` closes the terminal client. Use the printed `--resume ID` to reopen the main conversation. Only use a conversation that is idle. Agent session history persists as the host allows. The classifier's recent prompt excerpts are held in memory for this invocation.
- `--model MODEL` selects a host model. `--route side` and the other route names work with one message, including piped input.
- `--doctor` checks local prerequisites. `--classify` previews a message without contacting either host. Standalone previews lack prior project context.

```sh
echo 'Implement a test for this shortcut' | codex-router --classify
echo 'Follow TigerStyle throughout this project' | agy-router --classify
```

The clients accept ordinary text. They prompt for supported one-time tool approvals in interactive terminals. Non-interactive input and unsupported approval requests are declined. Tool access granted by host settings continues to apply. This is not a sandbox. Use a trusted project directory.

## Native plugins

The installed plugins provide **route-preview** and **route-session** skills. A preview inside the original chat is already visible to that host. No global prompt interception is installed. The built-in composers cannot be transparently redirected by their plugin hooks. Use the launchers for automatic separation from the first prompt. Antigravity's ACP sessions are CLI sessions and cannot resume conversations created in its desktop app.

## Install

Use an Apple Silicon Mac with macOS 26+, Swift, Apple Intelligence, Node.js 22.19+, uv, Bun, and the Codex and Antigravity CLIs on PATH. Tested with Codex CLI 0.180.0 and Antigravity CLI 1.6.4. Sign in through the hosts' normal interfaces. No keys are stored by the router.

From the repository root run `npm ci`, `npm run check:clients` and `npm run test:clients`. Run `sh clients/build.sh` then `sh clients/dist/install.sh`. The installer prepares the shared user data directory at `~/.local/share/context-router`, reuses the verified Pi weights if available, creates both launchers under `~/.local/bin`, and installs both native packages through their CLIs. It stops if an existing router installation would be replaced.
