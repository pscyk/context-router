"""Run real Pi against a local, recording model. No API key is needed.

PI_CONTEXT_ROUTER_DIR=/path/to/prepared/router python3 tests/pi-smoke.py --laya
Set PI_CONTEXT_ROUTER_PACKAGE to test a different local package directory.
Only --laya reuses the local .venv and model. Pi settings and the route DB are temporary.
"""

import argparse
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
def mock_provider(answers):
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
            answer = answers[number] if number < len(answers) else "Unexpected request"
            if isinstance(answer, dict):
                delta, stop = {"tool_calls": [answer]}, "tool_calls"
            else:
                delta, stop = {"content": answer}, "stop"
            self.send_response(200)
            self.send_header("Content-Type", "text/event-stream")
            self.end_headers()
            for delta, finish in [({"role": "assistant", **delta}, None), ({}, stop)]:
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
def launch(tmp, endpoint, side_tools=False, resume=None, tools="read,write"):
    agent = tmp / "agent"
    agent.mkdir(exist_ok=True)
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
        "pi", "--mode", "rpc", "--model", "localtest/test", "--offline", "--tools", tools,
        "--no-skills", "--no-themes", "--no-prompt-templates",
        "--no-context-files", "--no-mcp", "--no-approve",
    ]
    if resume:
        command.extend(["--session", resume])
    if side_tools:
        # A transient parent hook that a separate agent with recreated tools would miss.
        guard = tmp / "guard.ts"
        guard.write_text("""
export default function(pi) {
    pi.on("tool_call", event => {
        if (event.toolName === "write" && event.input.path === "blocked.txt")
            return {block: true, reason: "smoke-guard-denied"};
    });
}
""")
        command.extend(["-e", str(guard)])
    with subprocess.Popen(command, cwd=tmp, env=env, stdin=subprocess.PIPE,
                          stdout=subprocess.PIPE, start_new_session=True) as process:
        records = queue.Queue()

        def read_rpc():
            for line in process.stdout:
                records.put(json.loads(line))
            records.put(None)

        threading.Thread(target=read_rpc, daemon=True).start()

        def call(expected_reply=None, **record):
            return rpc(process, records, record, expected_reply)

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


def rpc(process, records, command, expected_reply):
    """A handled prompt completes at the response. A main turn also needs agent_settled."""
    process.stdin.write(json.dumps(command).encode() + b"\n")
    process.stdin.flush()
    response = None
    settled = False
    reply = None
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
        elif event["type"] == "message_end" and event["message"]["role"] == "assistant":
            reply = "".join(part["text"] for part in event["message"]["content"] if part["type"] == "text")
        elif event["type"] == "extension_ui_request" and event["method"] == "notify":
            notices.append(event["message"])
        elif event["type"] == "extension_error":
            raise RuntimeError(event)
        if response is None:
            continue
        # Manual main and retry launch a run even though Pi reports "handled".
        manual = command.get("message", "").startswith(("/router main ", "/router retry"))
        wait = expected_reply is not None or response.get("disposition") == "started" or (manual and not notices)
        if not wait or settled:
            if expected_reply is not None:
                assert reply == expected_reply, (command, "missing side completion", reply)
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


def tool_request(call_id, name, **args):
    return {"index": 0, "id": call_id, "type": "function", "function": {"name": name, "arguments": json.dumps(args)}}


WRITE = "Write a test fixture for the retry policy."
RESUMED = "Always cap retries at two attempts throughout this project."
NATIVE = [
    ANSWERS[0],
    tool_request("call_side_denied", "write", path="blocked.txt", content="blocked-payload"),
    "Side fixture was blocked.",
    tool_request("call_side_write", "write", path="side.txt", content="side-only-payload"),
    "Side fixture saved.",
    ANSWERS[2],
    ANSWERS[3],
    "The retry cap applies across the project.",
]


def check_side_tools(tmp, call, requests):
    call(type="prompt", message=PROJECT)
    assert len(requests) == 1
    for prompt, path, result in [
        (SIDE, "blocked.txt", "smoke-guard-denied"),
        ("/router side " + WRITE, "side.txt", "Successfully wrote"),
    ]:
        start = len(requests)
        call(type="prompt", message=prompt, expected_reply=NATIVE[start + 1])
        assert len(requests) == start + 2, (prompt, "expected a tool call and completion")
        first, second = requests[start:]
        assert {tool["function"]["name"] for tool in first["tools"]} == {"read", "write"}
        body = json.dumps(first)
        assert PROJECT in body and prompt.removeprefix("/router side ") in body
        tool = second["messages"][-1]
        assert tool["role"] == "tool" and result in str(tool["content"]), tool
        if path == "side.txt":
            assert (tmp / path).read_text() == "side-only-payload"
            assert SIDE in body and NATIVE[2] in body, "missing prior side exchange"
            for text in ("blocked.txt", "call_side_denied", "blocked-payload", "smoke-guard-denied"):
                assert text not in body, ("raw prior tool history", text)
        else:
            assert not (tmp / path).exists()

    _, notice = call(type="prompt", message="/router retry")
    assert "no diverted question" in notice.lower() and len(requests) == 5, notice
    call(type="prompt", message=FRESH)
    fresh = requests[-1]
    message, = fresh["messages"]
    assert not fresh.get("tools") and message["role"] == "user"
    assert message["content"] in (FRESH, [{"type": "text", "text": FRESH}])
    check_main(call, requests, MAIN)
    state, _ = call(type="get_state")
    return state["sessionFile"]


