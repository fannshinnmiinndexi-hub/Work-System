"""Paths, fixed numbers from the design, and the store's operational config."""

from __future__ import annotations

import copy
import json
import os
from pathlib import Path

REPO = Path(__file__).resolve().parent.parent
VENDOR = REPO / "vendor"
DEFAULT_STORE = REPO / "store"

# Level sizes in tokens: each four times the one above. 1K = 1024 (4 KB read at 4 bytes a token).
LEVEL_SIZES = {1: 1024, 2: 4096, 3: 16384, 4: 65536, 5: 262144, 6: 1048576, 7: None}
# How much one search returns per level: 1K on level 2, doubling to 16K on level 6, 16K on level 7.
SEARCH_BUDGET = {1: 1024, 2: 1024, 3: 2048, 4: 4096, 5: 8192, 6: 16384, 7: 16384}
JUDGED_LEVELS = (1, 2, 3)
FADED_LEVELS = (4, 5, 6)
ARCHIVE = 7

DEFAULT_AREAS = {
    "health": "body, sleep, illness, exercise",
    "mind": "moods, worries, how the user sees themselves",
    "family": "parents, relatives, family events",
    "relationships": "friends, partners, other people close to the user",
    "work": "jobs, colleagues, career",
    "study": "courses, exams, learning for its own sake",
    "money": "income, spending, savings, paperwork",
    "home": "where and how the user lives, moves, daily routines",
    "hobbies": "music, games, sports and other things done for fun",
    "projects": "things the user is building or making",
}

# Starting values: reasoned guesses, fitted later (formulas 1-7).
DEFAULT_SETTINGS = {
    "S0": 30.0,
    "a": 2.0,
    "c": 0.2,
    "d": 0.15,
    "k": 3.0,
    "w": 0.5,
    "beta": 1.0,
    "gamma": 1.0,
}

DEFAULT_CONFIG = {
    "agent_names": {},
    # How the user is named in text-format records ("Fangxin: ..."). Guessed on first import if empty.
    "user_names": [],
    # The command that runs a headless agent. The prompt goes in on stdin; the reply comes back on stdout.
    # It gets no tools and no MCP servers: it only reads and answers, and never runs mem itself.
    "agent_command": ["claude", "-p", "--tools", "", "--strict-mcp-config", "--output-format", "text"],
    "night": {"attempts": 3, "dry_run": True},
    "embedding": {
        "backend": "none",  # none | onnx | sentence-transformers
        "path": "",
        "query_prefix": "",
        "passage_prefix": "",
        "pooling": "mean",
        "max_length": 512,
    },
    "search": {"rrf_k": 60, "bm25_k1": 1.2, "bm25_b": 0.75},
    "recent_active_days": 30,
    "fit": {"min_recalls": 300},
    "eval": {"questions": 40, "recall_share": 0.25, "min_age_days": 7, "using": False},
    # Dreaming (docs/DREAMING.md). on/budget is the switch: off, or budget 0, and no dream comes up by itself.
    "dream": {"on": True, "budget": 60, "p_max": 0.3, "S0": 0.5, "forget_below": 0.1, "alpha": 1.0, "width": 0.6,
              "remote": 3, "lag_chance": 1 / 3, "max_tokens": 600},
}


E5_SMALL = VENDOR / "models" / "multilingual-e5-small"
if (E5_SMALL / "tokenizer.json").exists():
    # The local model kept in vendor/: multilingual-e5 wants these prefixes and mean pooling.
    # Kept as a path relative to this folder, so the folder can move.
    DEFAULT_CONFIG["embedding"] = {
        "backend": "onnx",
        "path": "vendor/models/multilingual-e5-small",
        "query_prefix": "query: ",
        "passage_prefix": "passage: ",
        "pooling": "mean",
        "max_length": 512,
    }


def _plain(s: str) -> str:
    """A Windows path without its extended-length prefix (\\\\?\\ or //?/, as Codex sometimes
    gives), which would keep it from being seen as under the home folder."""
    for prefix in ("\\\\?\\", "//?/"):
        if s.startswith(prefix) and not s[len(prefix):].upper().startswith("UNC"):
            return s[len(prefix):]
    return s


def to_portable(path: str | os.PathLike) -> str:
    """How a path is kept in the store, so the folder can move: relative to this system's
    folder when inside it, '~/…' when under the home folder, otherwise as it is."""
    p = Path(_plain(str(path))).expanduser().resolve()
    for base, prefix in ((REPO, ""), (Path.home(), "~/")):
        try:
            return prefix + p.relative_to(base.resolve()).as_posix()
        except ValueError:
            continue
    return p.as_posix()


def from_portable(path: str | os.PathLike) -> Path:
    """The path a stored one names: '~/…' under the home folder, a relative one inside
    this system's folder, an absolute one as it is."""
    s = str(path)
    if s == "~" or s.startswith(("~/", "~\\")):
        return Path(s).expanduser()
    p = Path(s)
    return p if p.is_absolute() else REPO / p


def store_root(path: str | os.PathLike | None = None) -> Path:
    """The store named, or this system's own. No environment variable: one set for the user
    would send every memory folder to the same store."""
    return Path(path).resolve() if path else DEFAULT_STORE


def _merge(base: dict, over: dict) -> dict:
    out = copy.deepcopy(base)
    for k, v in over.items():
        if isinstance(v, dict) and isinstance(out.get(k), dict):
            out[k] = _merge(out[k], v)
        else:
            out[k] = v
    return out


def _migrate(saved: dict) -> dict:
    """A config is saved whole, defaults included, so an old default reads like a choice. 0.6.14:
    dreams fade faster; a dream S0 of 2.0 with no forget_below beside it is the old default."""
    d = saved.get("dream")
    if isinstance(d, dict) and d.get("S0") == 2.0 and "forget_below" not in d:
        d.pop("S0")
    return saved


def load_config(root: Path) -> dict:
    p = root / "config.json"
    if p.exists():
        return _merge(DEFAULT_CONFIG, _migrate(json.loads(p.read_text(encoding="utf-8"))))
    return copy.deepcopy(DEFAULT_CONFIG)


def save_config(root: Path, cfg: dict) -> None:
    (root / "config.json").write_text(
        json.dumps(cfg, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
    )
