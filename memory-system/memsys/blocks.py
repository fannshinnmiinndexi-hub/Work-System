"""Blocks: one dated piece of memory, read and written so the text round-trips exactly.

    ### 2026-11-17 — Learning the guzheng
    ID: 20261117-3f2a.1
    Kind: plan · Status: open
    Topics: guzheng, music · Area: hobbies
    She said 「我想学习古筝，周末练习」.
    Source: 20261117-3f2a [e003]
"""

from __future__ import annotations

import re
from dataclasses import dataclass, field, replace

from .textutil import QuoteError, extract_quotes, normalize_newlines

TAG_KEYS = (
    "Kind",
    "Status",
    "Due",
    "Topics",
    "Area",
    "People",
    "Public",
    "Replaces",
    "Replaced by",
    "Settles",
    "Settled by",
    "Links",
    "Recalled",
    "Terms",
)
LIST_KEYS = {"Topics", "People", "Replaces", "Replaced by", "Settles", "Settled by", "Links", "Terms"}
LINK_KEYS = ("Replaces", "Replaced by", "Settles", "Settled by", "Links")
SEP = " · "

HEADING_RE = re.compile(r"^### (\S+) — (.+?)\s*$")
ID_LINE_RE = re.compile(r"^ID: (\S+)\s*$")
SID_RE = r"\d{8}-[0-9a-z]{2,32}"
BLOCK_ID_RE = re.compile(rf"^({SID_RE})\.(\d+)$")
SOURCE_GROUP_RE = re.compile(rf"^\s*({SID_RE})\s+((?:\[[^\]]*\]\s*)+)$")
RANGE_RE = re.compile(r"^e(\d+)\s*(?:[-–]\s*e(\d+))?$")


class BlockError(ValueError):
    pass


def split_list(value: str) -> list[str]:
    return [v.strip() for v in value.split(",") if v.strip()]


def parse_tag_line(line: str) -> list[tuple[str, str]] | None:
    out = []
    for part in line.split(SEP):
        k, sep, v = part.partition(": ")
        if not sep:
            if part.rstrip().endswith(":") and part.rstrip()[:-1] in TAG_KEYS:
                k, v = part.rstrip()[:-1], ""
            else:
                return None
        if k not in TAG_KEYS:
            return None
        out.append((k, v.strip()))
    return out


def parse_source(source: str) -> list[tuple[str, str]]:
    """'20261117-3f2a [e003, e005-e007]; 20261102-aa11 [e010]' -> [(sid, eid), ...]."""
    cites: list[tuple[str, str]] = []
    for group in source.split(";"):
        group = group.strip()
        if not group:
            continue
        m = SOURCE_GROUP_RE.match(group)
        if not m:
            raise BlockError(f"source group not understood: {group!r} (write: <session> [e003, e005-e007])")
        sid = m.group(1)
        for bracket in re.findall(r"\[([^\]]*)\]", m.group(2)):
            for item in bracket.split(","):
                item = item.strip()
                if not item:
                    continue
                r = RANGE_RE.match(item)
                if not r:
                    raise BlockError(f"entry not understood in source: {item!r}")
                a = int(r.group(1))
                b = int(r.group(2) or a)
                if b < a or b - a > 500:
                    raise BlockError(f"bad entry range in source: {item!r}")
                for n in range(a, b + 1):
                    cites.append((sid, f"e{n:03d}"))
    if not cites:
        raise BlockError("the source line cites no entries")
    return cites


