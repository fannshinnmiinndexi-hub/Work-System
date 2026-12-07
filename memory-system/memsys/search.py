"""Reaching memory: read levels 1 to 3, search them as text, and a hybrid search on 4 to 7.

Hybrid search is BM25 (formula 8) and a multilingual embedding search (formula 9),
merged by reciprocal rank fusion (formula 10). Each search covers one level and returns
the best-ranked blocks up to that level's budget; page 2 gives the next results.
The index is rebuilt from the blocks and is not itself memory. Sealed blocks are left out.
"""

from __future__ import annotations

import json
import math
from collections import Counter
from dataclasses import dataclass

from . import config
from .blocks import Block
from .embed import get_embedder
from .numeric import np
from .store import Inst, SealedError, State, Store, StoreError, atomic_bytes
from .words import Segmenter, segmenter
from . import fsutil


@dataclass
class Doc:
    inst: Inst
    block: Block
    text: str
    tokens: int


@dataclass
class Hit:
    doc: Doc
    score: float


def level_docs(store: Store, st: State, level: int, filters: dict | None = None, *,
               archive_index: Index | None = None) -> list[Doc]:
    out = []
    matches = _filter_predicate(filters) if filters else None
    for i in st.level_insts(level):
        metadata = archive_index.archive_metadata.get(i.obj) if archive_index is not None else None
        if matches and metadata is not None and not matches(metadata):
            continue
        try:
            text = store.text(i.obj)
            block = store.block(i.obj, text=text)
            if metadata is None and (matches or archive_index is not None):
                metadata = _filter_metadata(block)
                if archive_index is not None:
                    archive_index.archive_metadata[i.obj] = metadata
                    archive_index._dirty = True
                if matches and not matches(metadata):
                    continue
            out.append(Doc(i, block, text, store.tokens(i.obj, text=text)))
        except (SealedError, StoreError):
            continue
    return out


def _filter_metadata(block: Block) -> dict:
    return {"kind": block.kind, "area": block.area, "date": block.date,
            "people": [p.lower() for p in block.list_tag("People")],
            "topics": [t.lower() for t in block.list_tag("Topics")]}


def _filter_predicate(filters: dict):
    kind = (filters.get("kind") or "").lower()
    area = (filters.get("area") or "").lower()
    people = {p.lower() for p in (filters.get("people") or [])}
    topics = {t.lower() for t in (filters.get("topics") or [])}
    since, until = filters.get("since"), filters.get("until")

    def matches(metadata: dict) -> bool:
        return ((not kind or metadata["kind"] == kind)
                and (not area or metadata["area"] == area)
                and (not people or not people.isdisjoint(metadata["people"]))
                and (not topics or not topics.isdisjoint(metadata["topics"]))
                and (not since or metadata["date"] >= since)
                and (not until or metadata["date"] <= until))

    return matches


def apply_filters(docs: list[Doc], filters: dict) -> list[Doc]:
    if not filters:
        return docs
    matches = _filter_predicate(filters)
    return [d for d in docs if matches(_filter_metadata(d.block))]


def token_pages(hits: list[Hit], budget: int) -> list[list[Hit]]:
    """Group ranked hits by token budget, keeping oversized hits on their own page."""
    pages: list[list[Hit]] = [[]]
    used = 0
    for h in hits:
        if pages[-1] and used + h.doc.tokens > budget:
            pages.append([])
            used = 0
        pages[-1].append(h)
        used += h.doc.tokens
    return pages


def paginate(hits: list[Hit], budget: int, page: int = 1) -> tuple[list[Hit], bool]:
    """The best-ranked blocks up to `budget` tokens; page 2 starts where page 1 stopped."""
    pages = token_pages(hits, budget)
    if page < 1 or page > len(pages):
        return [], False
    return pages[page - 1], page < len(pages)


# text search on levels 1 to 3 ---------------------------------------------------------


def text_search(store: Store, level: int, query: str, page: int = 1) -> tuple[list[Hit], bool]:
    st = store.state()
    q = query.lower()
    hits = []
    for d in level_docs(store, st, level):
        n = d.text.lower().count(q)
        if n:
            hits.append(Hit(d, float(n)))
    hits.sort(key=lambda h: (-h.score, -h.doc.inst.arrived))
    return paginate(hits, config.SEARCH_BUDGET[level], page)


