"""The suggestions "wrap up" leaves for the user, waiting for a yes or a no: profile lines
(profile/suggestions/<date>.md) and milestones (milestones/suggestions/<date>.md). People's are in
people.py. The app shows each in a pop-up; adding or declining sets its Status, and it is no
longer shown. Only the user decides; nothing here touches the memory log.

A profile suggestion is a part of its file:

    ## personal.md, Work and attention        (or "## personal.md — …", or just "## personal.md")
    - 2026-11-25 — what she said or showed. Source: <block ID>
    Why: …
    Status: suggested | added | declined

A part is one suggestion, with one card and one Status. If it has several Status lines by mistake, the
first is the one read and the one marked, marking takes the others out, and `people check` names it.

It waits while its Status is suggested, or when it has none and the file has no Status line of its
own above the first part. Adding puts its "- " lines at the end of that section of that profile file
(a new section at the end if there is none), but for lines already there, and keeps the file's version
before in profile/.history/.
"""
from __future__ import annotations

import os
import re
import time
from dataclasses import dataclass, field
from pathlib import Path

from . import config
from . import fsutil

HEAD_RE = re.compile(r"^## +([^,—]+?\.md)\s*(?:(?:,|—|-{1,2})\s*(.+?))?\s*$")
STATUSES = ("suggested", "added", "declined")


class SuggestionError(ValueError):
    pass


def _profile(repo: Path | None = None) -> Path:
    return (repo or config.REPO) / "profile"


@dataclass
class ProfileSuggestion:
    file: Path          # the suggestions file
    line: int           # where its '## ' heading is, 0-based
    target: str         # the profile file it goes in, relative to profile/
    section: str        # the section in it ('' for the end of the file)
    lines: list[str]    # the '- ' lines to add
    why: str = ""
    status: str | None = None   # the first Status line's
    statuses: int = 0           # how many Status lines the part has; more than one is a mistake
    other: list[str] = field(default_factory=list)

    def as_json(self, repo: Path | None = None) -> dict:
        return {"kind": "profile", "file": self.file.name, "line": self.line, "target": self.target,
                "section": self.section, "lines": self.lines, "why": self.why, "note": "\n".join(self.other).strip(),
                "date": self.file.stem}


def _read(path: Path) -> list[str]:
    return path.read_text(encoding="utf-8").replace("\r\n", "\n").split("\n")


def _write(path: Path, lines: list[str]) -> None:
    tmp = path.with_suffix(path.suffix + ".tmp")
    tmp.write_text("\n".join(lines), encoding="utf-8")
    fsutil.replace(tmp, path)


def parse_profile(path: Path) -> list[ProfileSuggestion]:
    lines = _read(path)
    first = next((i for i, ln in enumerate(lines) if ln.startswith("## ")), len(lines))
    decided_file = any(ln.startswith("Status:") for ln in lines[:first])
    out: list[ProfileSuggestion] = []
    i = first
    while i < len(lines):
        ln = lines[i]
        if not ln.startswith("## "):
            i += 1
            continue
        end = next((j for j in range(i + 1, len(lines)) if lines[j].startswith("## ")), len(lines))
        m = HEAD_RE.match(ln)
        if m and ln.strip() != "## People":
            s = ProfileSuggestion(path, i, m.group(1).strip(), (m.group(2) or "").strip(), [])
            for body in lines[i + 1:end]:
                if body.startswith("- "):
                    s.lines.append(body)
                elif body.startswith("Why:"):
                    s.why = body[4:].strip()
                elif body.startswith("Status:"):
                    s.statuses += 1
                    if s.statuses == 1:
                        s.status = body[7:].strip().split()[0].lower() if body[7:].strip() else None
                elif body.strip():
                    s.other.append(body)
            if s.status is None and decided_file:
                s.status = "decided"
            out.append(s)
        i = end
    return out


def profile_pending(repo: Path | None = None) -> list[ProfileSuggestion]:
    d = _profile(repo) / "suggestions"
    if not d.is_dir():
        return []
    out = []
    for f in sorted(d.glob("*.md")):
        out += [s for s in parse_profile(f) if (s.status or "suggested") == "suggested" and s.lines]
    return out


