"""People: the user's own files about the people in her life, beside the store in profile/people/.

They are hers, like the profile: the memory never reads them and they never touch the memory log.
The app draws them as a net; each person's blocks come from the memory (People tags) and from the
file's Blocks list.

    # Mira
    Also: 米拉, from the book club
    Memory name: Mira
    Type: friend · Group: school
    Closeness: 1
    Gender: woman · Trans: yes · Orientation: bi
    Colour: #bcd3f5
    Archived: no
    Knows: Kai (roommates)
    Blocks: 20261121-1b9d.3

    ## Notes
    Anything, in her own words.

`me.md` is her own entry, the centre of the net. Every field but the heading is optional.
"""

from __future__ import annotations

import os
import re
import time
from dataclasses import dataclass, field
from pathlib import Path

from . import config
from .blocks import BLOCK_ID_RE, parse_block
from . import fsutil

TYPES = ("partner", "family", "friend", "classmate", "teacher", "colleague", "online", "other")
GENDERS = ("woman", "man", "nonbinary", "unknown")
TRANS = ("yes", "no", "unknown")
ORIENTATIONS = ("lesbian", "gay", "bi", "pan", "ace", "queer", "straight", "unknown")
FIELDS = ("Also", "Memory name", "Type", "Group", "Closeness", "Gender", "Trans", "Orientation", "Colour",
          "Archived", "Knows", "Blocks")
SEP = " · "
NOTES = "## Notes"
ME = "me"
COLOUR_RE = re.compile(r"^#[0-9a-fA-F]{6}$")
KNOWS_RE = re.compile(r"^(.+?)\s*(?:\((.*)\))?$")
# Soft colours for people who have none yet, picked by name so they stay the same.
PALETTE = ("#bcd3f5", "#c8e6d4", "#f3c6d6", "#e3d1f0", "#f0cfa8", "#bfe0e3", "#d8cdea", "#e8d9b5", "#c6e3c0",
           "#cfd8e8", "#f5d0c5", "#d5e3b5")


class PeopleError(ValueError):
    pass


def home(repo: Path | None = None) -> Path:
    return (repo or config.REPO) / "profile" / "people"


def suggestions_dir(repo: Path | None = None) -> Path:
    return (repo or config.REPO) / "profile" / "suggestions"


def slug(name: str) -> str:
    s = re.sub(r"[^\w\-]+", "-", name.strip().lower(), flags=re.UNICODE).strip("-")
    return s or "person"


@dataclass
class Person:
    slug: str
    name: str
    fields: dict[str, str] = field(default_factory=dict)
    notes: str = ""

    def get(self, key: str, default: str = "") -> str:
        return self.fields.get(key, default)

    def list(self, key: str) -> list[str]:
        return [x.strip() for x in self.get(key).split(",") if x.strip()]

    @property
    def memory_name(self) -> str:
        return self.get("Memory name") or self.name

    @property
    def closeness(self) -> int:
        try:
            return min(5, max(1, int(self.get("Closeness", "3"))))
        except ValueError:
            return 3

    @property
    def archived(self) -> bool:
        return self.get("Archived").lower() == "yes"

    def knows(self) -> list[tuple[str, str]]:
        out = []
        for part in _split_outside_parens(self.get("Knows")):
            m = KNOWS_RE.match(part.strip())
            if m and m.group(1).strip():
                out.append((m.group(1).strip(), (m.group(2) or "").strip()))
        return out

    def colour(self) -> str:
        c = self.get("Colour")
        if COLOUR_RE.match(c):
            return c
        return PALETTE[sum(map(ord, self.slug)) % len(PALETTE)]

    def as_json(self) -> dict:
        return {"slug": self.slug, "name": self.name, "also": self.list("Also"), "memory_name": self.memory_name,
                "type": self.get("Type", "other") if self.slug != ME else "me", "group": self.get("Group"),
                "closeness": self.closeness, "gender": self.get("Gender", "unknown"),
                "trans": self.get("Trans", "unknown"), "orientation": self.get("Orientation", "unknown"),
                "colour": self.colour(), "archived": self.archived,
                "knows": [{"name": n, "how": h} for n, h in self.knows()], "blocks": self.list("Blocks"),
                "notes": self.notes}


