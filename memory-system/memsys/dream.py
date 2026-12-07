"""Dreaming: made from memory, for fun, and never changes it (see docs/DREAMING.md).

  draw    the program draws the sample (the day, sometimes a lag block, a few remote blocks)
  commit  check the dream the session wrote and file it, with its sources beside it
  recall  a dream came up or was asked for: show it, and note it in the dream log
  surface at session start, maybe bring one dream to mind, at a chance set by the budget
  delete  the user removes a dream for good: its files go, and the log notes it

Dreams live in dreams/ beside the store: <key>.md (the dream alone), <key>.sources.md (what
it was made from) and log.jsonl (draws, dreams, recalls, deletes). Nothing here writes to the memory log.
"""

from __future__ import annotations

import datetime as dt
import json
import math
import random
import re
from pathlib import Path

from . import config
from .model import chance, learn, need
from .store import SealedError, Store, StoreError
from .textutil import days_between, today

ID_RE = re.compile(r"\b\d{8}-[0-9a-f]{4,32}\.\d+\b")
WRITE_RULES = """How to write the dream

Write it as a dream, in the present tense, in images. Take fragments from the material below:
a person, a place, a thing, a feeling, a few words someone said, never a memory retold whole.
Join about two at a time; things that never met meet, people change into one another, the day's
matters come back strange. Start among the day's fragments and drift toward the older ones, the
way a night does. Don't explain, don't conclude, don't quote: no 「…」 marks, no IDs, no sources.
Only the dream goes in the file, nothing else. At most {max_tokens} tokens."""


class DreamError(RuntimeError):
    pass


# where dreams are -----------------------------------------------------------------------


def dreams_dir(store: Store) -> Path:
    p = store.root.parent / "dreams"
    p.mkdir(parents=True, exist_ok=True)
    return p


def settings(store: Store) -> dict:
    return store.cfg["dream"]


def log_entries(store: Store) -> list[dict]:
    p = dreams_dir(store) / "log.jsonl"
    if not p.exists():
        return []
    return [json.loads(ln) for ln in p.read_text(encoding="utf-8").splitlines() if ln.strip()]


def _log(store: Store, entry: dict) -> None:
    entry = {"time": dt.datetime.now().isoformat(timespec="seconds"), **entry}
    with (dreams_dir(store) / "log.jsonl").open("a", encoding="utf-8") as f:
        f.write(json.dumps(entry, ensure_ascii=False) + "\n")


def dreams(store: Store, entries: list[dict] | None = None) -> list[dict]:
    """Every filed dream not deleted, oldest first: key, date, tokens."""
    log = log_entries(store) if entries is None else entries
    gone = {e["key"] for e in log if e["op"] == "delete"}
    return [e for e in log if e["op"] == "dream" and e["key"] not in gone]


def _key(store: Store, date: str) -> str:
    # a deleted dream's key stays taken, so its old recalls never count for a new dream
    taken = {e["key"] for e in log_entries(store) if e["op"] == "dream"}
    if date not in taken:
        return date
    n = 2
    while f"{date}-{n}" in taken:
        n += 1
    return f"{date}-{n}"


# the sample ---------------------------------------------------------------------------


def _entropy(ps: list[float]) -> float:
    return -sum(p * math.log2(p) for p in ps if p > 0)


def temper(q: list[float], width: float) -> tuple[list[float], float, float]:
    """π ∝ q^(1/τ), with τ found by halving so that the draw's entropy is width · log2 N.
    Returns (π, τ, W reached)."""
    n = len(q)
    if n == 0:
        return [], 1.0, 0.0
    if n == 1:
        return [1.0], 1.0, 0.0
    logq = [math.log(max(x, 1e-12)) for x in q]
    target = max(0.0, min(1.0, width)) * math.log2(n)

    def dist(tau: float) -> list[float]:
        m = max(logq)
        w = [math.exp((x - m) / tau) for x in logq]
        s = sum(w)
        return [x / s for x in w]

    lo, hi = 1e-4, 1e4  # entropy grows with τ: sharp near lo, even near hi
    for _ in range(80):
        mid = math.sqrt(lo * hi)
        if _entropy(dist(mid)) < target:
            lo = mid
        else:
            hi = mid
    tau = math.sqrt(lo * hi)
    pi = dist(tau)
    return pi, tau, _entropy(pi)