def check_profile(repo: Path | None = None) -> list[str]:
    """Problems in the profile parts of the suggestions files, for `people check`."""
    d = _profile(repo) / "suggestions"
    errs = []
    for f in sorted(d.glob("*.md")) if d.is_dir() else []:
        for s in parse_profile(f):
            where = f"{f.name} line {s.line + 1} ({s.target}{', ' + s.section if s.section else ''})"
            if s.statuses > 1:
                errs.append(f"{where}: {s.statuses} Status: lines; a part is one suggestion, with one Status: line")
            if s.status not in (None, "decided", *STATUSES):
                errs.append(f"{where}: Status is suggested, added or declined, not {s.status!r}")
    return errs


def _get_profile(file: str, line: int, repo: Path | None = None) -> ProfileSuggestion:
    d = (_profile(repo) / "suggestions").resolve()
    path = (d / file).resolve()
    if path.parent != d or not path.is_file():
        raise SuggestionError(f"no suggestions file {file}")
    for s in parse_profile(path):
        if s.line == line:
            if (s.status or "suggested") != "suggested":
                raise SuggestionError(f"that suggestion is {s.status} already")
            return s
    raise SuggestionError("that suggestion is gone; open the view again")


def _mark_profile(s: ProfileSuggestion, status: str) -> None:
    lines = _read(s.file)
    m = HEAD_RE.match(lines[s.line]) if s.line < len(lines) else None
    if not m or m.group(1).strip() != s.target or (m.group(2) or "").strip() != s.section:
        raise SuggestionError("the suggestions file changed; open the view again")
    end = next((j for j in range(s.line + 1, len(lines)) if lines[j].startswith("## ")), len(lines))
    mark = f"Status: {status} ({time.strftime('%Y-%m-%d')})"
    at = [j for j in range(s.line + 1, end) if lines[j].startswith("Status:")]
    if at:
        lines[at[0]] = mark
        for j in reversed(at[1:]):
            del lines[j]
    else:
        last = max((j for j in range(s.line, end) if lines[j].strip()), default=s.line)
        lines.insert(last + 1, mark)
    _write(s.file, lines)


def _not_in(new: list[str], have: list[str]) -> list[str]:
    there = {ln.strip() for ln in have}
    return [ln for ln in new if ln.strip() not in there]


def add_profile(file: str, line: int, repo: Path | None = None) -> str:
    """Put the suggestion's lines in its profile file, but for those its section has already.
    Returns that file, relative to profile/."""
    s = _get_profile(file, line, repo)
    base = _profile(repo).resolve()
    target = (base / s.target).resolve()
    rel = target.relative_to(base) if target.is_relative_to(base) else None
    if rel is None or target.suffix != ".md" or rel.parts[0] in ("suggestions", "people", ".history"):
        raise SuggestionError(f"{s.target} is not a profile file")
    lines = _read(target) if target.exists() else [f"# {target.stem}", ""]
    while lines and not lines[-1].strip():
        lines.pop()
    new = list(dict.fromkeys(s.lines))
    if s.section:
        head = next((i for i, ln in enumerate(lines) if re.match(r"^#{2,3} ", ln)
                     and ln.lstrip("#").strip().lower() == s.section.lower()), None)
        if head is None:
            lines += ["", f"## {s.section}", *new]
        else:
            end = next((j for j in range(head + 1, len(lines)) if re.match(r"^#{1,3} ", lines[j])), len(lines))
            new = _not_in(new, lines[head:end])
            last = max((j for j in range(head, end) if lines[j].strip()), default=head)
            lines[last + 1:last + 1] = new
    else:
        new = _not_in(new, lines)
        lines += new
    if not new:  # all there already: only the mark was missing
        _mark_profile(s, "added")
        return rel.as_posix()
    if target.exists():
        hist = base / ".history"
        hist.mkdir(exist_ok=True)
        (hist / f"{'-'.join(rel.with_suffix('').parts)}-{time.strftime('%Y%m%d-%H%M%S')}.md").write_text(
            target.read_text(encoding="utf-8"), encoding="utf-8")
    target.parent.mkdir(parents=True, exist_ok=True)
    _write(target, lines + [""])
    _mark_profile(s, "added")
    return rel.as_posix()


def decline_profile(file: str, line: int, repo: Path | None = None) -> None:
    _mark_profile(_get_profile(file, line, repo), "declined")


# milestones ---------------------------------------------------------------------------------------