def _split_outside_parens(s: str) -> list[str]:
    out, depth, cur = [], 0, ""
    for ch in s:
        if ch == "(":
            depth += 1
        elif ch == ")":
            depth = max(0, depth - 1)
        if ch == "," and depth == 0:
            out.append(cur)
            cur = ""
        else:
            cur += ch
    if cur.strip():
        out.append(cur)
    return [x for x in (o.strip() for o in out) if x]


# reading and writing --------------------------------------------------------------------


def parse(text: str, slug_: str) -> Person:
    """A person file. Raises PeopleError naming the line that is wrong."""
    lines = text.replace("\r\n", "\n").split("\n")
    i = 0
    while i < len(lines) and not lines[i].strip():
        i += 1
    if i >= len(lines) or not lines[i].startswith("# "):
        raise PeopleError("line 1: a person file starts with '# <name>'")
    name = lines[i][2:].strip()
    if not name:
        raise PeopleError(f"line {i + 1}: the name after '# ' is empty")
    fields: dict[str, str] = {}
    i += 1
    while i < len(lines) and lines[i].strip() != NOTES:
        ln = lines[i]
        if ln.strip():
            for part in ln.split(SEP):
                k, sep, v = part.partition(":")
                k = k.strip()
                if not sep or k not in FIELDS:
                    raise PeopleError(f"line {i + 1}: {part.strip()!r} is not a field; the fields are "
                                      + ", ".join(FIELDS) + f" (then '{NOTES}')")
                if k in fields:
                    raise PeopleError(f"line {i + 1}: {k} is given twice")
                fields[k] = v.strip()
        i += 1
    notes = "\n".join(lines[i + 1:]).strip("\n") if i < len(lines) else ""
    p = Person(slug_, name, fields, notes)
    errs = problems(p)
    if errs:
        raise PeopleError("; ".join(errs))
    return p


def problems(p: Person) -> list[str]:
    errs = []
    f = p.fields
    if p.slug != ME and f.get("Type") and f["Type"] not in TYPES:
        errs.append(f"Type is one of {', '.join(TYPES)}, not {f['Type']!r}")
    if f.get("Closeness") and f["Closeness"] not in ("1", "2", "3", "4", "5"):
        errs.append(f"Closeness is 1 (closest) to 5 (far), not {f['Closeness']!r}")
    for key, allowed in (("Gender", GENDERS), ("Trans", TRANS), ("Orientation", ORIENTATIONS)):
        if f.get(key) and f[key] not in allowed:
            errs.append(f"{key} is one of {', '.join(allowed)}, not {f[key]!r}")
    if f.get("Colour") and not COLOUR_RE.match(f["Colour"]):
        errs.append(f"Colour is written like #bcd3f5, not {f['Colour']!r}")
    if f.get("Archived") and f["Archived"] not in ("yes", "no"):
        errs.append(f"Archived is yes or no, not {f['Archived']!r}")
    if f.get("Memory name") and not re.fullmatch(r"[A-Za-z][A-Za-z .'\-]*", f["Memory name"]):
        errs.append("Memory name is the name the memory uses under People, in English letters")
    for b in p.list("Blocks"):
        if not BLOCK_ID_RE.match(b):
            errs.append(f"{b!r} under Blocks is not a block ID")
    return errs


def render(p: Person) -> str:
    out = [f"# {p.name}"]
    f = p.fields
    groups = [("Also",), ("Memory name",), ("Type", "Group"), ("Closeness",), ("Gender", "Trans", "Orientation"),
              ("Colour",), ("Archived",), ("Knows",), ("Blocks",)]
    for g in groups:
        parts = [f"{k}: {f[k]}" for k in g if f.get(k)]
        if parts:
            out.append(SEP.join(parts))
    out += ["", NOTES, ""]
    if p.notes.strip():
        out.append(p.notes.strip())
    return "\n".join(out).rstrip("\n") + "\n"


def path_of(slug_: str, repo: Path | None = None) -> Path:
    if not re.fullmatch(r"[\w\-]+", slug_, flags=re.UNICODE):
        raise PeopleError(f"no person {slug_!r}")
    return home(repo) / f"{slug_}.md"


