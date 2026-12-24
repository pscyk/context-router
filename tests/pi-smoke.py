"""Run real Pi and Laya against a local, recording model. No API key is needed.

PI_CONTEXT_ROUTER_DIR=/path/to/prepared/router python3 tests/pi-smoke.py
Set PI_CONTEXT_ROUTER_PACKAGE to test a different local package directory.
Only the local .venv and model are reused. Pi settings and the route DB are temporary.
"""

import json
import os
import queue
import sqlite3
import subprocess
import tempfile
import threading
import time
from contextlib import closing, contextmanager
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]
PROJECT = "We are building an upload client with three retries and exponential backoff."
SIDE = "how does our uploader handle a 429 rn?"
FRESH = "why do cats knead blankets lol"
MAIN = "Actually cap it at two attempts."
ANSWERS = [
    "The upload client uses three retries and exponential backoff.",
    "A 429 triggers another attempt after a random delay.",
    "Kneading can be a sign of comfort.",
    "Retry limit updated.",
    "Manual side answer.",
    "Manual fresh answer.",
    "Manual main answer.",
    "Shortcut test added.",
    "The next attempt might succeed.",
    "Main agent reviewed the failure.",
    "An independent answer.",
    "Usual main response.",
]


@contextmanager
def mock_provider():
    """Capture what actually crossed the wire, including system messages and tools."""
    requests = []

    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *args):
            pass

        def do_POST(self):
            if self.path != "/v1/chat/completions":
                self.send_error(404)
                return
            number = len(requests)
            requests.append(json.loads(self.rfile.read(int(self.headers["Content-Length"]))))
            answer = ANSWERS[number] if number < len(ANSWERS) else "Unexpected request"
            self.send_response(200)
            self.send_header("Content-Type", "text/event-stream")
            self.end_headers()
            for delta, finish in [({"role": "assistant", "content": answer}, None), ({}, "stop")]:
                chunk = {
                    "id": f"chatcmpl-{number}",
                    "object": "chat.completion.chunk",
                    "created": int(time.time()),
                    "model": "test",
                    "choices": [{"index": 0, "delta": delta, "finish_reason": finish}],
                }
                self.wfile.write(f"data: {json.dumps(chunk)}\n\n".encode())
            self.wfile.write(b"data: [DONE]\n\n")

    with HTTPServer(("127.0.0.1", 0), Handler) as server:
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            yield f"http://127.0.0.1:{server.server_port}/v1", requests
        finally:
            server.shutdown()
            thread.join()


@contextmanager
def launch(tmp, endpoint):
    agent = tmp / "agent"
    agent.mkdir()
    provider = {
        "baseUrl": endpoint,
        "api": "openai-completions",
        "apiKey": "mock",
        "models": [{"id": "test"}],
    }
    (agent / "models.json").write_text(json.dumps({"providers": {"localtest": provider}}))
    package = Path(os.environ.get("PI_CONTEXT_ROUTER_PACKAGE", ROOT)).expanduser().resolve(strict=True)
    settings = {"extensions": ["!**/*"], "packages": [str(package)]}
    (agent / "settings.json").write_text(json.dumps(settings))
    env = {
        "PATH": os.environ["PATH"],
        "HOME": str(tmp),
        "PI_CODING_AGENT_DIR": str(agent),
        "PI_CONTEXT_ROUTER_DIR": str(tmp / "router"),
        "HF_HUB_OFFLINE": "1",
        "PYTHONDONTWRITEBYTECODE": "1",
    }
    command = [
        "pi", "--mode", "rpc", "--model", "localtest/test", "--offline", "--tools", "read",
        "--no-skills", "--no-themes", "--no-prompt-templates",
        "--no-context-files", "--no-mcp", "--no-approve",
    ]
    with subprocess.Popen(command, cwd=tmp, env=env, stdin=subprocess.PIPE,
                          stdout=subprocess.PIPE, start_new_session=True) as process:
        records = queue.Queue()

        def read_rpc():
            for line in process.stdout:
                records.put(json.loads(line))
            records.put(None)

        threading.Thread(target=read_rpc, daemon=True).start()

        def call(**record):
            return rpc(process, records, record)

        try:
            yield call
        finally:
            process.stdin.close()
            try:
                process.wait(timeout=8)
            except subprocess.TimeoutExpired:
                process.kill()
                process.wait()
                raise