# hybrid search on levels 4 to 7 --------------------------------------------------------


class Index:
    """Cached words, vectors, and archive filter fields by block text hash."""

    def __init__(self, store: Store, *, meaning: bool = True):
        self.store = store
        self.dir = store.p("index")
        self.dir.mkdir(exist_ok=True)
        with store.lock(index=True):
            self.generation = self._generation()
            self.seg: Segmenter = segmenter(store)
            self._words_path = self.dir / "words.json"
            self.words: dict[str, list[str]] = {}
            self.archive_metadata: dict[str, dict] = {}
            if self._words_path.exists():
                data = json.loads(self._words_path.read_text(encoding="utf-8"))
                self.archive_metadata = data.get("archive_metadata", {})
                if data.get("signature") == self.seg.signature:
                    self.words = data["words"]
            try:
                self.embedder = get_embedder(store.cfg) if meaning and np is not None else None
            except ImportError:
                self.embedder = None
            self.vecs: dict[str, np.ndarray] = {}
            key = self.embedder.cache_key if self.embedder is not None else None
            self._vec_path = self.dir / f"vectors-{key}.npz" if key else None
            if self._vec_path is not None and self._vec_path.exists():
                with np.load(self._vec_path) as z:
                    self.vecs = {k: z[k] for k in z.files}
        self._dirty = False
        self._query = None

    def query_vec(self, query: str) -> np.ndarray:
        if self._query is None or self._query[0] != query:
            self._query = (query, self.embedder.embed([query], "query")[0])
        return self._query[1]

    def _generation(self) -> bytes:
        try:
            return (self.dir / "generation").read_bytes()
        except FileNotFoundError:
            return b""

    def doc_words(self, d: Doc) -> list[str]:
        w = self.words.get(d.inst.obj)
        if w is None:
            w = self.seg.words(d.block.searchable())
            self.words[d.inst.obj] = w
            self._dirty = True
        return w

    def doc_vecs(self, docs: list[Doc]) -> np.ndarray | None:
        if self.embedder is None:
            return None
        missing = [d for d in docs if d.inst.obj not in self.vecs]
        if missing:
            v = self.embedder.embed([d.block.searchable() for d in missing], "passage")
            for d, row in zip(missing, v):
                self.vecs[d.inst.obj] = row
            if self._vec_path is not None:
                self._dirty = True
        if not docs:
            return np.zeros((0, 1), dtype=np.float32)
        return np.vstack([self.vecs[d.inst.obj] for d in docs])

    def validate(self) -> None:
        with self.store.lock(index=True):
            self._check_generation()

    def _check_generation(self) -> None:
        if self.generation != self._generation():
            raise StoreError("sealing changed during search; retry with a fresh index")

    def save(self, keep: set[str] | None = None) -> None:
        with self.store.lock(index=True):
            self._check_generation()
            if keep is not None:
                self.words = {k: v for k, v in self.words.items() if k in keep}
                self.vecs = {k: v for k, v in self.vecs.items() if k in keep}
                self.archive_metadata = {k: v for k, v in self.archive_metadata.items() if k in keep}
                self._dirty = True
            if not self._dirty:
                return
            data = {"signature": self.seg.signature, "words": self.words, "archive_metadata": self.archive_metadata}
            atomic_bytes(self._words_path, json.dumps(data, ensure_ascii=False).encode())
            if self._vec_path is not None:
                if self.vecs:
                    tmp = self._vec_path.with_suffix(".npz.tmp")
                    with tmp.open("wb") as f:
                        np.savez(f, **self.vecs)
                    fsutil.replace(tmp, self._vec_path)
                else:
                    self._vec_path.unlink(missing_ok=True)
            self._dirty = False


def bm25(query: list[str], docs: list[list[str]], k1: float = 1.2, b: float = 0.75) -> list[float]:
    """Formula 8: Σ IDF · f · (k1 + 1) / (f + k1 · (1 − b + b · L / L_avg))."""
    N = len(docs)
    if N == 0:
        return []
    lens = [len(d) for d in docs]
    avg = (sum(lens) / N) or 1.0
    df = Counter()
    for d in docs:
        df.update(set(d))
    counts = [Counter(d) for d in docs]
    scores = []
    for c, L in zip(counts, lens):
        s = 0.0
        for q in set(query):
            f = c.get(q, 0)
            if not f:
                continue
            idf = math.log((N - df[q] + 0.5) / (df[q] + 0.5) + 1.0)
            s += idf * f * (k1 + 1) / (f + k1 * (1 - b + b * L / avg))
        scores.append(s)
    return scores


