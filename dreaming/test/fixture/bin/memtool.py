"""A fake memory system for Dreaming's tests: answers `memtool.py --pipe` as a .dreaming folder's
would (memsys/pipe.py), from fixed data, and keeps what is written in writes.jsonl beside it.
Standard library only. Not a memory: no real store is ever read."""
import json
import sys
import threading
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent.parent
B1 = {"id": "20261120-aaaa.1", "date": "2026-11-20", "title": "Uses minimal mode", "kind": "fact", "status": "current", "area": "work", "tokens": 42, "level": 1, "R": 0.9}
B0 = {"id": "20261101-cccc.1", "date": "2026-11-01", "title": "An older fact", "kind": "fact", "status": "current", "area": "", "tokens": 12, "level": 1, "R": 0.35}
B2 = {"id": "20261120-aaaa.2", "date": "2026-11-20", "title": "Likes tests", "kind": "fact", "status": "", "area": "", "tokens": 30, "level": 2}
PERSON = {"slug": "mira", "name": "Mira", "also": ["米拉"], "memory_name": "Mira", "type": "friend", "group": "school", "closeness": 1,
          "gender": "woman", "trans": "yes", "orientation": "bi", "colour": "#c9d2e3", "archived": False, "knows": [], "blocks": [B1["id"]],
          "notes": "Went to the museum together.", "near": 1}
ME = {**PERSON, "slug": "me", "name": "Sam", "also": [], "type": "me", "notes": ""}


def write(name, args):
    with open(HERE / "writes.jsonl", "a", encoding="utf-8") as f:
        f.write(json.dumps({"call": name, "args": args}, ensure_ascii=False) + "\n")


# A little life, for Diary, Milestones, Dreams and Tonight: two days written, two threads, two nights.
DIARY = {"README.md": "# About the diary\n\nWrite plainly about the day.",
         "2026-11-20-a-quiet-day.md": "# A quiet day\n\n2026-11-20.\n\nShe wrote tests.",
         "2026-11-21-the-next-day.md": "# The next day\n\n2026-11-21.\n\nShe rested."}
THREADS = {"drumming.md": ("Drumming", "# Drumming\n\nFrom a practice pad to a stage.\n\n## 2026-11-20 — First lesson\n\nSteps: 20261120-aaaa.1\n\nShe said 「I want to play the drums」.\n\n"
                           "## 2026-11-21 — First show\n\nSteps: 20261120-aaaa.2\n\nShe played for her friends.\n"),
           "songs.md": ("Songs", "# Songs\n\nThe music she writes.\n\n## 2026-11-21 — A first song\n\nSteps: 20261120-aaaa.1\n\nShe wrote a song.\n")}


def thread(a):
    name, text = THREADS.get(a.get("path"), ("?", "# ?\n"))
    ms = [{"date": l[3:13], "title": l[16:]} for l in text.splitlines() if l.startswith("## ")]
    return {"text": text, "raw": text, "suggestions": False, "milestones": ms}


def block(a):
    b = B1 if a.get("id") == B1["id"] else B2
    return {"level": b["level"], "sealed": False, "public": False, "uses": [], "copies": [{"level": b["level"], "raw": f"{b['id']} | {b['title']}",
            "block": {"title": b["title"], "date": b["date"], "tags": [["Kind", b["kind"]], ["Area", "work"]], "text": "She said 「use minimal mode」.", "source": "fixture"}}]}