def rpc(process, records, command):
    """A handled prompt completes at the response. A main turn also needs agent_settled."""
    process.stdin.write(json.dumps(command).encode() + b"\n")
    process.stdin.flush()
    response = None
    settled = False
    notices = []
    deadline = time.monotonic() + 60
    while True:
        try:
            event = records.get(timeout=max(0, deadline - time.monotonic()))
        except queue.Empty:
            raise TimeoutError(f"Pi timed out on {command}, response={response}") from None
        if event is None:
            raise RuntimeError(f"Pi exited during {command}")
        if event["type"] == "response":
            assert event["success"], event
            response = event.get("data", {})
        elif event["type"] == "agent_settled":
            settled = True
        elif event["type"] == "extension_ui_request" and event["method"] == "notify":
            notices.append(event["message"])
        elif event["type"] == "extension_error":
            raise RuntimeError(event)
        if response is None:
            continue
        # Manual main and retry launch a run even though Pi reports "handled".
        manual = command.get("message", "").startswith(("/router main ", "/router retry"))
        wait = response.get("disposition") == "started" or (manual and not notices)
        if not wait or settled:
            return response, "\n".join(notices)


def check(call, requests):
    expected = []

    def turn(route, prompt, retry_question=None):
        before = len(requests)
        _, notices = call(type="prompt", message=prompt)
        assert len(requests) == before + 1, (prompt, "expected one generation", len(requests) - before, notices)
        request = requests[-1]
        body = json.dumps(request)
        question = retry_question or prompt.removeprefix(f"/router {route} ")
        assert question in body and (prompt == question or prompt not in body), prompt
        assert bool(request.get("tools")) == (route == "main"), (prompt, "unexpected tools")
        if route == "fresh":
            message, = request["messages"]
            assert message["role"] == "user", prompt
            assert message["content"] in (question, [{"type": "text", "text": question}]), prompt
            assert "upload client" not in body and "three retries" not in body, prompt
        elif route == "side":
            # Side prompts see only recent project messages.
            assert PROJECT in body or MAIN in body, (prompt, "missing project context")
        else:
            assert PROJECT in body, (prompt, "missing project history")
        if route != "main":
            assert ANSWERS[before] in notices, (prompt, "missing visible reply", notices)
        data, _ = call(type="get_messages")
        transcript = json.dumps(data["messages"])
        assert (question in transcript) == (route == "main"), (prompt, "wrong transcript")
        assert (ANSWERS[before] in transcript) == (route == "main"), (prompt, "wrong answer history")
        expected.extend([(route, "user", question), (route, "assistant", ANSWERS[before])])
        print(f"{route:5} | {prompt}")
        return body

    _, status = call(type="prompt", message="/router status")
    assert "router" in status.lower() and "sqlite on" in status.lower() and not requests, status
    turn("main", PROJECT)
    turn("side", SIDE)
    fresh = turn("fresh", FRESH)
    assert SIDE not in fresh and ANSWERS[1] not in fresh
    main = turn("main", MAIN)
    assert ANSWERS[0] in main
    assert all(text not in main for text in (SIDE, FRESH, ANSWERS[1], ANSWERS[2]))

    turn("side", "/router side Explain our retry policy.")
    turn("fresh", "/router fresh Explain how to cook dal.")
    main = turn("main", "/router main Add a test for network failures.")
    assert MAIN in main and ANSWERS[3] in main
    assert all(text not in main for text in ("Explain our retry policy.", "cook dal", ANSWERS[4], ANSWERS[5]))
    turn("main", "can you add a test for the shortcut?")
    question = "Why retry a failed upload?"
    turn("side", "/router side " + question)
    main = turn("main", "/router retry", retry_question=question)
    assert main.count(question) == 1 and ANSWERS[-2] not in main, "retry should send only the question"
    turn("fresh", "/router fresh What color is the sky?")
    call(type="prompt", message="/router off")
    call(type="prompt", message="/router on")
    # An old side question must not be reissued after disabling automatic routing.
    _, notice = call(type="prompt", message="/router retry")
    assert "no diverted question" in notice.lower(), notice
    turn("main", "Can you add a test that covers the new limit?")
    assert len(requests) == len(ANSWERS)
    return expected


def main():
    if not __debug__:
        raise SystemExit("Run without -O to enable smoke assertions")
    source = Path(os.environ.get("PI_CONTEXT_ROUTER_DIR", "~/.pi/agent/context-router")).expanduser().resolve()
    with tempfile.TemporaryDirectory(prefix="pi-context-router-test-") as folder:
        tmp = Path(folder)
        router = tmp / "router"
        router.mkdir()
        (router / "config.json").write_text(json.dumps({"saveHistory": True}))
        for name in (".venv", "model"):
            (router / name).symlink_to((source / name).resolve(strict=True), target_is_directory=True)
        with mock_provider() as (endpoint, requests), launch(tmp, endpoint) as call:
            expected = check(call, requests)
        uri = (router / "routes.sqlite").as_uri() + "?mode=ro"
        with closing(sqlite3.connect(uri, uri=True)) as db:
            rows = db.execute("SELECT route, role, text FROM messages ORDER BY id").fetchall()
            assert rows == expected, ("expected one row per visible message", rows)
    print(f"PASS: package discovery, routing, context isolation, overrides, retry, {len(rows)} SQLite rows")


if __name__ == "__main__":
    main()