def gumbel_top_k(pi: list[float], k: int, rng: random.Random) -> list[int]:
    """k indices drawn without replacement in proportion to π."""
    keys = []
    for i, p in enumerate(pi):
        if p <= 0:
            continue
        u = rng.random() or 1e-12
        keys.append((math.log(p) - math.log(-math.log(u)), i))
    return [i for _, i in sorted(keys, reverse=True)[:k]]


def _blocks_by_date(store: Store, st, dates: set[str]) -> list[str]:
    """IDs of live, unsealed blocks wrapped up on these dates, in order, once each."""
    out = []
    for w in st.wrapups:
        if w["date"] in dates:
            for b in w["blocks"]:
                m = st.mems.get(b["id"])
                if b["id"] not in out and not (m and m.sealed):
                    out.append(b["id"])
    return out


def _text(store: Store, st, bid: str) -> str | None:
    """The block's current text: its live copy, or its copy waiting in a summary."""
    m = st.mems.get(bid)
    try:
        if m and m.latest:
            return None if m.sealed else store.text(m.latest.obj)
        for w in st.wrapups:
            for b in w["blocks"]:
                if b["id"] == bid:
                    return store.text(b["obj"])
    except (SealedError, StoreError):
        return None
    return None


def draw(store: Store, date: str | None = None, seed: int | None = None, width: float | None = None) -> dict:
    from .words import WordStats

    cfg = settings(store)
    date = date or today()
    st = store.state()
    seed = seed if seed is not None else random.SystemRandom().randrange(2**31)
    rng = random.Random(seed)
    width = cfg["width"] if width is None else width
    d0 = dt.date.fromisoformat(date)
    days = lambda a, b: {(d0 - dt.timedelta(days=n)).isoformat() for n in range(a, b + 1)}

    # 1. the day: blocks wrapped up today and yesterday, since the last dream
    last = dreams(store)[-1] if dreams(store) else None
    done = set(last.get("day", [])) if last and last.get("date", "") >= (d0 - dt.timedelta(days=1)).isoformat() else set()
    day = [b for b in _blocks_by_date(store, st, days(0, 1)) if b not in done]

    stats = WordStats(store, date)

    def surprisal(bid: str) -> float:
        txt = _text(store, st, bid)
        if txt is None:
            return 0.0
        from .blocks import parse_block

        try:
            words = stats.user_words(parse_block(txt))
        except Exception:
            return 0.0
        ws = [max(0.0, stats.weight(w)) for w in words]
        return sum(ws) / len(ws) if ws else 0.0

    # 2. the lag: sometimes, the most significant block from 5 to 7 days ago
    lag = None
    if rng.random() < cfg["lag_chance"]:
        cands = [b for b in _blocks_by_date(store, st, days(5, 7)) if b not in day
                 and (st.level_of(b) or 1) <= 6]
        if cands:
            lag = max(cands, key=surprisal)

    # 3. the remote: levels 2 to 6, by pull, at the dream's width
    taken = set(day) | {lag}
    cands = [i for lv in range(2, 7) for i in st.level_insts(lv) if i.id not in taken]
    raw = [surprisal(i.id) for i in cands]
    order = sorted(range(len(cands)), key=lambda k: raw[k])
    rank = [0.0] * len(cands)
    for r, k in enumerate(order, 1):
        rank[k] = r / len(cands)  # 1/N .. 1: every block keeps some chance
    rows = []
    for i, s_hat in zip(cands, rank):
        R = need(st.mems[i.id].uses, date, st.settings)["R"]
        rows.append({"id": i.id, "level": i.level, "R": R, "s": s_hat, "q": (1 - R) ** cfg["alpha"] * s_hat})
    pi, tau, W = temper([r["q"] for r in rows], width)
    for r, p in zip(rows, pi):
        r["pi"] = p
    picked = [rows[k] for k in gumbel_top_k(pi, cfg["remote"], rng)]

    key = _key(store, date)
    sample = {"key": key, "date": date, "seed": seed, "width": width, "tau": tau, "W": W,
              "W_max": math.log2(len(rows)) if len(rows) > 1 else 0.0, "candidates": len(rows),
              "day": day, "lag": lag, "remote": picked}
    (dreams_dir(store) / f"{key}.sample.json").write_text(json.dumps(sample, ensure_ascii=False, indent=1),
                                                          encoding="utf-8")
    _log(store, {"op": "draw", "key": key, "date": date, "seed": seed})
    return sample