def milestone_pending(store) -> list[dict]:
    from . import milestones

    out = []
    for p in milestones.suggestion_files(store):
        try:
            th = milestones.parse(p.read_text(encoding="utf-8"), True)
        except milestones.MilestoneError:
            continue
        for m in th.milestones:
            if m.fields.get("Status", "suggested").split()[0].lower() == "suggested":
                out.append({"kind": "milestone", "file": p.name, "line": m.line, "date": m.date, "title": m.title,
                            "thread": m.fields.get("Thread", ""), "steps": m.steps, "why": m.fields.get("Why", ""),
                            "text": m.text})
    return out


def _get_milestone(store, file: str, line: int):
    from . import milestones

    d = (milestones.home(store) / "suggestions").resolve()
    path = (d / file).resolve()
    if path.parent != d or not path.is_file():
        raise SuggestionError(f"no suggestions file {file}")
    text = path.read_text(encoding="utf-8")
    for m in milestones.parse(text, True).milestones:
        if m.line == line:
            if m.fields.get("Status", "suggested").split()[0].lower() != "suggested":
                raise SuggestionError(f"that suggestion is {m.fields['Status']} already")
            return path, text, m
    raise SuggestionError("that suggestion is gone; open the view again")


def _mark_milestone(store, path: Path, text: str, m, status: str) -> None:
    from . import milestones

    lines = text.replace("\r\n", "\n").split("\n")
    head = m.line - 1
    end = next((j for j in range(head + 1, len(lines)) if lines[j].startswith("## ")), len(lines))
    for j in range(head + 1, end):
        if lines[j].startswith("Status:"):
            lines[j] = f"Status: {status}"
            break
    else:
        lines.insert(head + 1, f"Status: {status}")
    # One Status line for each suggestion, the first: the save refuses a file with more in any of them.
    out, seen = [], None
    for ln in lines:
        if ln.startswith("## "):
            seen = False
        elif ln.startswith("Status:") and seen is not None:
            if seen:
                continue
            seen = True
        out.append(ln)
    milestones.save(store, path, "\n".join(out), "user", f"suggestion {status}")


def add_milestone(store, file: str, line: int) -> str:
    """Put the suggested milestone in its thread (a new thread if there is none), unless the thread has
    one of that date and title already. Returns the thread file."""
    from . import milestones

    path, text, m = _get_milestone(store, file, line)
    name = m.fields.get("Thread", "").strip()
    if not name:
        raise SuggestionError("the suggestion names no thread")
    try:
        tpath = milestones.resolve(store, name)
        if tpath.parent.name == "suggestions":
            raise milestones.MilestoneError("not a thread")
    except milestones.MilestoneError:
        tpath = milestones.new_thread(store, name)
    ttext = tpath.read_text(encoding="utf-8")
    if any((x.date, x.title) == (m.date, m.title) for x in milestones.parse(ttext).milestones):
        _mark_milestone(store, path, text, m, "added")
        return tpath.name
    tlines = ttext.replace("\r\n", "\n").rstrip("\n").split("\n")
    block = [f"## {m.date} — {m.title}", *([f"Steps: {', '.join(m.steps)}"] if m.steps else []), *([m.text] if m.text else [])]
    at = next((i for i, ln in enumerate(tlines) if (h := milestones.HEAD_RE.match(ln)) and h.group(1) > m.date), None)
    if at is None:
        tlines += ["", *block]
    else:
        tlines[at:at] = [*block, ""]
    milestones.save(store, tpath, "\n".join(tlines), "user", f"suggestion from {path.name} added")
    _mark_milestone(store, path, text, m, "added")
    return tpath.name


def decline_milestone(store, file: str, line: int) -> None:
    path, text, m = _get_milestone(store, file, line)
    _mark_milestone(store, path, text, m, "declined")


def waiting_files(repo: Path | None = None, store=None) -> set[str]:
    """The suggestions files with something still waiting: 'profile/<name>' and 'milestones/<name>'.
    The lists hide the others, so a suggestion is gone once it is decided."""
    out = {f"profile/{s.file.name}" for s in profile_pending(repo)}
    from . import people

    ss, _ = people.all_suggestions(repo)
    out |= {f"profile/{s.file.name}" for s in ss}
    if store is not None:
        out |= {f"milestones/{x['file']}" for x in milestone_pending(store)}
    return out