CALLS = {
    "status": lambda a: {"name": "fixture", "waiting": 1, "last": {"date": "2026-11-26", "status": "applied"}, "dry_run": False, "loose_ends": 1, "fixes": 1, "rolled": None,
                         "bars": [{"level": n, "size": 42 if n == 1 else 0, "limit": 1024 * 4 ** (n - 1) if n < 7 else None, "count": 1 if n in (1, 2) else 0} for n in range(1, 8)]},
    "level": lambda a: {"rows": [B0, B1] if str(a.get("n")) == "1" else [B2] if str(a.get("n")) == "2" else []},
    "block": block, "block/history": lambda a: {"lines": ["2026-11-20 placed"]}, "seal": lambda a: {"set_up": False},
    "search": lambda a: {"rows": [B1, B2]}, "log": lambda a: {"lines": ["2026-11-26 update applied"]},
    "dreams": lambda a: {"on": True, "budget": 300, "rows": [{"key": "2026-11-20", "tokens": 120, "strength": 0.8, "opening": "A house by the sea."}, {"key": "2026-11-21", "tokens": 90, "strength": 0.3, "opening": "A song in the rain."}]},
    "dream": lambda a: {"text": "A house by the sea." if a.get("key") == "2026-11-20" else "A song in the rain.", "sources": ""},
    "files": lambda a: {"files": [{"path": "personal.md", "label": "personal.md"}] if a.get("area") == "profile"
                        else [{"path": p, "label": p[:-3]} for p in sorted(DIARY, reverse=True)] if a.get("area") == "diary" else []},
    "file": lambda a: {"text": DIARY.get(a.get("path")) or "# Personal\n\nShe likes **herself**."},
    "milestones": lambda a: {"rows": [{"path": p, "name": n, "count": t.count("\n## "), "milestones": thread({"path": p})["milestones"]}
                                      for p, (n, t) in THREADS.items()]},
    "milestones/show": thread, "skips": lambda a: {"rows": []},
    "fixes": lambda a: {"rows": [{"id": "f1", "status": "open", "kind": "correct", "block": B1["id"], "by": "Claude", "reason": "A wrong date"}]},
    "fix": lambda a: {"status": "open", "open": True, "text": "Fix f1 · correct · 20261120-aaaa.1 · suggested by Claude on 2026-11-26\n\nWhy: A wrong date\n\n"
                      "The block, now and after the fix (- goes, + comes):\n\n@@ -1,2 +1,2 @@\n-### 2026-11-21 — Uses minimal mode\n+### 2026-11-20 — Uses minimal mode\n ID: 20261120-aaaa.1"},
    "evaluate": lambda a: {"text": ""}, "settings": lambda a: {"dry_run": False, "fading": "last_use"},
    "people": lambda a: {"me": ME, "people": [PERSON], "links": [], "together": [], "suggestions": [], "problems": [],
                         "types": ["partner", "family", "friend", "online", "classmate", "teacher", "colleague", "other"],
                         "genders": ["woman", "man", "nonbinary", "unknown"], "trans": ["yes", "no", "unknown"],
                         "orientations": ["lesbian", "gay", "bi", "pan", "ace", "queer", "straight", "unknown"]},
    "person": lambda a: {**(ME if a.get("slug") == "me" else PERSON), "blocks_found": [B1]},
    "person/raw": lambda a: {"text": "# Mira\nType: friend\n"},
    "check": lambda a: {"ok": True, "errors": []},
    "suggestions": lambda a: {"suggestions": [{"kind": "profile", "file": "2026-11-21.md", "line": 1,
        "date": "2026-11-21", "target": "personal.md", "lines": ["- A sample suggestion."]}]
        if a["area"] == "profile" and (HERE / "suggestions.enabled").exists() else []},
}


# Tonight, as memsys/api.py's: today's diary, the newest dream, the latest date's milestones.
def tonight(a):
    date = time.strftime("%Y-%m-%d")
    rows = [{"path": p, "name": n, "milestones": thread({"path": p})["milestones"]} for p, (n, _) in THREADS.items()]
    latest = max((m["date"] for t in rows for m in t["milestones"]), default="")
    newest = max(CALLS["dreams"]({})["rows"], key=lambda r: r["key"])
    # today-diary.txt: a diary written today (the newest), so Tonight has one above the dream.
    today = [p for p in DIARY if p.startswith(date)] or (["2026-11-21-the-next-day.md"] if (HERE / "today-diary.txt").is_file() else [])
    return {"date": date, "diary": [{"path": p} for p in today],
            "dream": {"key": newest["key"], "opening": newest["opening"], "strength": newest["strength"]},
            "threads": list(THREADS),
            "milestones": [{"path": t["path"], "name": t["name"], **m} for t in rows for m in t["milestones"] if m["date"] == latest]}


