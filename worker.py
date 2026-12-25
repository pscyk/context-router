"""One resident, offline English Laya model. One response per JSON line, in order."""

import json
import os
from pathlib import Path
import sys
from time import perf_counter

os.environ["HF_HUB_OFFLINE"] = "1"
os.environ["HF_HUB_DISABLE_TELEMETRY"] = "1"

QUESTION = {"route": {
    "type": "choice",
    "instructions": "What is the user's intent in the latest message?",
    "criteria": {
        "main": "instruction or approval",
        "side": "question about the project",
        "fresh": "unrelated topic",
    },
}}


# A lasting instruction and a one-off check can both be imperatives. Ask
# about purpose and scope together, using the current action as the state.
TASK_QUESTIONS = {
    "purpose": {
        "type": "choice",
        "instructions": "What does the developer want to do?",
        "criteria": {
            "main": "change the software or define a rule",
            "side": "write a test, run a check, or inspect something",
        },
    },
    "scope": {
        "type": "choice",
        "instructions": "How should this task be handled?",
        "criteria": {
            "main": "make a lasting change or apply an ongoing rule",
            "side": "run a check, write a test, or investigate",
        },
    },
}


def task_choice(answers):
    # Equal weight for both views. A task must never go to a tool-free fresh chat.
    scores = {
        key: sum(answers[q]["probabilities"][key] for q in TASK_QUESTIONS) / len(TASK_QUESTIONS)
        for key in ("main", "side")
    }
    return {"choice": max(scores, key=scores.get), "probabilities": {**scores, "fresh": 0.0}}


def load_model():
    path = Path(sys.argv[1]).expanduser().resolve(strict=True)
    if json.loads((path / "mlx_config.json").read_text()).get("repository") != "aac6fef/laya-mlx":
        raise ValueError("Expected the English Laya MLX checkpoint")
    import laya_mlx
    import mlx.core as mx

    model = laya_mlx.load(path, local_files_only=True)
    mx.synchronize()
    return model


def classify(model, data):
    project, previous, message = (data[k] for k in ("project", "previous", "message"))
    if not message.strip() or len((project + previous + message).encode()) > 16_384:
        return {"error": "input"}
    state = (f"Project: {project}\n"
             f"Last side reply: {previous or '-'}\n"
             f"Latest message: {message}")
    start = perf_counter()
    task = data.get("task", False)
    result = model.predict(message, TASK_QUESTIONS) if task else model.predict(state, QUESTION)
    # Never classify a clipped request. The omitted text can change the user's intent.
    if result["usage"]["truncated"]:
        return {"error": "truncated"}
    answer = task_choice(result["answers"]) if task else result["answers"]["route"]
    return {
        "route": answer["choice"],
        "probabilities": answer["probabilities"],
        "ms": round((perf_counter() - start) * 1_000, 3),
    }


def main():
    model = load_model()
    # JSON escaping can expand a byte of input to six characters.
    while line := sys.stdin.buffer.readline(100_000):
        if not line.endswith(b"\n"):
            return 1
        try:
            result = classify(model, json.loads(line))
            payload = json.dumps(result, allow_nan=False)
        except Exception:
            # No tracebacks, model output, or user text in the extension log.
            payload = '{"error":"prediction"}'
        print(payload, flush=True)


if __name__ == "__main__":
    try:
        sys.exit(main())
    except Exception:
        sys.exit("Laya worker unavailable")