def load_all(repo: Path | None = None) -> tuple[dict[str, Person], list[str]]:
    """Every person file, and the problems of those that can't be read (they are left out)."""
    d = home(repo)
    people, errs = {}, []
    if not d.is_dir():
        return people, errs
    for f in sorted(d.glob("*.md")):
        try:
            people[f.stem] = parse(f.read_text(encoding="utf-8"), f.stem)
        except (PeopleError, OSError, UnicodeDecodeError) as e:
            errs.append(f"{f.name}: {e}")
    return people, errs


def _write(path: Path, text: str) -> None:
    """Keep the version before in .history/, then write the new one in one step."""
    path.parent.mkdir(parents=True, exist_ok=True)
    if path.exists():
        hist = path.parent / ".history"
        hist.mkdir(exist_ok=True)
        (hist / f"{path.stem}-{time.strftime('%Y%m%d-%H%M%S')}.md").write_text(path.read_text(encoding="utf-8"),
                                                                                encoding="utf-8")
    tmp = path.with_suffix(".tmp")
    tmp.write_text(text, encoding="utf-8")
    fsutil.replace(tmp, path)


def save_text(slug_: str, text: str, repo: Path | None = None) -> Person:
    """Save a person file as typed, after checking it."""
    p = parse(text, slug_)
    _write(path_of(slug_, repo), text if text.endswith("\n") else text + "\n")
    return p


def save_fields(slug_: str, name: str, fields: dict[str, str], notes: str, repo: Path | None = None) -> Person:
    clean = {k: str(v).strip() for k, v in fields.items() if k in FIELDS and str(v).strip()}
    p = Person(slug_, name.strip(), clean, notes)
    if not p.name:
        raise PeopleError("the name can't be empty")
    errs = problems(p)
    if errs:
        raise PeopleError("; ".join(errs))
    _write(path_of(slug_, repo), render(p))
    return p


def new(name: str, fields: dict[str, str] | None = None, repo: Path | None = None) -> Person:
    name = name.strip()
    if not name:
        raise PeopleError("type the person's name")
    s = slug(name)
    if s == ME:
        s = "me-2"
    base, k = s, 2
    while path_of(s, repo).exists():
        s, k = f"{base}-{k}", k + 1
    f = {"Type": "friend", "Closeness": "3", "Gender": "unknown", "Trans": "unknown", "Orientation": "unknown"}
    f.update(fields or {})
    return save_fields(s, name, f, "", repo)


def set_archived(slug_: str, archived: bool, repo: Path | None = None) -> Person:
    p = parse(path_of(slug_, repo).read_text(encoding="utf-8"), slug_)
    f = dict(p.fields)
    f["Archived"] = "yes" if archived else "no"
    return save_fields(slug_, p.name, f, p.notes, repo)


def ensure_me(repo: Path | None = None) -> None:
    p = path_of(ME, repo)
    if not p.exists():
        save_fields(ME, "Me", {}, "Your own entry: set your gender and orientation for your head image.", repo)


# the net ---------------------------------------------------------------------------------


def _level_band(level: int | None) -> int:
    """1: in mind now (levels 1-3), 2: fading (4), 3: faint (5-6), 4: archive (7) or no blocks."""
    if level is None:
        return 4
    return 1 if level <= 3 else 2 if level == 4 else 3 if level <= 6 else 4


def block_index(store) -> list[dict]:
    """Every live block that isn't sealed, with the people it names: id, date, title, kind, level, people."""
    st = store.state()
    out = []
    for m in st.mems.values():
        inst = m.latest
        if not inst:
            continue
        if m.sealed:
            out.append({"id": m.id, "sealed": True, "level": inst.level, "people": []})
            continue
        try:
            b = parse_block(store.text(inst.obj))
        except Exception:  # noqa: BLE001 - an unreadable block is left out of the net
            continue
        out.append({"id": b.id, "date": b.date, "title": b.title, "kind": b.kind, "level": inst.level,
                    "people": [x.lower() for x in b.list_tag("People")], "sealed": False})
    return out


