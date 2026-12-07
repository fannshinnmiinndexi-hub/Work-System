"""The stability model in shadow, rule comparison, and fitting the settings.

Fitting is a discrete-time survival fit, and it is this build's own construction: each
night after a use, a block's chance of being needed (recalled) is
    h = h0[level] · exp(Need),   Need = ln R + β·C − γ·closed
so the need score is the log of relative hazard, as the design reads it ("ranks as if
it were e times as likely"). Each recall ends a gap; gaps still open at fit time are
censored, and are part of the data. A separate baseline per level compares blocks only
with others on the same level. C is taken at the month each gap starts (an approximation).
"""

from __future__ import annotations

import bisect
import math
import random
from collections import defaultdict

from . import config
from .checks import CLOSED
from .model import KIND_ORDER, chance, learn, worn
from .numeric import np
from .store import SealedError, State, Store, StoreError, in_force
from .textutil import days_between, today

PARAMS = ("a", "c", "d", "k", "w", "beta", "gamma", "S0")


def recall_count(st: State) -> int:
    return sum(1 for m in st.mems.values() for u in m.uses if u["kind"] == "recall")


def status_text(store: Store) -> str:
    st = store.state()
    need = store.cfg["fit"]["min_recalls"]
    n = recall_count(st)
    s = ", ".join(f"{k}={st.settings[k]:g}" for k in PARAMS)
    return (f"Fading rule on levels 4 to 6: {st.fading}. Settings: {s}.\n"
            f"Recalls logged (wrapped up): {n}; fitting starts at {need}.")


# replaying history under another rule -----------------------------------------------------


def replay_alt(store: Store, rule: str, settings: dict | None = None) -> State:
    """Replay the log, but fade levels 4 to 6 by `rule` (and `settings`) at every night.
    The memory session's decisions on levels 1 to 3 are kept as they were."""
    from .night import Builder, program_part

    st = State()
    for e in in_force(store.log.entries()):
        op = e["op"]
        if op == "move" and e.get("actor") == "program":
            continue
        if op == "archive" and st.mems.get(e["id"]) and st.mems[e["id"]].latest:
            lv = st.mems[e["id"]].latest.level
            if lv == config.ARCHIVE:
                continue
            e = dict(e, **{"from": lv})
        if op == "night" and e.get("status") == "applied":
            if settings:
                st.settings = dict(settings)
            b = Builder(store, st, e["date"])
            program_part(b, rule)
        try:
            st.apply(e)
        except StoreError:
            continue  # an entry that depended on the real fading (e.g. a pause already done)
        if settings and op in ("init", "setting"):
            st.settings = dict(settings)
    return st


def compare_rules(store: Store, settings: dict | None = None) -> dict:
    from .evaluate import find, questions, resolve
    from .search import Index

    qs = [q for q in questions(store) if q.get("block")]
    out = {}
    for rule in ("last_use", "need"):
        st = replay_alt(store, rule, settings)
        idx = Index(store)
        found = 0
        levels = []
        for q in qs:
            want = q["block"] if q.get("historical") else resolve(store, st, q["block"])
            f = find(store, st, want, q["question"], idx)
            if f["found"]:
                found += 1
                levels.append(f["found"])
        out[rule] = {"questions": len(qs), "found": found,
                     "mean_level": (sum(levels) / len(levels)) if levels else None}
    return out


def format_compare(res: dict) -> str:
    lines = []
    for rule, r in res.items():
        ml = f", mean level {r['mean_level']:.2f}" if r["mean_level"] else ""
        lines.append(f"{rule}: {r['found']} of {r['questions']} found{ml}")
    return "\n".join(lines) or "No questions yet."


# fitting ---------------------------------------------------------------------------------


def _timeline(store: Store) -> dict[str, list[tuple[str, int, bool]]]:
    """For each block: (date, level, closed) after each change."""
    st = State()
    tl: dict[str, list] = defaultdict(list)
    for e in in_force(store.log.entries()):
        st.apply(e)
        bid = e.get("id")
        if e["op"] in ("place", "move", "archive", "version") and bid in st.mems:
            inst = st.mems[bid].latest
            try:
                closed = (store.block(inst.obj).status or "") in CLOSED
            except (SealedError, StoreError):
                closed = False
            tl[bid].append((e.get("ts", "")[:10], inst.level, closed))
    return tl


