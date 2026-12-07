"""The one fixed tokenizer every size is counted with.

The spec is pinned in the log when the store is made, so a change of model never
resizes the levels. Specs:
  tiktoken:<encoding>   e.g. tiktoken:o200k_base (the default)
  hf:<path>             a tokenizer.json read by the tokenizers library
  bytes4                ceil(UTF-8 bytes / 4); the design's own conversion, for tests
"""

from __future__ import annotations

import functools
import os

from . import config


class TokenizerError(RuntimeError):
    pass


class Tokenizer:
    def __init__(self, spec: str):
        self.spec = spec
        kind, _, arg = spec.partition(":")
        if kind == "tiktoken":
            os.environ.setdefault("TIKTOKEN_CACHE_DIR", str(config.VENDOR / "tiktoken"))
            try:
                import tiktoken
            except ImportError as e:
                raise TokenizerError(
                    f"tokenizer {spec} needs the tiktoken package (pip install tiktoken)"
                ) from e
            enc = tiktoken.get_encoding(arg or "o200k_base")
            self._count = lambda t: len(enc.encode(t, disallowed_special=()))
        elif kind == "hf":
            from tokenizers import Tokenizer as HFTokenizer

            tok = HFTokenizer.from_file(arg)
            self._count = lambda t: len(tok.encode(t, add_special_tokens=False).ids)
        elif kind == "bytes4":
            self._count = lambda t: (len(t.encode("utf-8")) + 3) // 4
        else:
            raise TokenizerError(f"unknown tokenizer spec {spec!r}")

    @functools.lru_cache(maxsize=65536)
    def count(self, text: str) -> int:
        return self._count(text)


@functools.lru_cache(maxsize=8)
def get(spec: str) -> Tokenizer:
    return Tokenizer(spec)


def available(spec: str) -> bool:
    try:
        get(spec)
        return True
    except Exception:
        return False
