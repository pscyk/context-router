"""Stage a verified English Laya snapshot. Inference never needs the hub."""
import hashlib
import os
from pathlib import Path
import shutil
import sys
import tempfile

target = Path(sys.argv[1]).resolve()
manifest = Path(__file__).with_name("model.sha256")
files = dict(line.split()[::-1] for line in manifest.read_text().splitlines())


def verify(directory):
    for name, digest in files.items():
        with (directory / name).open("rb") as f:
            if hashlib.file_digest(f, "sha256").hexdigest() != digest:
                raise SystemExit(f"Laya checkpoint mismatch in {name}. Check the English snapshot.")


if target.exists():
    verify(target)
else:
    source = os.getenv("PI_LAYA_MODEL_SOURCE")
    if not source:
        from huggingface_hub import snapshot_download
        source = snapshot_download("aac6fef/laya-mlx",
                                   revision="20aed815fc6acde75733882e7ec0e3f28aeb9717",
                                   allow_patterns=list(files))
    with tempfile.TemporaryDirectory(dir=target.parent) as tmp:
        stage = Path(tmp) / "model"
        for name in files:
            (stage / name).parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(Path(source) / name, stage / name)
        verify(stage)
        stage.rename(target)
print("Verified English Laya MLX.")