def segments(store: Store, until: str | None = None, max_points: int = 1_500_000, seed: int = 0):
    """Gaps between uses: (uses before, gap length, ended by recall, level per night,
    closed at start, C at start)."""
    from .words import WordStats

    until = until or today()
    st = store.state()
    tl = _timeline(store)
    stats_cache: dict[str, WordStats] = {}
    segs = []
    for bid, m in st.mems.items():
        if m.sealed or not m.uses or not m.latest:
            continue
        uses = sorted(m.uses, key=lambda u: (u["date"], KIND_ORDER.get(u["kind"], 9)))
        blk = store.block(m.latest.obj)
        points = tl.get(bid, [])
        for i, u in enumerate(uses):
            end = uses[i + 1] if i + 1 < len(uses) else None
            T = days_between(u["date"], end["date"] if end else until)
            if T < 0:
                continue
            event = bool(end and end["kind"] == "recall")
            levels = []
            closed = False
            pdates = [d for d, _, _ in points]
            for t in range(T + 1):
                k = bisect.bisect_right(pdates, _add(u["date"], t)) - 1
                lv, cl = (points[k][1], points[k][2]) if k >= 0 else (2, False)
                levels.append(lv)
                if t == 0:
                    closed = cl
            month = u["date"][:7]
            if month not in stats_cache:
                stats_cache[month] = WordStats(store, min(until, _month_end(month)))
            C = stats_cache[month].C(blk)
            segs.append({"id": bid, "prior": uses[: i + 1], "T": T, "event": event, "levels": levels,
                         "closed": closed, "C": C, "weight": 1.0})
    total = sum(s["T"] + 1 for s in segs)
    if total > max_points:
        rng = random.Random(seed)
        keep_p = max_points / total
        kept = []
        for s in segs:
            if s["event"]:
                kept.append(s)
            elif rng.random() < keep_p:
                kept.append(dict(s, weight=1.0 / keep_p))
        segs = kept
    return segs


def _add(day: str, n: int) -> str:
    import datetime as dt

    return (dt.date.fromisoformat(day) + dt.timedelta(days=n)).isoformat()


def _month_end(month: str) -> str:
    import calendar

    y, mo = int(month[:4]), int(month[5:7])
    return f"{month}-{calendar.monthrange(y, mo)[1]:02d}"


def _unpack(x: np.ndarray, levels: list[int]) -> tuple[dict, dict]:
    s = {"a": math.exp(x[0]), "c": math.exp(x[1]), "d": x[2], "k": math.exp(x[3]),
         "w": 1 / (1 + math.exp(-x[4])), "beta": x[5], "gamma": x[6], "S0": math.exp(x[7])}
    h0 = {lv: math.exp(x[8 + i]) for i, lv in enumerate(levels)}
    return s, h0


def _pack(s: dict, h0: dict, levels: list[int]) -> np.ndarray:
    w = min(max(s["w"], 1e-3), 1 - 1e-3)
    return np.array([math.log(s["a"]), math.log(s["c"]), s["d"], math.log(s["k"]), math.log(w / (1 - w)),
                     s["beta"], s["gamma"], math.log(s["S0"])] + [math.log(h0[lv]) for lv in levels])


def _stability_from(prior: list[dict], s: dict) -> float:
    S, last = None, None
    for u in prior:
        if S is None:
            S, last = s["S0"], u["date"]
            continue
        t = max(0, days_between(last, u["date"]))
        Su = worn(S, t, s["k"], s["w"])
        S = learn(Su, chance(t, Su), s["c"] if u["kind"] == "link" else s["a"], s["S0"], s["d"])
        last = u["date"]
    return S


def loglik(x: np.ndarray, segs: list[dict], levels: list[int]) -> float:
    s, h0 = _unpack(x, levels)
    if not (0 <= s["d"] <= 2 and s["S0"] < 3650 and s["k"] < 100):
        return -1e18
    total = 0.0
    for g in segs:
        S = _stability_from(g["prior"], s)
        t = np.arange(g["T"] + 1, dtype=float)
        kS = s["k"] * S
        Su = np.where(t <= kS, S, S * (kS / np.maximum(t, 1e-9)) ** s["w"])
        R = 1.0 / (1.0 + t / (9.0 * Su))
        base = np.array([h0[lv] for lv in g["levels"]])
        h = np.clip(base * R * math.exp(s["beta"] * g["C"] - s["gamma"] * (1.0 if g["closed"] else 0.0)), 1e-12, 0.999)
        if g["event"]:
            ll = np.log1p(-h[:-1]).sum() + math.log(h[-1])
        else:
            ll = np.log1p(-h).sum()
        total += g["weight"] * ll
    return total


def nelder_mead(f, x0: np.ndarray, iters: int = 1500, step: float = 0.3) -> tuple[np.ndarray, float]:
    """Minimise f. Plain Nelder–Mead, so no extra package is needed."""
    n = len(x0)
    pts = [x0] + [x0 + step * np.eye(n)[i] for i in range(n)]
    vals = [f(p) for p in pts]
    for _ in range(iters):
        order = np.argsort(vals)
        pts = [pts[i] for i in order]
        vals = [vals[i] for i in order]
        if abs(vals[-1] - vals[0]) < 1e-7 * (1 + abs(vals[0])):
            break
        c = np.mean(pts[:-1], axis=0)
        xr = c + (c - pts[-1])
        fr = f(xr)
        if fr < vals[0]:
            xe = c + 2 * (c - pts[-1])
            fe = f(xe)
            pts[-1], vals[-1] = (xe, fe) if fe < fr else (xr, fr)
        elif fr < vals[-2]:
            pts[-1], vals[-1] = xr, fr
        else:
            xc = c + 0.5 * (pts[-1] - c)
            fc = f(xc)
            if fc < vals[-1]:
                pts[-1], vals[-1] = xc, fc
            else:
                pts = [pts[0]] + [pts[0] + 0.5 * (p - pts[0]) for p in pts[1:]]
                vals = [vals[0]] + [f(p) for p in pts[1:]]
    i = int(np.argmin(vals))
    return pts[i], vals[i]


