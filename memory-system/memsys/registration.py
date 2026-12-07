"""Work System install receipts. A receipt never authorizes deleting a memory folder."""
import hashlib
import json
import os
import sys
import tempfile
from pathlib import Path


def key(path):
    return hashlib.sha256(os.path.normcase(str(Path(path).resolve())).encode()).hexdigest()


def receipts():
    return Path.home() / ".work-system" / "registrations" / key(sys.executable)


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def record(folder, hooks, files):
    root = receipts()
    root.mkdir(parents=True, exist_ok=True)
    receipt = {"hooks": hooks, "files": {p: digest(f) for p, f in files.items()}}
    with tempfile.NamedTemporaryFile(mode="w", encoding="utf-8", dir=root, delete=False) as f:
        json.dump(receipt, f, ensure_ascii=False)
    Path(f.name).replace(root / (key(folder) + ".json"))