def links(args):
    days = {}
    for date in args["dates"]:
        days[date] = {
            "diary": [{"path": path} for path in DIARY if path.startswith(date)] if args.get("skip") != "diary" else [],
            "milestones": [{"path": p, "name": THREADS[p][0], "title": m["title"]}
                           for p in THREADS for m in thread({"path": p})["milestones"] if m["date"] == date]
                          if args.get("skip") != "milestones" else [],
            "dreams": [r for r in CALLS["dreams"]({})["rows"] if r["key"] == date] if args.get("skip") != "dreams" else [],
        }
    return {"days": days, "threads": list(THREADS)}


CALLS.update({"tonight": tonight, "fading": lambda a: {"rows": [B0, B1]}, "life/links": links})
WRITES = ["person/save", "person/archive", "person/new", "fix/approve", "fix/decline", "dreams/settings", "block/public", "suggestion/decide"]
# modern.txt: the startup test's memory, whose reads wait for its release-* files (reply, below).
MODERN = HERE / "modern.txt"
if MODERN.is_file():
    label = MODERN.read_text(encoding="utf-8")
    CALLS["tonight"] = lambda a: {"date": "2026-11-21", "diary": [], "threads": [], "milestones": [],
                                  "dream": {"key": "2026-11-21", "opening": label, "strength": 0.3}}
    CALLS["milestones/prepare"] = lambda a: {"count": len(THREADS)}
    CALLS["search/keywords"] = lambda a: {"rows": [B1]}
    old_level = CALLS["level"]
    CALLS["level"] = lambda a: {**old_level(a), "bar": CALLS["status"]({})["bars"][int(a["n"]) - 1]}


def answer(line):
    msg = json.loads(line)
    name, args = msg.get("call"), msg.get("args") or {}
    if name in WRITES:
        write(name, args)
        if name == "suggestion/decide":
            (HERE / "suggestions.enabled").unlink(missing_ok=True)
        return {"id": msg["id"], "result": {"slug": "new"} if name == "person/new" else {}}
    fn = CALLS.get(name)
    return {"id": msg["id"], "result": fn(args)} if fn else {"id": msg["id"], "error": f"No {name}.", "status": 404}


if __name__ == "__main__" and "--pipe" in sys.argv:
    sys.stdout.reconfigure(encoding="utf-8", newline="\n")
    sys.stdin.reconfigure(encoding="utf-8")
    if (HERE / "fail-startup").exists():
        sys.exit("The test memory could not start.")
    lock = threading.Lock()
    print(json.dumps({"ready": True, "calls": sorted(set(CALLS) | set(WRITES) | {"doctor"})}), flush=True)

    def reply(line):
        msg = json.loads(line)
        if MODERN.is_file() and msg["call"] in ("tonight", "status", "fading", "level", "milestones/prepare", "life/links", "search/keywords", "search"):
            with lock, (HERE / "reads.jsonl").open("a", encoding="utf-8") as f:
                f.write(json.dumps(msg) + "\n")
            gate = {"tonight": "release-tonight", "fading": "release", "milestones/prepare": "release-milestones", "search": "release-search"}.get(msg["call"])
            if msg["call"] == "status":
                gate = "release" if msg["args"].get("summary") else "release-storage"
            if gate:
                until = time.monotonic() + 15
                while not (HERE / gate).exists() and time.monotonic() < until:
                    time.sleep(0.02)
        result = answer(line)
        with lock:
            print(json.dumps(result, ensure_ascii=False), flush=True)

    for line in sys.stdin:
        if line.strip():
            if MODERN.is_file():
                threading.Thread(target=reply, args=(line,), daemon=True).start()
            else:
                reply(line)