def sample_text(store: Store, sample: dict) -> str:
    st = store.state()
    path = dreams_dir(store) / f"{sample['key']}.md"
    out = [f"Dream {sample['key']}. Write it to: {path}",
           f"Then: mem dream commit {sample['key']}", "",
           WRITE_RULES.format(max_tokens=settings(store)["max_tokens"]), ""]
    parts = [("The day", sample["day"]), ("From about a week ago", [sample["lag"]] if sample["lag"] else []),
             ("Older, fading", [r["id"] for r in sample["remote"]])]
    for title, ids in parts:
        out.append(f"## {title}\n")
        texts = [t for t in (_text(store, st, b) for b in ids) if t]
        out += [t.strip() + "\n" for t in texts] or ["(nothing)\n"]
    return "\n".join(out)


# filing a dream -----------------------------------------------------------------------


def check(store: Store, text: str) -> list[str]:
    errs = []
    if not text.strip():
        errs.append("the dream is empty")
    if "「" in text or "」" in text:
        errs.append("a dream quotes no one: take out the 「…」 marks")
    if ID_RE.search(text):
        errs.append(f"a dream holds no IDs: take out {ID_RE.search(text).group(0)}")
    if re.search(r"(?m)^\s*Source:", text):
        errs.append("a dream holds no Source line; the program keeps its sources beside it")
    n = store.tokenizer().count(text)
    if n > settings(store)["max_tokens"]:
        errs.append(f"the dream is {n} tokens; keep it to {settings(store)['max_tokens']}")
    return errs


def commit(store: Store, key: str) -> dict:
    d = dreams_dir(store)
    sp, dp = d / f"{key}.sample.json", d / f"{key}.md"
    if not sp.exists():
        raise DreamError(f"no sample drawn for {key}: mem dream draw")
    if not dp.exists():
        raise DreamError(f"no dream written at {dp}")
    text = dp.read_text(encoding="utf-8")
    errs = check(store, text)
    if errs:
        raise DreamError("the dream was refused:\n- " + "\n- ".join(errs))
    s = json.loads(sp.read_text(encoding="utf-8"))
    lines = [f"# What the dream of {key} was made from", "",
             f"Drawn {s['date']}, seed {s['seed']}. Width ω = {s['width']}: W = {s['W']:.2f} of "
             f"{s['W_max']:.2f} bits over {s['candidates']} candidates (τ = {s['tau']:.3g}).", "",
             "## The day", ""] + ([f"- {b}" for b in s["day"]] or ["- none"])
    lines += ["", "## From about a week ago", "", f"- {s['lag']}" if s["lag"] else "- none"]
    lines += ["", "## Older, fading", "", "| block | level | R | ŝ | q | π |", "|---|---|---|---|---|---|"]
    lines += [f"| {r['id']} | {r['level']} | {r['R']:.3f} | {r['s']:.2f} | {r['q']:.3f} | {r['pi']:.3f} |"
              for r in s["remote"]] or ["| none | | | | | |"]
    (d / f"{key}.sources.md").write_text("\n".join(lines) + "\n", encoding="utf-8")
    sp.unlink()
    tokens = store.tokenizer().count(text)
    _log(store, {"op": "dream", "key": key, "date": s["date"], "tokens": tokens, "day": s["day"]})
    return {"key": key, "dream": str(dp), "sources": str(d / f"{key}.sources.md"), "tokens": tokens}


# dreams later -------------------------------------------------------------------------


def strength(store: Store, key: str, on: str | None = None) -> float:
    """R_d: the chance the dream is still in mind on `on`. Same curve as memory, S_d from half a day,
    raised by each recall as formula 2 raises a block's."""
    return strengths(store, [key], on=on)[key]