def check_main(call, requests, prompt):
    before = len(requests)
    call(type="prompt", message=prompt)
    assert len(requests) == before + 1
    transcript, _ = call(type="get_messages")
    for messages in [requests[-1]["messages"], transcript["messages"]]:
        body = json.dumps(messages)
        for text in (PROJECT, ANSWERS[0], MAIN, prompt):
            assert text in body, ("missing main message", text)
        if prompt == RESUMED:
            assert ANSWERS[3] in body, "missing pre-resume answer"
        for text in (SIDE, WRITE, NATIVE[2], NATIVE[4], FRESH, NATIVE[5], "side.txt", "blocked.txt",
                     "side-only-payload", "blocked-payload", "call_side", "Successfully wrote", "smoke-guard-denied"):
            assert text not in body, ("leak into main", text)
        assert not any(m["role"] in ("tool", "toolResult") for m in messages)
    assert NATIVE[before] in json.dumps(transcript["messages"])


def check_history(router, expected):
    uri = (router / "routes.sqlite").as_uri() + "?mode=ro"
    with closing(sqlite3.connect(uri, uri=True)) as db:
        rows = db.execute("SELECT route, role, text FROM messages ORDER BY id").fetchall()
    assert rows == expected, ("expected one row per visible message", rows)


def check_auto_task(tmp):
    router = tmp / "router"
    (router / "config.json").write_text(json.dumps({"saveHistory": True, "sideTools": True}))
    project = "We are adding keyboard shortcuts to a terminal app. We plan to use Ctrl+Shift+Space for switching sessions."
    task = "Implement a test for this shortcut and run it."
    rule = "Follow TigerStyle throughout this project. Give every loop an explicit upper bound."
    (tmp / "shortcut.mjs").write_text('export const switchSession = "Ctrl+Shift+Space";')
    test = """import { test } from "node:test";
import assert from "node:assert/strict";
import { switchSession } from "./shortcut.mjs";
test("session shortcut binding", () => assert.equal(switchSession, "Ctrl+Shift+Space"));
"""
    answers = [
        "The shortcut is defined in shortcut.mjs.",
        tool_request("call_test_write", "write", path="shortcut.test.mjs", content=test),
        tool_request("call_test_run", "bash", command="node --test shortcut.test.mjs"),
        "The shortcut test passed.",
        "I'll apply that rule to every loop.",
    ]
    with mock_provider(answers) as (endpoint, requests), launch(tmp, endpoint, tools="read,write,bash") as call:
        call(type="prompt", message=project)
        call(type="prompt", message=task, expected_reply=answers[3])
        assert len(requests) == 4 and task in json.dumps(requests[1]) and project in json.dumps(requests[1])
        result = requests[3]["messages"][-1]
        assert result["role"] == "tool" and "pass 1" in str(result["content"]), result
        call(type="prompt", message=rule, expected_reply=answers[4])
        assert (tmp / "shortcut.test.mjs").read_text() == test
        transcript, _ = call(type="get_messages")
        for messages in (requests[-1]["messages"], transcript["messages"]):
            body = json.dumps(messages)
            assert project in body and rule in body
            for text in (task, answers[3], "shortcut.test.mjs", "session shortcut binding", "call_test_", "pass 1"):
                assert text not in body, ("task leaked into main", text)
        assert answers[4] in json.dumps(transcript["messages"])
    # The write and bash calls and their raw results must not create history rows.
    check_history(router, [
        ("main", "user", project), ("main", "assistant", answers[0]),
        ("side", "user", task), ("side", "assistant", answers[3]),
        ("main", "user", rule), ("main", "assistant", answers[4]),
    ])
    print("PASS: automatic side task wrote and ran a Node test, kept the project rule on main, 6 SQLite rows")


def run(side_tools, laya):
    source = Path(os.environ.get("PI_CONTEXT_ROUTER_DIR", "~/.pi/agent/context-router")).expanduser().resolve()
    with tempfile.TemporaryDirectory(prefix="pi-context-router-test-") as folder:
        tmp = Path(folder)
        router = tmp / "router"
        router.mkdir()
        if not side_tools:
            (router / "config.json").write_text(json.dumps({"saveHistory": True, "sideTools": False}))
        for name in (".venv", "model") if laya else ():
            (router / name).symlink_to((source / name).resolve(strict=True), target_is_directory=True)
        with mock_provider(NATIVE if side_tools else ANSWERS) as (endpoint, requests):
            if side_tools:
                with launch(tmp, endpoint, side_tools=True) as call:
                    session = check_side_tools(tmp, call, requests)
                assert Path(session).is_file()
                with launch(tmp, endpoint, side_tools=True, resume=session) as call:
                    check_main(call, requests, RESUMED)
                assert len(requests) == len(NATIVE)
                assert not (router / "routes.sqlite").exists(), "history should be off by default"
                print("PASS: permission hook, side follow-up, write, retry blocked, fresh, isolation before and after resume")
                return check_auto_task(tmp)
            with launch(tmp, endpoint) as call:
                expected = check(call, requests)
        check_history(router, expected)
    print(f"PASS: package discovery, routing, context isolation, overrides, retry, {len(expected)} SQLite rows")


if __name__ == "__main__":
    if not __debug__:
        raise SystemExit("Run without -O to enable smoke assertions")
    parser = argparse.ArgumentParser()
    parser.add_argument("--side-tools", action="store_true", help="Run only the default tool-enabled side test")
    parser.add_argument("--laya", action="store_true", help="Use an existing optional Laya installation")
    args = parser.parse_args()
    if not args.side_tools:
        run(False, args.laya)
    run(True, args.laya)