def fit(store: Store, segs: list[dict] | None = None, iters: int = 1500) -> dict:
    st = store.state()
    segs = segs if segs is not None else segments(store)
    levels = sorted({lv for g in segs for lv in g["levels"]}) or [2]
    events = sum(1 for g in segs if g["event"])
    nights = sum((g["T"] + 1) * g["weight"] for g in segs)
    base_rate = max(events / max(nights, 1), 1e-6)
    s0 = {k: float(st.settings[k]) for k in PARAMS}
    x0 = _pack(s0, {lv: base_rate for lv in levels}, levels)
    # fit the baselines first with the settings held, so "before" is a fair comparison
    def f_base(xb):
        return -loglik(np.concatenate([x0[:8], xb]), segs, levels)

    xb, _ = nelder_mead(f_base, x0[8:], iters=400)
    before = -f_base(xb)
    xfit, fval = nelder_mead(lambda x: -loglik(x, segs, levels), np.concatenate([x0[:8], xb]), iters=iters)
    new, h0 = _unpack(xfit, levels)
    return {"before": before, "after": -fval, "settings": {k: round(v, 4) for k, v in new.items()},
            "baselines": {lv: v for lv, v in h0.items()}, "events": events, "gaps": len(segs)}


def fit_and_maybe_adopt(store: Store, force: bool = False) -> dict:
    st = store.state()
    n = recall_count(st)
    need = store.cfg["fit"]["min_recalls"]
    if n < need and not force:
        return {"status": "waiting", "recalls": n, "needed": need,
                "why": "settings stay fixed until the log holds enough recalls; a fit on too little follows noise"}
    res = fit(store)
    old_cmp = compare_rules(store, dict(st.settings))["need"]
    new_cmp = compare_rules(store, res["settings"])["need"]
    res["evaluation"] = {"old": old_cmp, "new": new_cmp}
    better_fit = res["after"] > res["before"]
    no_worse = new_cmp["found"] >= old_cmp["found"]
    if better_fit and no_worse and not force:
        store.commit([{"op": "setting", "key": k, "value": v, "actor": "program",
                       "reason": f"fit: log-likelihood {res['before']:.1f} to {res['after']:.1f}; "
                                 f"evaluation {old_cmp['found']} to {new_cmp['found']} found"}
                      for k, v in res["settings"].items() if abs(v - st.settings[k]) > 1e-9])
        res["status"] = "adopted"
    else:
        res["status"] = "kept the old settings" + (" (forced fit: report only)" if force else "")
    return res


def evaluate_now(store: Store, note: str = "") -> dict:
    """The evaluation, run when the user asks (nothing is scheduled): questions, the rule
    comparison, and the fit once there are enough recalls. Each run is added to eval/log.md,
    newest last, and noted in the log."""
    import datetime as dt

    from .evaluate import format_run, questions, run

    out = {"date": today()}
    if questions(store):
        out["evaluation"] = format_run(run(store, using=store.cfg["eval"].get("using", False)))
    else:
        out["evaluation"] = "no questions yet (mem eval draw)"
    out["fit"] = fit_and_maybe_adopt(store)
    if store.state().fading == "last_use" and questions(store):
        out["rules"] = format_compare(compare_rules(store))
    store.commit([{"op": "eval", "actor": "program", "date": out["date"], "note": note,
                   "summary": out["evaluation"][:500], "fit": out["fit"].get("status")}])
    fit = out["fit"]
    fit_line = (f"waiting: {fit['recalls']} of {fit['needed']} recalls" if fit.get("status") == "waiting"
                else str(fit.get("status")))
    section = [f"## {out['date']} {dt.datetime.now():%H:%M}" + (f" — {note}" if note else ""), "",
               out["evaluation"], "", f"Fit: {fit_line}."]
    if out.get("rules"):
        section += ["", out["rules"]]
    path = eval_log_path(store)
    head = "" if path.exists() else "# Evaluation log\n\nOne section per run, newest last.\n\n"
    with path.open("a", encoding="utf-8") as f:
        f.write(head + "\n".join(section) + "\n\n")
    out["log"] = str(path)
    return out


def eval_log_path(store: Store):
    p = store.p("eval", "log.md")
    p.parent.mkdir(parents=True, exist_ok=True)
    return p
