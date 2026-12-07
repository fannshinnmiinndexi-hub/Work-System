"""Meaning search (formula 9): a local multilingual embedding model.

Backends, set in config.json under "embedding":
  none                    meaning search is off; search is keyword only
  onnx                    "path": a folder with model.onnx (or onnx/model.onnx) and tokenizer.json,
                          run by onnxruntime; e.g. multilingual-e5 or BGE-M3 exported to ONNX.
                          A relative path is inside this system's folder (vendor/models/...).
  sentence-transformers   "path": a model name or folder, if that package is installed
For local models, vectors are cached in index/ by model assets, settings, and block text hash.
"""

from __future__ import annotations

import functools
import json
import os
import stat
import threading
from pathlib import Path

from .config import from_portable
from .numeric import np
from .textutil import sha256


class EmbedError(RuntimeError):
    pass


class Embedder:
    name = "base"
    cache_key: str | None = None

    def __init__(self, cfg: dict):
        self.cfg = cfg

    def _embed(self, texts: list[str]) -> np.ndarray:
        raise NotImplementedError

    def embed(self, texts: list[str], kind: str = "passage") -> np.ndarray:
        prefix = self.cfg.get("query_prefix" if kind == "query" else "passage_prefix", "") or ""
        if not texts:
            return np.zeros((0, 1), dtype=np.float32)
        out = []
        for i in range(0, len(texts), 16):
            out.append(self._embed([prefix + t for t in texts[i : i + 16]]))
        v = np.vstack(out).astype(np.float32)
        n = np.linalg.norm(v, axis=1, keepdims=True)
        n[n == 0] = 1.0
        return v / n


def _onnx_files(root: Path) -> tuple[Path | None, Path | None]:
    model = next((p for p in (root / "model.onnx", root / "onnx" / "model.onnx",
                              root / "onnx" / "model_quantized.onnx") if p.is_file()), None)
    tokenizer = next((p for p in (root / "tokenizer.json", root / "onnx" / "tokenizer.json") if p.is_file()), None)
    return model, tokenizer


class OnnxEmbedder(Embedder):
    def __init__(self, cfg: dict):
        super().__init__(cfg)
        import onnxruntime as ort
        from tokenizers import Tokenizer

        root = from_portable(cfg["path"])
        model, tok = _onnx_files(root)
        if model is None or tok is None:
            raise EmbedError(f"no model.onnx and tokenizer.json under {root}")
        self.name = f"onnx:{root.name}:{model.name}"
        self.sess = ort.InferenceSession(str(model), providers=["CPUExecutionProvider"])
        self.inputs = {i.name for i in self.sess.get_inputs()}
        self.tok = Tokenizer.from_file(str(tok))
        self.tok.enable_truncation(int(cfg.get("max_length", 512)))
        self.tok.enable_padding()

    def _embed(self, texts):
        enc = self.tok.encode_batch(texts)
        ids = np.array([e.ids for e in enc], dtype=np.int64)
        mask = np.array([e.attention_mask for e in enc], dtype=np.int64)
        feed = {"input_ids": ids, "attention_mask": mask}
        if "token_type_ids" in self.inputs:
            feed["token_type_ids"] = np.zeros_like(ids)
        outs = self.sess.run(None, {k: v for k, v in feed.items() if k in self.inputs})
        names = [o.name for o in self.sess.get_outputs()]
        if "sentence_embedding" in names:
            return outs[names.index("sentence_embedding")]
        hidden = outs[0]
        if hidden.ndim == 2:
            return hidden
        if self.cfg.get("pooling", "mean") == "cls":
            return hidden[:, 0]
        m = mask[..., None].astype(np.float32)
        return (hidden * m).sum(1) / np.clip(m.sum(1), 1e-9, None)


class STEmbedder(Embedder):
    def __init__(self, cfg: dict):
        super().__init__(cfg)
        from sentence_transformers import SentenceTransformer

        local = from_portable(cfg["path"])
        self.model = SentenceTransformer(str(local) if local.is_dir() else cfg["path"])
        self.name = f"st:{cfg['path']}"

    def _embed(self, texts):
        return np.asarray(self.model.encode(texts, normalize_embeddings=False))


_override: Embedder | None = None


def set_embedder(e: Embedder | None) -> None:
    """For tests and evaluation: use this embedder instead of the configured one."""
    global _override
    _override = e
    _cached.cache_clear()


@functools.lru_cache(maxsize=2)
def _cached(backend: str, path: str, qp: str, pp: str, pooling: str, max_length: int, assets: tuple | None) -> Embedder:
    cfg = {"backend": backend, "path": path, "query_prefix": qp, "passage_prefix": pp, "pooling": pooling,
           "max_length": max_length}
    embedder = OnnxEmbedder(cfg) if backend == "onnx" else STEmbedder(cfg)
    if assets != _local_assets(backend, path):
        raise EmbedError("embedding model files changed while loading; retry the search")
    if assets is not None:
        embedder.cache_key = sha256(json.dumps(["embedding-v1", cfg, assets], sort_keys=True))
    return embedder


def _local_assets(backend: str, path: str) -> tuple | None:
    """Identify local assets with file metadata, including weights stored beside the model."""
    root = from_portable(path)
    if not root.is_dir():
        return None
    folders = [root]
    paths = set()
    if backend == "onnx":
        model, tokenizer = _onnx_files(root)
        if model is None or tokenizer is None:
            return None
        paths.update((model, tokenizer))
        if model.parent.is_symlink() or model.parent.is_junction():
            folders.append(model.parent)
    for folder in folders:
        for directory, dirs, names in os.walk(folder):
            if ".git" in dirs:
                dirs.remove(".git")
            paths.update(Path(directory) / name for name in names)
    assets = []
    for asset in paths:
        try:
            info = asset.stat()
        except FileNotFoundError:
            continue
        if stat.S_ISREG(info.st_mode):
            assets.append((asset.relative_to(root).as_posix(), info.st_dev, info.st_ino, info.st_size,
                           info.st_mtime_ns, info.st_ctime_ns))
    return tuple(sorted(assets))


_load_lock = threading.Lock()


def get_embedder(cfg: dict) -> Embedder | None:
    if _override is not None:
        return _override
    e = cfg.get("embedding", {})
    backend = e.get("backend", "none")
    if backend == "st":
        backend = "sentence-transformers"
    if backend not in ("onnx", "sentence-transformers"):
        return None
    path = e.get("path", "")
    assets = _local_assets(backend, path)
    # lru_cache protects its map, but concurrent misses still construct separate native Sessions.
    with _load_lock:
        return _cached(backend, path, e.get("query_prefix") or "", e.get("passage_prefix") or "",
                       e.get("pooling", "mean"), int(e.get("max_length", 512)), assets)
