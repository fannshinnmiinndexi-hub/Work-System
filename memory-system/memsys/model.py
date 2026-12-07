"""Fading and learning: formulas 1 to 4 and 7 of the design.

S and t are derived from the use log, never stored, so a change of settings simply
recomputes them.
"""

from __future__ import annotations

import math

from .textutil import days_between

KIND_ORDER = {"enter": 0, "recall": 1, "link": 2}


def worn(S: float, t: float, k: float, w: float) -> float:
    """Formula 4: stability holds for k times its length, then wears down slowly."""
    if t <= k * S:
        return S
    return S * (k * S / t) ** w


def chance(t: float, S_used: float) -> float:
    """Formula 1: R = (1 + t / (9·S_used))^-1."""
    return 1.0 / (1.0 + t / (9.0 * S_used))


def learn(S_used: float, R: float, factor: float, S0: float, d: float) -> float:
    """Formulas 2 and 3: S <- S_used · (1 + factor · (S_used / S0)^(-d) · (1 - R))."""
    return S_used * (1.0 + factor * (S_used / S0) ** (-d) * (1.0 - R))


def sorted_uses(uses: list[dict]) -> list[dict]:
    return sorted(uses, key=lambda u: (u["date"], KIND_ORDER.get(u["kind"], 9)))


def stability(uses: list[dict], s: dict, until: str | None = None) -> tuple[float | None, str | None]:
    """(S, date of last use) after the uses up to `until`."""
    S = None
    last = None
    for u in sorted_uses(uses):
        if until and u["date"] > until:
            break
        if S is None:
            S, last = s["S0"], u["date"]
            continue
        t = max(0, days_between(last, u["date"]))
        Su = worn(S, t, s["k"], s["w"])
        R = chance(t, Su)
        factor = s["c"] if u["kind"] == "link" else s["a"]
        S = learn(Su, R, factor, s["S0"], s["d"])
        last = u["date"]
    return S, last


def need(uses: list[dict], night: str, s: dict, C: float = 0.0, closed: bool = False) -> dict:
    """Formula 7: Need = ln R + β·C − γ·closed, with R from the block's history."""
    S, last = stability(uses, s, until=night)
    if S is None:
        S, t = s["S0"], 0
    else:
        t = max(0, days_between(last, night))
    Su = worn(S, t, s["k"], s["w"])
    R = chance(t, Su)
    score = math.log(R) + s["beta"] * C - s["gamma"] * (1.0 if closed else 0.0)
    return {"need": score, "R": R, "S": S, "S_used": Su, "t": t, "C": C, "closed": bool(closed), "last": last}
