"""Words: segmentation, the word log, word weights (formula 5) and C (formula 6).

Chinese is split by jieba and Japanese by janome. Words in the word log (names and
coined terms) are matched first, so they stay whole whatever the segmenter does.
"""

from __future__ import annotations

import functools
import json
import logging
import math
import re
from collections import defaultdict
from pathlib import Path

from . import config
from .blocks import Block
from .checks import quote_owner
from .records import typed_text
from .store import SealedError, State, Store, StoreError
from .textutil import QuoteError, sha256

KANA = re.compile(r"[぀-ヿㇰ-ㇿ]")
HAN = re.compile(r"[㐀-䶿一-鿿豈-﫿]")
HANGUL = re.compile(r"[가-힯]")
CJK_RUN = re.compile(r"[぀-ヿㇰ-ㇿ㐀-䶿一-鿿豈-﫿ー]+")
WORD = re.compile(r"[\w'’\-]+", re.U)


def detect(text: str) -> str:
    if KANA.search(text):
        return "ja"
    if HAN.search(text):
        return "zh"
    if HANGUL.search(text):
        return "ko"
    return "en"


@functools.lru_cache(maxsize=1)
def _jieba():
    import jieba

    jieba.setLogLevel(logging.WARNING)
    tmp = config.VENDOR / "jieba"
    tmp.mkdir(parents=True, exist_ok=True)
    jieba.dt.tmp_dir = str(tmp)
    return jieba


@functools.lru_cache(maxsize=1)
def _janome():
    try:
        from janome.tokenizer import Tokenizer
    except ImportError:
        return None
    return Tokenizer(wakati=True)


def _cjk_words(run: str, lang: str) -> list[str]:
    if lang == "ja":
        tk = _janome()
        if tk is not None:
            return [w for w in tk.tokenize(run, wakati=True)]
    return _jieba().lcut(run)


class Segmenter:
    def __init__(self, protected: list[str] | tuple = ()):
        terms = sorted({t for t in protected if t and t.strip()}, key=len, reverse=True)
        self.protected = terms
        self._re = re.compile("|".join(re.escape(t) for t in terms), re.I) if terms else None
        self.signature = sha256("\n".join(terms))

    def words(self, text: str) -> list[str]:
        lang = detect(text)
        out: list[str] = []
        pos = 0
        spans = []
        if self._re:
            for m in self._re.finditer(text):
                spans.append((pos, m.start(), None))
                spans.append((m.start(), m.end(), m.group(0)))
                pos = m.end()
        spans.append((pos, len(text), None))
        for a, b, term in spans:
            if term is not None:
                out.append(term.lower())
                continue
            chunk = text[a:b]
            p = 0
            for m in CJK_RUN.finditer(chunk):
                out += [w.lower() for w in WORD.findall(chunk[p : m.start()])]
                out += [w for w in _cjk_words(m.group(0), lang) if WORD.fullmatch(w) or HAN.search(w) or KANA.search(w)]
                p = m.end()
            out += [w.lower() for w in WORD.findall(chunk[p:])]
        return [w for w in out if w.strip() and not re.fullmatch(r"[\W_]+", w)]


@functools.lru_cache(maxsize=8)
def _freq(lang: str) -> tuple[dict, float]:
    try:
        from wordfreq import get_frequency_dict

        d = get_frequency_dict(lang, wordlist="best")
    except Exception:
        d = {}
    floor = (min(d.values()) / 10.0) if d else 1e-9
    return d, floor


def ordinary_frequency(word: str, lang: str | None = None) -> tuple[float, bool]:
    """(frequency in ordinary language, whether the word is on the list). A word missing
    from its language's list counts as if it appeared once in the list's whole corpus;
    wordfreq gives no corpus size, so that is pinned at a tenth of the list's rarest word."""
    lang = lang or detect(word)
    d, floor = _freq(lang)
    f = d.get(word) or d.get(word.lower())
    return (f, True) if f else (floor, False)


def s_ordinary(word: str) -> float:
    f, _ = ordinary_frequency(word)
    return math.log2(1.0 / f)


# the word log -------------------------------------------------------------------------


def coined_terms(store: Store, st: State) -> list[dict]:
    out = []
    for w in st.wrapups:
        for b in w["blocks"]:
            m = st.mems.get(b["id"])
            if m and m.sealed:
                continue
            try:
                blk = store.block(b["obj"])
            except (SealedError, StoreError):
                continue
            if blk.kind != "idea":
                continue
            try:
                terms = blk.terms()
            except QuoteError:
                continue
            for t in terms:
                out.append({"word": t, "block": blk.id, "date": blk.date, "source": blk.source})
    return out


def build_wordlog(store: Store, st: State | None = None) -> list[dict]:
    """Names and coined terms, each with the date and line where it first appeared.
    Derived from the records and summaries; like the search index, not itself memory."""
    with store.lock():
        current = store.state()
        if st is not None and st.seq != current.seq:
            raise StoreError("word log input changed; rebuild from the current state")
        with store.lock(index=True):
            return _build_wordlog(store, st or current)


