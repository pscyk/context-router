---
name: route-session
description: Help start, resume, or diagnose the codex-router terminal client when the user asks for automatic routing in Codex.
---

Automatic routing runs in the companion terminal client. Installing this skill leaves ordinary Codex chat unchanged. The client uses local rules or the configured classifier, which can be remote. It still uses the selected agent to answer requests.

On Windows use `node "$env:LOCALAPPDATA\context-router\bin\codex-router.mjs"` in PowerShell. On other platforms use the default commands below. Respect any custom installation path.

- For a health check, run `~/.local/bin/codex-router --doctor` and report the relevant checks. Omit credentials and private paths from the reply.
- To start, use `~/.local/bin/codex-router` in the requested project directory. If the user requests launch, use a visible interactive terminal they can control. When that is unavailable, give the exact command and directory. Do not start a background process or send a prompt on the user's behalf.
- For a specific session or model, use `--resume ID` or `--model MODEL`. Pass verified values as separate arguments without shell interpolation. Starting a new session does not import this conversation.
- Inside the companion, `/router status` shows the current state. Use `/router off` or `/router on` to change it. In interactive mode a message can start with `/router main`, `/router side`, or `/router fresh`.

For example, a standing coding rule belongs on main. A one-off test belongs on side, where file edits persist. An unrelated question belongs in fresh. To check a sample without carrying out the task, use the route-preview skill.
