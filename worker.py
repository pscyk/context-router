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
    result = model.predict(state, QUESTION)
    # Never classify a clipped request. The omitted text can change the user's intent.
    if result["usage"]["truncated"]:
        return {"error": "truncated"}
    answer = result["answers"]["route"]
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