def rrf(rankings: list[list[int]], k: int = 60) -> dict[int, float]:
    """Formula 10: score = Σ over the searches of 1 / (k + rank)."""
    out: dict[int, float] = {}
    for ranking in rankings:
        for r, idx in enumerate(ranking, start=1):
            out[idx] = out.get(idx, 0.0) + 1.0 / (k + r)
    return out


def rank_hybrid(store: Store, level: int, query: str, filters: dict | None = None,
                index: Index | None = None, st: State | None = None, *, save: bool = True) -> tuple[list[Hit], dict]:
    """Rank a level's matching memories once, with at most one hit per memory."""
    st = st or store.state()
    idx = index or Index(store)
    if level == config.ARCHIVE and filters:
        docs = level_docs(store, st, level, filters, archive_index=idx)
    else:
        docs = apply_filters(level_docs(store, st, level), filters or {})
    scfg = store.cfg.get("search", {})
    info = {"meaning": idx.embedder is not None, "candidates": len(docs)}
    if not docs:
        if save and level == config.ARCHIVE and idx._dirty:
            idx.save()
        return [], info
    qwords = idx.seg.words(query)
    kw = bm25(qwords, [idx.doc_words(d) for d in docs], scfg.get("bm25_k1", 1.2), scfg.get("bm25_b", 0.75))
    rankings = [[i for i in sorted(range(len(docs)), key=lambda i: -kw[i]) if kw[i] > 0]]
    if idx.embedder is not None:
        dv = idx.doc_vecs(docs)
        qv = idx.query_vec(query)
        sims = dv @ qv
        rankings.append(list(np.argsort(-sims, kind="stable")))
    fused = rrf(rankings, scfg.get("rrf_k", 60))
    order = sorted(fused, key=lambda i: (-fused[i], -docs[i].inst.arrived))
    if save:
        idx.save()
    hits = [Hit(docs[i], fused[i]) for i in order]
    # one memory, one entry: the live copy first, older copies named
    seen = set()
    grouped = []
    for h in hits:
        if h.doc.inst.id in seen:
            continue
        seen.add(h.doc.inst.id)
        grouped.append(h)
    return grouped, info


def hybrid_search(store: Store, level: int, query: str, filters: dict | None = None, page: int = 1,
                  index: Index | None = None, st: State | None = None, *, cards: bool = False,
                  save: bool = True) -> tuple[list[Hit], bool, dict]:
    grouped, info = rank_hybrid(store, level, query, filters, index, st, save=save)
    if not info["candidates"]:
        return [], False, info
    if cards:
        if page < 1:
            return [], False, info
        start = (page - 1) * 12
        return grouped[start:start + 12], len(grouped) > start + 12, info
    page_hits, more = paginate(grouped, config.SEARCH_BUDGET[level], page)
    return page_hits, more, info


def describe(store: Store, st: State, h: Hit, level: int) -> str:
    m = st.mems[h.doc.inst.id]
    notes = []
    live = m.latest
    older = [i for i in m.insts if i is not live and i.level == config.ARCHIVE]
    text = h.doc.text
    if h.doc.inst is not live:
        notes.append(f"older copy; the live copy is on level {live.level}, shown here")
        try:
            text = store.text(live.obj)
        except SealedError:
            pass
    if older:
        notes.append(f"older copies on level 7: {len(older)}")
    head = f"[level {level}" + (" · " + " · ".join(notes) if notes else "") + "]"
    return f"{head}\n{text}"


def refresh_index(store: Store) -> dict:
    """Bring the index up to date with levels 4 to 7, dropping sealed and gone texts."""
    st = store.state()
    idx = Index(store)
    keep = set()
    n = 0
    for level in (4, 5, 6, 7):
        docs = level_docs(store, st, level, archive_index=idx if level == config.ARCHIVE else None)
        for d in docs:
            idx.doc_words(d)
            keep.add(d.inst.obj)
        if idx.embedder is not None:
            idx.doc_vecs(docs)
        n += len(docs)
    idx.save(keep=keep)
    return {"indexed": n, "meaning": idx.embedder is not None}
