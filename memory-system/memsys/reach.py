"""Optional lexical recall. No embeddings, transcript reads, saved cues or index files."""

from __future__ import annotations

import math
from collections import Counter, defaultdict
from dataclasses import dataclass

from . import config, model
from .blocks import Block
from .store import Store
from .textutil import today
from .words import Segmenter


@dataclass
class Candidate:
    block: Block
    level: int
    matches: set[str]
    recency: float


def probabilities(candidates: list[Candidate], cue: set[str]):
    """One primary target, or none. Return (P(none), [(P(block), log Bayes factor)])."""
    if not candidates:
        return 1.0, []
    n = len(candidates)
    df = Counter(word for item in candidates for word in item.matches)
    # A miss contributes log(1/2). For a hit, replace it with log((1 + u)/(2u)).
    miss = -len(cue) * math.log(2)
    increment = {w: math.log1p((n + 1) / (count + 0.5)) for w, count in df.items()}
    weights = defaultdict(float)
    for item in candidates:
        weights[item.level] += 1 + item.recency
    evidence = [miss + math.fsum(increment[w] for w in item.matches) for item in candidates]
    # Log odds relative to H0; H0 and "some block" each start at 1/2.
    odds = [bf + math.log((1 + c.recency) / (len(weights) * weights[c.level]))
            for bf, c in zip(evidence, candidates)]
    peak = max(0.0, max(odds))
    null = math.exp(-peak)
    masses = [math.exp(x - peak) for x in odds]
    total = null + math.fsum(masses)
    return null / total, [(mass / total, bf) for mass, bf in zip(masses, evidence)]


def gist(block: Block) -> str:
    fields = [block.card()]
    for key in ("Topics", "People"):
        if value := block.tag(key):
            fields.append(f"{key}: {value}")
    return "\n".join(fields)


def action(p, gist_tokens, full_tokens, budget):
    """Net benefit in token equivalents. Ties favour less disclosure."""
    best = (0.0, None)
    for mode, size, gain, loss in (("gist", gist_tokens, 160, 24), ("block", full_tokens, 384, 256)):
        value = p * gain - (1 - p) * loss - size
        if size <= budget and value > best[0]:
            best = (value, mode)
    return best


NO_LEAD = "No lead. Ordinary level-by-level search is still available."


def reach(store: Store, query: str, level: int | None = None, page: int = 1) -> str:
    if level is not None and level not in range(2, 7):
        raise ValueError("reach covers levels 2 to 6 only")
    if page < 1 or (page != 1 and level is None):
        raise ValueError("use a positive page number with --level")
    # Don't consult the global word log: even its protected terms can come from the archive.
    seg = Segmenter()
    cue = set(seg.words(query))
    if not cue:
        return NO_LEAD
    if len(cue) > 32:
        raise ValueError("use a short cue (at most 32 distinct words)")
    with store.lock():
        st = store.state()
        day = today()
        candidates = []
        for inst in st.live():
            if inst.level not in range(2, 7):
                continue
            block = store.block(inst.obj)
            fields = [block.title, block.tag("Topics") or "", block.tag("People") or "", block.text]
            matches = cue.intersection(seg.words("\n".join(fields)))
            uses = st.mems[inst.id].uses
            r = model.need(uses, day, st.settings)["R"] if uses else 0.0
            candidates.append(Candidate(block, inst.level, matches, r))

        _, scores = probabilities(candidates, cue)
        count = store.tokenizer().count
        leads = []
        for item, (p, evidence) in zip(candidates, scores):
            if evidence < math.log(2) or (level is not None and item.level != level):
                continue
            block = item.block
            card, full = "Gist (lead only):\n" + gist(block), block.render()
            value, mode = action(p, count(card), count(full), config.SEARCH_BUDGET[item.level])
            if mode:
                leads.append((-value, item.level, block.id, card if mode == "gist" else full))
        leads.sort()
        if not leads or page > len(leads):
            return NO_LEAD if page == 1 else "No more leads."
        neg_value, best_level, _, content = leads[page - 1]
        if level is None:
            return f"Level {best_level} · search score {-neg_value:.1f} (net token equivalents)."
        if page < len(leads):
            content += f"\nMore leads: --page {page + 1}"
        return content