def net(store, repo: Path | None = None) -> dict:
    """Everything the People view draws."""
    people, errs = load_all(repo)
    index = block_index(store)
    by_id = {b["id"]: b for b in index}
    me = people.pop(ME, None)
    out, blocks_of = [], {}
    for s, p in people.items():
        mine = {b["id"] for b in index if p.memory_name.lower() in b["people"]}
        mine |= {x for x in p.list("Blocks") if x in by_id}
        blocks_of[s] = mine
        levels = [by_id[x]["level"] for x in mine]
        j = p.as_json()
        j["near"] = _level_band(min(levels) if levels else None)
        j["block_count"] = len(mine)
        j["missing_blocks"] = [x for x in p.list("Blocks") if x not in by_id]
        out.append(j)
    # who is who: a Knows line may use the name, another name or the file's name
    names = {}
    for s, p in people.items():
        for n in [p.name, p.memory_name, s] + p.list("Also"):
            names.setdefault(n.lower(), s)
    links, unknown = [], []
    for s, p in people.items():
        for n, how in p.knows():
            t = names.get(n.lower())
            if t and t != s:
                key = tuple(sorted((s, t)))
                if not any(tuple(sorted((l["a"], l["b"]))) == key for l in links):
                    links.append({"a": s, "b": t, "how": how})
            elif not t:
                unknown.append(f"{s}.md: Knows names {n!r}, who has no file")
    together = []
    ss = list(people)
    for i, a in enumerate(ss):
        for b in ss[i + 1:]:
            n = len(blocks_of[a] & blocks_of[b])
            if n:
                together.append({"a": a, "b": b, "blocks": n})
    return {"me": me.as_json() if me else None, "people": out, "links": links, "together": together,
            "problems": errs + unknown, "types": TYPES, "genders": GENDERS, "trans": TRANS,
            "orientations": ORIENTATIONS}


def person_detail(store, slug_: str, repo: Path | None = None) -> dict:
    p = parse(path_of(slug_, repo).read_text(encoding="utf-8"), slug_)
    index = block_index(store)
    listed = set(p.list("Blocks"))
    mine = [b for b in index if b["id"] in listed or (not b["sealed"] and p.memory_name.lower() in b["people"])]
    mine.sort(key=lambda b: (b.get("date") or "", b["id"]), reverse=True)
    j = p.as_json()
    j["blocks_found"] = mine
    j["near"] = _level_band(min((b["level"] for b in mine), default=None))
    return j


def raw(slug_: str, repo: Path | None = None) -> str:
    return path_of(slug_, repo).read_text(encoding="utf-8")


# suggestions -------------------------------------------------------------------------------
#
# Wrap-up and the backfill write suggestions under '## People' in profile/suggestions/<file>.md:
#
#   ## People
#
#   ### Xiaobai
#   Status: suggested
#   Action: new
#   Type: friend · Closeness: 3
#   Blocks: 20261126-ab12.2
#   Why: she met him at the group on 11-26 and they talked twice.
#
# Action is new (a new person file with these fields), blocks (add the Blocks to an existing person,
# named in the heading) or change (set these fields on an existing person). Status becomes added or
# declined when she decides.

SUGG_FIELDS = set(FIELDS) | {"Status", "Action", "Why", "Name"}
ACTIONS = ("new", "blocks", "change")


@dataclass
class Suggestion:
    file: Path
    heading: str
    line: int  # where the '### ' heading is, 0-based
    fields: dict[str, str]
    statuses: int = 0  # how many Status fields it has: the first counts, and more than one is a mistake

    def as_json(self, repo: Path | None = None) -> dict:
        d = suggestions_dir(repo)
        return {"file": self.file.relative_to(d).as_posix(), "heading": self.heading, "line": self.line,
                "status": self.fields.get("Status", "suggested"), "action": self.fields.get("Action", "new"),
                "fields": {k: v for k, v in self.fields.items() if k not in ("Status", "Action", "Why")},
                "why": self.fields.get("Why", "")}


def _people_section(lines: list[str]) -> tuple[int, int] | None:
    start = next((i for i, ln in enumerate(lines) if ln.strip() == "## People"), None)
    if start is None:
        return None
    end = next((i for i in range(start + 1, len(lines)) if lines[i].startswith("## ")), len(lines))
    return start, end