@dataclass(frozen=True)
class Block:
    date: str
    title: str
    id: str
    tag_lines: tuple[tuple[tuple[str, str], ...], ...]
    text: str
    source: str

    # tags -------------------------------------------------------------------
    def tags(self) -> list[tuple[str, str]]:
        return [kv for line in self.tag_lines for kv in line]

    def tag(self, key: str) -> str | None:
        for k, v in self.tags():
            if k == key:
                return v
        return None

    def tag_count(self, key: str) -> int:
        return sum(1 for k, _ in self.tags() if k == key)

    def list_tag(self, key: str) -> list[str]:
        v = self.tag(key)
        return split_list(v) if v else []

    @property
    def kind(self) -> str | None:
        k = self.tag("Kind")
        return k.lower() if k else None

    @property
    def status(self) -> str | None:
        s = self.tag("Status")
        return s.lower() if s else None

    @property
    def area(self) -> str | None:
        a = self.tag("Area")
        return a.lower() if a else None

    @property
    def public(self) -> bool:
        return (self.tag("Public") or "").lower() == "yes"

    def links_out(self) -> dict[str, list[str]]:
        return {k: self.list_tag(k) for k in LINK_KEYS if self.tag(k)}

    def all_link_targets(self) -> list[str]:
        out = []
        for k in ("Replaces", "Settles", "Links"):
            out += self.list_tag(k)
        return out

    def with_tag(self, key: str, value: str | None) -> "Block":
        """Set (or with None, remove) a tag, keeping the layout of the other tags."""
        lines = [list(line) for line in self.tag_lines]
        done = False
        for line in lines:
            for i, (k, _) in enumerate(line):
                if k == key:
                    if value is None:
                        line.pop(i)
                    else:
                        line[i] = (k, value)
                    done = True
                    break
            if done:
                break
        if not done and value is not None:
            lines.append([(key, value)])
        lines = [line for line in lines if line]
        return replace(self, tag_lines=tuple(tuple(line) for line in lines))

    def with_list_add(self, key: str, item: str) -> "Block":
        items = self.list_tag(key)
        if item not in items:
            items.append(item)
        return self.with_tag(key, ", ".join(items))

    # content ----------------------------------------------------------------
    def citations(self) -> list[tuple[str, str]]:
        return parse_source(self.source)

    def quotes(self) -> list[str]:
        return extract_quotes(self.text)

    def terms(self) -> list[str]:
        v = self.tag("Terms")
        return extract_quotes(v) if v else []

    @property
    def number(self) -> int | None:
        m = BLOCK_ID_RE.match(self.id)
        return int(m.group(2)) if m else None

    @property
    def session(self) -> str | None:
        m = BLOCK_ID_RE.match(self.id)
        return m.group(1) if m else None

    def render(self) -> str:
        out = [f"### {self.date} — {self.title}", f"ID: {self.id}"]
        for line in self.tag_lines:
            out.append(SEP.join(f"{k}: {v}" if v else f"{k}:" for k, v in line))
        out.append(self.text)
        out.append(f"Source: {self.source}")
        return "\n".join(out)

    def card(self) -> str:
        fields = [self.id, self.date, self.kind, self.status, self.title]
        return " | ".join(value for value in fields if value)

    def searchable(self) -> str:
        """Title, tags and text, for search."""
        tags = " ".join(v for k, v in self.tags() if k not in ("Replaces", "Replaced by", "Settles", "Settled by", "Links"))
        return f"{self.title}\n{tags}\n{self.text}"


def parse_block(text: str) -> Block:
    lines = normalize_newlines(text).strip("\n").split("\n")
    while lines and not lines[-1].strip():
        lines.pop()
    if len(lines) < 4:
        raise BlockError("a block needs a heading, an ID line, text and a source line")
    h = HEADING_RE.match(lines[0])
    if not h:
        raise BlockError(f"heading must be '### YYYY-MM-DD — Title', got {lines[0]!r}")
    m = ID_LINE_RE.match(lines[1])
    if not m:
        raise BlockError(f"second line must be 'ID: <id>', got {lines[1]!r}")
    i = 2
    tag_lines = []
    while i < len(lines) - 1:
        parsed = parse_tag_line(lines[i])
        if parsed is None:
            break
        tag_lines.append(tuple(parsed))
        i += 1
    if not lines[-1].startswith("Source: "):
        raise BlockError(f"block {m.group(1)}: the last line must be 'Source: <session> [e003]', not "
                         f"{lines[-1][:80]!r} (nothing goes between a block's Source line and the next block)")
    body = lines[i:-1]
    if not body or not "\n".join(body).strip():
        raise BlockError(f"block {m.group(1)} has no text")
    for ln in body:
        if ln.startswith("### ") or ln.startswith("## "):
            raise BlockError(f"block {m.group(1)}: a text line cannot start with '#'")
        if ln.startswith("Source: ") or ln.startswith("ID: "):
            raise BlockError(f"block {m.group(1)}: only the last line may be the source line")
    return Block(
        date=h.group(1),
        title=h.group(2),
        id=m.group(1),
        tag_lines=tuple(tag_lines),
        text="\n".join(body).strip("\n"),
        source=lines[-1][len("Source: "):].strip(),
    )


def split_blocks(text: str) -> list[str]:
    """Split markdown holding only blocks into block texts. Text before the first
    heading must be blank."""
    text = normalize_newlines(text)
    chunks: list[list[str]] = []
    for ln in text.split("\n"):
        if ln.startswith("### "):
            chunks.append([ln])
        elif chunks:
            chunks[-1].append(ln)
        elif ln.strip():
            raise BlockError(f"text outside any block: {ln!r}")
    return ["\n".join(c).strip("\n") for c in chunks]


def parse_blocks(text: str) -> list[Block]:
    return [parse_block(t) for t in split_blocks(text)]


def safe_quotes(b: Block) -> list[str]:
    try:
        return b.quotes() + b.terms()
    except QuoteError:
        return []