def strengths(store: Store, keys, *, entries: list[dict] | None = None, on: str | None = None) -> dict[str, float]:
    """Read the dream log once for a list, keeping each dream's events in log order."""
    on = on or today()
    cfg, s = settings(store), store.state().settings
    histories = {key: [] for key in keys}
    for e in log_entries(store) if entries is None else entries:
        key = e.get("key")
        if key in histories and e["op"] in ("dream", "recall", "surface"):
            histories[key].append(e)
    return {key: _strength(history, cfg, s, on) for key, history in histories.items()}


def _strength(history, cfg, s, on):
    S, last = None, None
    for e in history:
        d = e.get("date") or e["time"][:10]
        if d > on:
            break
        if S is None:
            S, last = cfg["S0"], d
            continue
        t = max(0, days_between(last, d))
        S = learn(S, chance(t, S), s["a"], cfg["S0"], s["d"])
        last = d
    if S is None:
        return 0.0
    R = chance(max(0, days_between(last, on)), S)
    # Below this a dream is forgotten: it no longer comes to mind (it can still be asked for).
    return 0.0 if R < cfg.get("forget_below", 0) else R


def show(store: Store, key: str, *, rows: list[dict] | None = None) -> str:
    p = dreams_dir(store) / f"{key}.md"
    if not p.exists() or not any(d["key"] == key for d in (dreams(store) if rows is None else rows)):
        raise DreamError(f"no dream {key}")
    return p.read_text(encoding="utf-8").strip()


def delete(store: Store, key: str) -> list[str]:
    """The user's alone: remove the dream's files for good and note it in the dream log, so it
    never comes up again. Returns the files removed."""
    if not any(d["key"] == key for d in dreams(store)):
        raise DreamError(f"no dream {key}")
    d = dreams_dir(store)
    gone = []
    for name in (f"{key}.md", f"{key}.sources.md", f"{key}.sample.json"):
        p = d / name
        if p.exists():
            p.unlink()
            gone.append(name)
    _log(store, {"op": "delete", "key": key, "date": today()})
    return gone


def recall(store: Store, key: str, session: str | None = None) -> str:
    text = show(store, key)
    _log(store, {"op": "recall", "key": key, "date": today(), "session": session})
    return text


def search(store: Store, words: list[str]) -> list[dict]:
    want = [w.lower() for w in words]
    out = []
    for d in reversed(dreams(store)):
        p = dreams_dir(store) / f"{d['key']}.md"
        if not p.exists():
            continue
        text = p.read_text(encoding="utf-8")
        hits = sum(text.lower().count(w) for w in want)
        if hits:
            first = " ".join(text.split())[:80]
            out.append({"key": d["key"], "hits": hits, "R": strength(store, d["key"]), "start": first})
    return sorted(out, key=lambda x: (-x["hits"], -x["R"]))


def surface(store: Store, session: str, on: str | None = None, rng: random.Random | None = None) -> dict | None:
    """At session start: with chance p = min(p_max, R_max · B / L), one dream comes to mind,
    chosen in proportion to R_d. Keeps the expected cost per session at or under B tokens."""
    cfg = settings(store)
    if not cfg["on"] or cfg["budget"] <= 0:
        return None
    on = on or today()
    ds = [(d, strength(store, d["key"], on)) for d in dreams(store)]
    ds = [(d, r) for d, r in ds if r > 0 and (dreams_dir(store) / f"{d['key']}.md").exists()]
    if not ds:
        return None
    rng = rng or random.Random()
    total = sum(r for _, r in ds)
    x, pick = rng.random() * total, ds[-1][0]
    for d, r in ds:
        x -= r
        if x <= 0:
            pick = d
            break
    r_max = max(r for _, r in ds)
    p = min(cfg["p_max"], r_max * cfg["budget"] / max(1, pick["tokens"]))
    if rng.random() >= p:
        return None
    _log(store, {"op": "surface", "key": pick["key"], "date": on, "session": session, "p": round(p, 4)})
    return {"key": pick["key"], "text": show(store, pick["key"]), "p": p}
