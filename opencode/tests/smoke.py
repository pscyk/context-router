"""python3 opencode/tests/smoke.py /path/to/installed/plugin

Run a real OpenCode v2 session with a loopback chat provider.
With --laya, OPENCODE_CONTEXT_ROUTER_DIR or PI_CONTEXT_ROUTER_DIR can point to the model and .venv.
"""

import argparse
import json
import os
import shutil
import subprocess
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Thread


PROJECT = "We are adding keyboard shortcuts to a terminal app."
TASK = "implement a test for this shortcut"
RULE = "Follow TigerStyle throughout this project"
FRESH = "why do cats knead blankets lol"
FOLLOWUP = "Always use explicit upper bounds for loops throughout this project."
TARGET = "session-shortcut.test.mjs"
TEST = """import assert from "node:assert/strict";
import { key } from "./keys.mjs";
assert.equal(key, "Ctrl+Shift+Space");
"""
REPLIES = [
    "Switch sessions with Ctrl+Shift+Space.",
    {"name": "write", "arguments": json.dumps({"path": TARGET, "content": TEST})},
    "Created a shortcut verification fixture.",
    "TigerStyle will apply to this project.",
    "Kneading can be a sign of comfort.",
    "I will bound every loop.",
]


class Provider(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def do_POST(self):
        if self.path != "/v1/chat/completions":
            return self.send_error(404)
        i = len(self.server.requests)
        self.server.requests.append(json.loads(self.rfile.read(int(self.headers["Content-Length"]))))
        answer = REPLIES[i] if i < len(REPLIES) else "Unexpected call"
        if isinstance(answer, dict):
            call = {"index": 0, "id": "call_side_write", "type": "function", "function": answer}
            delta, stop = {"tool_calls": [call]}, "tool_calls"
        else:
            delta, stop = {"content": answer}, "stop"
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.end_headers()
        for part, finish in [({"role": "assistant", **delta}, None), ({}, stop)]:
            event = {
                "id": f"chatcmpl-test-{i}", "object": "chat.completion.chunk", "created": int(time.time()),
                "model": "test", "choices": [{"index": 0, "delta": part, "finish_reason": finish}],
            }
            self.wfile.write(f"data: {json.dumps(event)}\n\n".encode())
        self.wfile.write(b"data: [DONE]\n\n")


def sandbox(tmp, plugin, router):
    # Each --standalone run starts its own loopback listener on an ephemeral port.
    profile = f"""(version 1)(allow default)
(deny network-outbound)(allow network-outbound (remote ip "localhost:*"))
(deny file-read* file-write* (subpath {json.dumps(str(Path.home()))}))
(allow file-read* file-write* (subpath {json.dumps(str(tmp))}))
(deny process-exec (literal "/usr/bin/security"))
(deny mach-lookup (global-name "com.apple.securityd"))
"""
    binary = Path(shutil.which("opencode")).resolve(strict=True)
    python = router / ".venv/bin/python"
    allowed = {binary, plugin}
    if python.is_file():
        allowed.update({(router / ".venv").resolve(), (router / "model").resolve(), python.resolve().parents[1]})
    # uv may link through a minor-version alias before the versioned executable.
    if python.is_symlink() and python.readlink().is_absolute():
        allowed.add(python.readlink().parents[1])
    for path in allowed:
        profile += f"(allow file-read* (subpath {json.dumps(str(path))}))\n"
        for parent in path.parents:
            if parent.is_relative_to(Path.home()):
                profile += f"(allow file-read-metadata (literal {json.dumps(str(parent))}))\n"
    return ["sandbox-exec", "-p", profile, str(binary), "run", "--standalone", "--auto",
            "--format", "json", "--model", "localtest/test"]


def check(tmp, plugin, server, laya):
    configured = os.getenv("OPENCODE_CONTEXT_ROUTER_DIR") or os.getenv("PI_CONTEXT_ROUTER_DIR")
    default = Path(os.getenv("XDG_DATA_HOME") or "~/.local/share").expanduser() / "opencode/context-router"
    source = Path(configured).expanduser() if configured else default
    if not configured and not (source / ".venv/bin/python").exists():
        source = Path.home() / ".pi/agent/context-router"
    cwd, router = tmp / "project", tmp / "router"
    cwd.mkdir()
    router.mkdir()
    for name in (".venv", "model") if laya else ():
        target = (source / name).resolve(strict=True)
        (router / name).symlink_to(target, target_is_directory=True)
    (cwd / "keys.mjs").write_text('export const key = "Ctrl+Shift+Space";\n')
    plugins = tmp / "config/opencode/plugins"
    plugins.mkdir(parents=True)
    (plugins / "context-router").symlink_to(plugin, target_is_directory=True)
    provider = {
        "npm": "@ai-sdk/openai-compatible", "name": "Local mock",
        "options": {"baseURL": f"http://127.0.0.1:{server.server_port}/v1", "apiKey": "mock"},
        "models": {"test": {"name": "Mock", "limit": {"context": 128000, "output": 8192}}},
    }
    env = {f"XDG_{key}_HOME": str(tmp / key.lower()) for key in ("CACHE", "DATA", "CONFIG", "STATE")}
    env.update(HOME=str(tmp), TMPDIR=str(tmp) + "/", PATH=os.defpath,
               OPENCODE_CONTEXT_ROUTER_DIR=str(router), PI_CONTEXT_ROUTER_DIR=str(router),
               OPENCODE_CONFIG_CONTENT=json.dumps({"model": "localtest/test", "provider": {"localtest": provider}}),
               OPENCODE_DISABLE_MODELS_FETCH="true", OPENCODE_DISABLE_AUTOUPDATE="true",
               OPENCODE_DISABLE_DEFAULT_PLUGINS="true", HF_HUB_OFFLINE="1", PYTHONDONTWRITEBYTECODE="1")
    command = sandbox(tmp, plugin, router)
    session = None
    for prompt, expected in [(PROJECT, 1), (TASK, 3), (RULE, 4), (FRESH, 5), (FOLLOWUP, 6)]:
        # Restart the CLI and reload the extension on each turn of the same session.
        args = ["--session", session] if session else ["--title", "Keyboard shortcut smoke"]
        result = subprocess.run(command + args + [prompt], env=env, cwd=cwd, stdin=subprocess.DEVNULL,
                                text=True, capture_output=True, timeout=45)
        assert result.returncode == 0, (prompt, result.stdout[-600:], result.stderr[-600:])
        events = [json.loads(line) for line in result.stdout.splitlines() if line.strip()]
        assert events, (prompt, "No CLI events", result.stderr[-600:])
        session = session or events[0]["sessionID"]
        assert {event["sessionID"] for event in events} == {session}
        assert len(server.requests) == expected, (prompt, len(server.requests))
        assert any(e.get("part", {}).get("text") == REPLIES[expected - 1] for e in events), prompt
    check_requests(cwd, server.requests)


def check_requests(cwd, requests):
    _, task, completion, main, fresh, followup = requests
    assert any(tool["function"]["name"] == "write" for tool in task["tools"])
    assert PROJECT in json.dumps(task) and TASK in json.dumps(task)
    assert (cwd / TARGET).read_text().strip() == TEST.strip()
    tool, = [m for m in completion["messages"] if m["role"] == "tool"]
    assert tool["tool_call_id"] == "call_side_write" and TARGET in str(tool["content"])
    assert not fresh.get("tools")
    assert [m["role"] for m in fresh["messages"] if m["role"] != "system"] == ["user"]
    main_body, fresh_body, followup_body = map(json.dumps, (main, fresh, followup))
    for text in (PROJECT, REPLIES[0], RULE, REPLIES[3]):
        assert text not in fresh_body, ("project leaked into fresh", text)
        assert text in followup_body, ("missing main context", text)
    for request, body in [(main, main_body), (fresh, fresh_body), (followup, followup_body)]:
        for text in (TASK, TARGET, "call_side_write", REPLIES[2], str(tool["content"])):
            assert text not in body, ("side leaked", text)
        assert not any(m["role"] == "tool" or m.get("tool_calls") for m in request["messages"])
    assert RULE in main_body and PROJECT in main_body and REPLIES[0] in main_body
    assert FRESH in fresh_body and FOLLOWUP in followup_body
    assert all(text not in followup_body for text in (FRESH, REPLIES[4]))
    print("PASS: OpenCode wrote a side test, isolated fresh, and retained only main history after restart")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("plugin", type=Path, help="Installed OpenCode plugin directory")
    parser.add_argument("--laya", action="store_true", help="Use an existing optional Laya installation")
    args = parser.parse_args()
    if not __debug__ or not shutil.which("opencode") or not shutil.which("sandbox-exec"):
        parser.error("Requires OpenCode, macOS sandbox-exec and Python with assertions enabled")
    with TemporaryDirectory(prefix="opencode-test-") as root, ThreadingHTTPServer(("127.0.0.1", 0), Provider) as mock:
        mock.requests = []
        Thread(target=mock.serve_forever, daemon=True).start()
        try:
            check(Path(root).resolve(), args.plugin.expanduser().resolve(strict=True), mock, args.laya)
        finally:
            mock.shutdown()
