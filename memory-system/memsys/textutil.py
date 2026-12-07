"""Small shared helpers: hashing, dates, quotes."""

from __future__ import annotations

import datetime as dt
import hashlib
import json
import re

OPEN_Q = "「"
CLOSE_Q = "」"


class QuoteError(ValueError):
    pass


def sha256(text: str) -> str:
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def sha256_bytes(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


# A day runs until 5:00 AM: the hours after midnight count as the day before (Fangxin, 2026-11-24).
DAY_START_HOUR = 5


def day_of(t: dt.datetime) -> str:
    """The day a local time belongs to: before DAY_START_HOUR it is still the day before."""
    return (t - dt.timedelta(hours=DAY_START_HOUR)).date().isoformat()


def today() -> str:
    return day_of(dt.datetime.now())


def now_local() -> str:
    return dt.datetime.now().replace(microsecond=0).isoformat()


def is_date(s: str) -> bool:
    if not isinstance(s, str) or not re.fullmatch(r"\d{4}-\d{2}-\d{2}", s):
        return False
    try:
        dt.date.fromisoformat(s)
        return True
    except ValueError:
        return False


def days_between(earlier: str, later: str) -> int:
    return (dt.date.fromisoformat(later) - dt.date.fromisoformat(earlier)).days


def add_days(day: str, n: int) -> str:
    return (dt.date.fromisoformat(day) + dt.timedelta(days=n)).isoformat()


def extract_quotes(text: str) -> list[str]:
    """Top-level 「…」 quotes. A quote may hold 「」 pairs of its own (the user's own
    quote marks); they stay inside it."""
    out: list[str] = []
    depth = 0
    start = 0
    for i, ch in enumerate(text):
        if ch == OPEN_Q:
            if depth == 0:
                start = i + 1
            depth += 1
        elif ch == CLOSE_Q:
            if depth == 0:
                raise QuoteError("a 」 has no 「 before it")
            depth -= 1
            if depth == 0:
                out.append(text[start:i])
    if depth:
        raise QuoteError("a 「 is never closed")
    return out


def strip_quotes(text: str) -> str:
    """The text with every quote's content removed (marks kept)."""
    out = []
    depth = 0
    for ch in text:
        if ch == OPEN_Q:
            if depth == 0:
                out.append(ch)
            depth += 1
        elif ch == CLOSE_Q:
            depth = max(0, depth - 1)
            if depth == 0:
                out.append(ch)
        elif depth == 0:
            out.append(ch)
    return "".join(out)


def normalize_newlines(text: str) -> str:
    return text.replace("\r\n", "\n").replace("\r", "\n")


def dumps(obj) -> str:
    return json.dumps(obj, ensure_ascii=False, sort_keys=True, separators=(",", ":"))


def extract_json(text: str):
    """The first JSON object in an agent's reply, fenced or not."""
    fence = re.search(r"```(?:json)?\s*\n(.*?)\n```", text, re.S)
    candidates = [fence.group(1)] if fence else []
    start = text.find("{")
    if start >= 0:
        depth = 0
        in_str = False
        esc = False
        for i in range(start, len(text)):
            ch = text[i]
            if in_str:
                if esc:
                    esc = False
                elif ch == "\\":
                    esc = True
                elif ch == '"':
                    in_str = False
            elif ch == '"':
                in_str = True
            elif ch == "{":
                depth += 1
            elif ch == "}":
                depth -= 1
                if depth == 0:
                    candidates.append(text[start : i + 1])
                    break
    for c in candidates:
        try:
            return json.loads(c)
        except json.JSONDecodeError:
            continue
    raise ValueError("no JSON object found in the reply")