def parse_suggestions(path: Path) -> tuple[list[Suggestion], list[str]]:
    lines = path.read_text(encoding="utf-8").replace("\r\n", "\n").split("\n")
    sec = _people_section(lines)
    if not sec:
        return [], []
    out, errs = [], []
    cur = None
    for i in range(sec[0] + 1, sec[1]):
        ln = lines[i]
        if ln.startswith("### "):
            cur = Suggestion(path, ln[4:].strip(), i, {})
            out.append(cur)
        elif ln.strip() and cur is not None:
            for part in ln.split(SEP):
                k, sep, v = part.partition(":")
                k = k.strip()
                if not sep or k not in SUGG_FIELDS:
                    errs.append(f"{path.name} line {i + 1}: {part.strip()!r} is not a field")
                    continue
                if k == "Status":
                    cur.statuses += 1
                    if cur.statuses > 1:
                        continue
                cur.fields[k] = v.strip()
        elif ln.strip():
            errs.append(f"{path.name} line {i + 1}: text before the first '### <name>'")
    for s in out:
        a = s.fields.get("Action", "new")
        if a not in ACTIONS:
            errs.append(f"{path.name}, {s.heading}: Action is new, blocks or change, not {a!r}")
        st = s.fields.get("Status", "suggested")
        if st not in ("suggested", "added", "declined"):
            errs.append(f"{path.name}, {s.heading}: Status is suggested, added or declined, not {st!r}")
        if s.statuses > 1:
            errs.append(f"{path.name}, {s.heading}: {s.statuses} Status: lines; a suggestion has one")
        probe = Person("x", s.heading, {k: v for k, v in s.fields.items() if k in FIELDS})
        errs += [f"{path.name}, {s.heading}: {e}" for e in problems(probe)]
    return out, errs


def all_suggestions(repo: Path | None = None, status: str | None = "suggested") -> tuple[list[Suggestion], list[str]]:
    d = suggestions_dir(repo)
    out, errs = [], []
    if not d.is_dir():
        return out, errs
    for f in sorted(d.glob("*.md")):
        ss, ee = parse_suggestions(f)
        out += [s for s in ss if status is None or s.fields.get("Status", "suggested") == status]
        errs += ee
    return out, errs


def _find_person(name: str, repo: Path | None = None) -> str | None:
    people, _ = load_all(repo)
    n = name.lower()
    for s, p in people.items():
        if n in [x.lower() for x in [p.name, p.memory_name, s] + p.list("Also")]:
            return s
    return None


def _mark(s: Suggestion, status: str) -> None:
    """Set the suggestion's Status where its first one is, and take out any others."""
    lines = s.file.read_text(encoding="utf-8").replace("\r\n", "\n").split("\n")
    if not lines[s.line].startswith("### ") or lines[s.line][4:].strip() != s.heading:
        raise PeopleError("the suggestions file changed; open People again")
    end = next((i for i in range(s.line + 1, len(lines)) if lines[i].startswith(("## ", "### "))), len(lines))
    body, marked = [], False
    for ln in lines[s.line + 1:end]:
        parts = ln.split(SEP)  # as parse_suggestions reads them
        rest = [p for p in parts if p.partition(":")[0].strip() != "Status"]
        if len(rest) < len(parts) and not marked:
            body.append(f"Status: {status}")
            marked = True
        if rest:
            body.append(SEP.join(rest))
    if not marked:
        body.insert(0, f"Status: {status}")
    lines[s.line + 1:end] = body
    tmp = s.file.with_suffix(".tmp")
    tmp.write_text("\n".join(lines), encoding="utf-8")
    fsutil.replace(tmp, s.file)


def _get_suggestion(file: str, line: int, repo: Path | None = None) -> Suggestion:
    d = suggestions_dir(repo)
    path = (d / file).resolve()
    if path.parent != d.resolve() or not path.is_file():
        raise PeopleError(f"no suggestions file {file}")
    ss, _ = parse_suggestions(path)
    for s in ss:
        if s.line == line:
            return s
    raise PeopleError("that suggestion is gone; open People again")