def _build_wordlog(store: Store, st: State) -> list[dict]:
    coined = coined_terms(store, st)
    seg = Segmenter([c["word"] for c in coined])
    first: dict[str, dict] = {}
    lines = []
    for sid in store.records.all_sids():
        for e in store.records.user_lines(sid):
            lines.append((e.date, e.ts, sid, e))
    lines.sort(key=lambda x: (x[0], x[1]))
    coined_set = {c["word"].lower() for c in coined}
    for date, _, sid, e in lines:
        for wd in seg.words(typed_text(e)):
            if wd in first:
                continue
            if wd in coined_set:
                first[wd] = {"word": wd, "why": "coined", "date": date, "line": f"{sid} [{e.eid}]"}
                continue
            if re.fullmatch(r"[\d\W_]+", wd):
                continue
            _, listed = ordinary_frequency(wd)
            if not listed:
                first[wd] = {"word": wd, "why": "missing", "date": date, "line": f"{sid} [{e.eid}]"}
    for c in coined:
        k = c["word"].lower()
        if k not in first:
            first[k] = {"word": k, "why": "coined", "date": c["date"], "line": c["source"]}
        else:
            first[k]["why"] = "coined"
    out = sorted(first.values(), key=lambda x: (x["date"], x["word"]))
    p = store.p("index", "wordlog.jsonl")
    p.parent.mkdir(parents=True, exist_ok=True)
    from .store import atomic_bytes
    atomic_bytes(p, "".join(json.dumps(x, ensure_ascii=False) + "\n" for x in out).encode())
    return out


def load_wordlog(store: Store) -> list[dict]:
    p = store.p("index", "wordlog.jsonl")
    if not p.exists():
        return []
    return [json.loads(ln) for ln in p.read_text(encoding="utf-8").splitlines() if ln.strip()]


def segmenter(store: Store) -> Segmenter:
    """Coined terms are protected; other word-log words are whole already, by the way
    they were found."""
    if not store.p("index", "wordlog.jsonl").exists() and store.p("index", "generation").exists():
        return Segmenter([w["word"] for w in coined_terms(store, store.state())])
    terms = [w["word"] for w in load_wordlog(store) if w["why"] == "coined"]
    return Segmenter(terms)


# weights and C ------------------------------------------------------------------------


class WordStats:
    """The user's words over their active days (days with at least one user line)."""

    def __init__(self, store: Store, night: str, recent_days: int | None = None, seg: Segmenter | None = None):
        self.store = store
        self.night = night
        self.recent_days = recent_days or store.cfg.get("recent_active_days", 30)
        self.seg = seg or segmenter(store)
        day_words: dict[str, set[str]] = defaultdict(set)
        for sid in store.records.all_sids():
            for e in store.records.user_lines(sid):
                if e.date <= night:
                    day_words[e.date].update(self._words(sid, e))
        self.days = sorted(day_words)
        self.D = len(self.days)
        self.n: dict[str, int] = defaultdict(int)
        for d in self.days:
            for wd in day_words[d]:
                self.n[wd] += 1
        self.recent: set[str] = set()
        for d in self.days[-self.recent_days :]:
            self.recent |= day_words[d]

    _cache: dict = {}

    def _words(self, sid, e) -> set[str]:
        key = (self.seg.signature, sid, e.n)
        w = WordStats._cache.get(key)
        if w is None:
            w = set(self.seg.words(typed_text(e)))
            WordStats._cache[key] = w
        return w

    def weight(self, word: str) -> float:
        """Formula 5: v = s_ordinary · s_user."""
        s_user = math.log2((self.D + 1) / (self.n.get(word, 0) + 0.5))
        return s_ordinary(word) * s_user

    def user_words(self, b: Block) -> set[str]:
        """A block's user words: its quotes of the user, or the user lines it cites."""
        try:
            cites = b.citations()
        except Exception:
            return set()
        entries = [e for sid, eid in cites if (e := self.store.records.entry(sid, eid))]
        words: set[str] = set()
        try:
            quotes = b.quotes()
        except QuoteError:
            quotes = []
        user_quotes = [q for q in quotes if quote_owner(q, entries) == "user"]
        if user_quotes:
            for q in user_quotes:
                words.update(self.seg.words(q))
        else:
            for e in entries:
                if e.kind == "user":
                    words.update(self.seg.words(typed_text(e)))
        return words

    def C(self, b: Block) -> float:
        """Formula 6: the share of the block's distinctive weight the user still uses."""
        words = self.user_words(b)
        total = sum(max(0.0, self.weight(w)) for w in words)
        if total <= 0:
            return 0.0
        seen = sum(max(0.0, self.weight(w)) for w in words if w in self.recent)
        return seen / total