def apply_suggestion(file: str, line: int, repo: Path | None = None) -> str:
    """Add a suggestion she agreed to. Returns the person's slug."""
    s = _get_suggestion(file, line, repo)
    if s.fields.get("Status", "suggested") != "suggested":
        raise PeopleError(f"{s.heading} is already {s.fields['Status']}")
    action = s.fields.get("Action", "new")
    fields = {k: v for k, v in s.fields.items() if k in FIELDS}
    if action == "new":
        if _find_person(s.heading, repo):
            raise PeopleError(f"{s.heading} already has a file; this suggestion can only be declined, or changed "
                              "to Action: blocks")
        slug_ = new(s.heading, fields, repo).slug
    else:
        slug_ = _find_person(s.heading, repo)
        if not slug_:
            raise PeopleError(f"nobody named {s.heading} has a file yet")
        p = parse(raw(slug_, repo), slug_)
        f = dict(p.fields)
        if action == "blocks":
            ids = p.list("Blocks") + [b for b in _list(fields.get("Blocks", "")) if b not in p.list("Blocks")]
            f["Blocks"] = ", ".join(ids)
        else:
            for k, v in fields.items():
                if k == "Blocks":
                    v = ", ".join(p.list("Blocks") + [b for b in _list(v) if b not in p.list("Blocks")])
                elif k in ("Knows", "Also") and f.get(k):
                    old = _split_outside_parens(f[k]) if k == "Knows" else _list(f[k])
                    v = ", ".join(old + [x for x in (_split_outside_parens(v) if k == "Knows" else _list(v))
                                         if x not in old])
                f[k] = v
        save_fields(slug_, p.name, f, p.notes, repo)
    _mark(s, "added")
    return slug_


def decline_suggestion(file: str, line: int, repo: Path | None = None) -> None:
    s = _get_suggestion(file, line, repo)
    _mark(s, "declined")


def _list(v: str) -> list[str]:
    return [x.strip() for x in v.split(",") if x.strip()]


def check_all(store, repo: Path | None = None) -> list[str]:
    """Problems in the person files and in the suggestions files, people's and the profile's parts:
    what `people check` prints."""
    from . import suggestions

    people, errs = load_all(repo)
    ids = {b["id"] for b in block_index(store)}
    for s, p in people.items():
        for b in p.list("Blocks"):
            if b not in ids:
                errs.append(f"{s}.md: block {b} is not in the memory")
    errs += net(store, repo)["problems"][len(load_all(repo)[1]):]
    ss, ee = all_suggestions(repo, None)
    errs += ee
    for s in ss:
        for b in _list(s.fields.get("Blocks", "")):
            if b not in ids:
                errs.append(f"{s.file.name}, {s.heading}: block {b} is not in the memory")
    return errs + suggestions.check_profile(repo)


# the command line --------------------------------------------------------------------------------


def cli(store, action: str, value: str | None, user: bool = False, repo: Path | None = None) -> int:
    """`mem people` (list, show, check) and, for the user, `memtool people` (also new, archive, unarchive)."""
    if action == "list":
        n = net(store, repo)
        if not n["people"]:
            print(f"No people yet ({home(repo)}).")
        for p in sorted(n["people"], key=lambda p: (p["archived"], p["closeness"], p["name"].lower())):
            print(f"{p['slug']:<20} {p['name']} · {p['type']} · closeness {p['closeness']} · {p['block_count']} blocks"
                  + (" · archived" if p["archived"] else ""))
        return 0
    if action == "show":
        if not value:
            print("people show <name>")
            return 2
        s = _find_person(value, repo) or value
        try:
            print(raw(s, repo), end="")
            d = person_detail(store, s, repo)
        except (PeopleError, OSError) as e:
            print(f"No person {value!r}: {e}")
            return 1
        print("\nBlocks:" if d["blocks_found"] else "\nNo blocks yet.")
        for b in d["blocks_found"]:
            print(f"  {b['id']} · level {b['level']}" + ("" if b["sealed"] else f" · {b['date']} · {b['title']}"))
        return 0
    if action == "check":
        errs = check_all(store, repo)
        for e in errs:
            print(f"- {e}")
        print("All people files and suggestions pass." if not errs else f"{len(errs)} problem(s).")
        return 1 if errs else 0
    if not user:
        print("Agents read people (list, show, check); only the user changes them, in the app or with memtool.")
        return 2
    try:
        if action == "new":
            p = new(value or "", None, repo)
            print(f"Made {path_of(p.slug, repo)}; edit it in the app or by hand.")
        elif action in ("archive", "unarchive"):
            s = _find_person(value or "", repo)
            if not s:
                print(f"No person {value!r}.")
                return 1
            set_archived(s, action == "archive", repo)
            print(f"{s}: {'archived (off the net)' if action == 'archive' else 'back on the net'}.")
        else:
            print(f"Unknown action {action!r}.")
            return 2
    except PeopleError as e:
        print(str(e))
        return 1
    return 0
