"""Fixes: an agent suggests a change to an old block, and the user decides.

An agent that finds something wrong in memory (a wrap-up, or any session) never changes it.
It suggests a fix with `mem fix suggest`, which checks the fix now, as if it were made, and
files it in store/state/fixes/. The user reads it in the app (Fixes) or with `memtool fix`, and
approves or declines. Only an approval changes memory, as the user's own change (actor
user-tool), checked again against the memory as it is then.

Three kinds:
  correct       a new version of one block (the whole block), checked like any correction:
                every quote stays word for word. Its earlier version stays in the log.
  take-out      a block on levels 1 to 3 that was placed wrongly goes back to waiting, unchanged,
                and the next "wrap up" places it again (maintain.plan_take_out).
  undo-update   the last update is undone; its summaries wait for the next "wrap up"
                (maintain.plan_undo_update).
A take-out or an undone update is a rollback entry, so "Undo the last rollback" takes it back;
a correction is undone by another correction.
"""

from __future__ import annotations

import difflib
import json
from pathlib import Path

from .store import Store
from .textutil import now_local, today
from . import fsutil

KINDS = ("correct", "take-out", "undo-update")


class FixError(RuntimeError):
    pass


def fixes_dir(store: Store) -> Path:
    return store.p("state", "fixes")


def _path(store: Store, fid: str) -> Path:
    if not fid or "/" in fid or "\\" in fid or fid.startswith("."):
        raise FixError(f"no fix {fid!r}")
    return fixes_dir(store) / f"{fid}.json"


def _save(store: Store, fix: dict) -> None:
    d = fixes_dir(store)
    d.mkdir(parents=True, exist_ok=True)
    p = _path(store, fix["id"])
    tmp = p.with_suffix(".tmp")
    tmp.write_text(json.dumps(fix, ensure_ascii=False, indent=1), encoding="utf-8", newline="\n")
    fsutil.replace(tmp, p)


def get(store: Store, fid: str) -> dict:
    p = _path(store, fid)
    if not p.exists():
        raise FixError(f"no fix {fid}")
    return json.loads(p.read_text(encoding="utf-8-sig"))


def all_fixes(store: Store, status: str | None = None) -> list[dict]:
    d = fixes_dir(store)
    out = []
    for p in sorted(d.glob("*.json")) if d.is_dir() else []:
        try:
            f = json.loads(p.read_text(encoding="utf-8-sig"))
        except (OSError, ValueError):
            continue
        if status is None or f.get("status") == status:
            out.append(f)
    return sorted(out, key=lambda f: (f.get("made", ""), f["id"]))


def _new_id(store: Store) -> str:
    day, used = today(), {p.stem for p in fixes_dir(store).glob("*.json")} if fixes_dir(store).is_dir() else set()
    k = 1
    while f"{day}.{k}" in used:
        k += 1
    return f"{day}.{k}"


def _check(store: Store, fix: dict) -> dict:
    """Check a fix against the memory as it is now; returns what it would do. Raises FixError."""
    from . import maintain
    from .usertool import ToolError, check_correction

    kind = fix["kind"]
    try:
        if kind == "correct":
            st = store.state()
            m = st.mems.get(fix.get("block") or "")
            if m is None or m.sealed:
                raise FixError(f"no block {fix.get('block')}")
            if fix.get("base") and m.latest.obj != fix["base"]:
                raise FixError(f"{fix['block']} has changed since this fix was suggested; it needs a new one")
            _, new, inst = check_correction(store, fix["block"], fix["text"])
            return {"base": inst.obj, "level": inst.level}
        if kind == "take-out":
            info = maintain.plan_take_out(store, fix.get("block") or "")
            return {"level": info["level"], "entries": info["entries"]}
        if kind == "undo-update":
            info = maintain.plan_undo_update(store)
            night = info["night"]["seq"]
            if fix.get("night") and fix["night"] != night:
                raise FixError("the last update is no longer the one this fix was about; it needs a new one")
            return {"night": night, "night_date": info["night"].get("date"), "gone": info["gone"]}
    except ToolError as e:
        raise FixError(str(e)) from e
    except maintain.MaintainError as e:
        raise FixError(str(e)) from e
    raise FixError(f"a fix is one of: {', '.join(KINDS)}")


def suggest(store: Store, kind: str, by: str, reason: str, block: str | None = None, text: str | None = None,
            loose_end: str | None = None) -> dict:
    if kind not in KINDS:
        raise FixError(f"a fix is one of: {', '.join(KINDS)}")
    if not (by or "").strip():
        raise FixError("say who suggests it (--by, your model's name)")
    if not (reason or "").strip():
        raise FixError("say what is wrong and why this fixes it (--reason)")
    if kind in ("correct", "take-out") and not block:
        raise FixError(f"a {kind} fix names its block (--id)")
    if kind == "correct" and not (text or "").strip():
        raise FixError("a correct fix gives the whole corrected block (--file)")
    if loose_end and loose_end not in store.state().loose_ends:
        raise FixError(f"{loose_end} is not an open loose end")
    fix = {"kind": kind, "block": block if kind != "undo-update" else None, "by": by.strip(),
           "reason": " ".join(reason.split()), "loose_end": loose_end or None}
    if kind == "correct":
        fix["text"] = text.strip()
    for other in all_fixes(store, "open"):
        if (other["kind"], other.get("block"), other.get("text")) == (kind, fix["block"], fix.get("text")):
            raise FixError(f"the same fix is already waiting: {other['id']}")
    fix.update(_check(store, fix))
    fix.update(id=_new_id(store), made=now_local(), date=today(), status="open")
    _save(store, fix)
    return fix


def preview(store: Store, fix: dict) -> str:
    """What the fix would do, for the user to read before deciding."""
    from . import maintain

    head = [f"Fix {fix['id']} · {fix['kind']}" + (f" · {fix['block']}" if fix.get("block") else "")
            + f" · suggested by {fix['by']} on {fix.get('date', '')}"
            + (f" · for loose end {fix['loose_end']}" if fix.get("loose_end") else ""),
            "", "Why: " + fix["reason"], ""]
    if fix.get("status") != "open":
        head.append(f"Status: {fix['status']} on {fix.get('decided', '')}"
                    + (f" ({fix['decision']})" if fix.get("decision") else ""))
        head.append("")
    try:
        if fix["kind"] == "correct":
            st = store.state()
            m = st.mems.get(fix["block"])
            old = store.text(m.latest.obj) if m and not m.sealed else ""
            diff = difflib.unified_diff(old.splitlines(), fix["text"].splitlines(), "now", "after the fix",
                                        lineterm="", n=99)
            return "\n".join(head + ["The block, now and after the fix (- goes, + comes):", ""] + list(diff)[2:])
        if fix["kind"] == "take-out":
            st = store.state()
            m = st.mems.get(fix["block"])
            text = store.text(m.latest.obj) if m and not m.sealed else "(the block is not in memory now)"
            body = maintain.format_take_out(maintain.plan_take_out(store, fix["block"])) \
                if fix.get("status") == "open" else ""
            return "\n".join(head + [body, "", text])
        if fix.get("status") == "open":
            return "\n".join(head + [maintain.format_undo_update(maintain.plan_undo_update(store))])
        return "\n".join(head)
    except Exception as e:  # noqa: BLE001
        return "\n".join(head + [f"It can't be applied now: {e}"])


def approve(store: Store, fid: str) -> dict:
    from . import maintain
    from .usertool import ToolError, correct

    fix = get(store, fid)
    if fix.get("status") != "open":
        raise FixError(f"fix {fid} is already {fix.get('status')}")
    _check(store, fix)
    why = f"fix {fid}: {fix['reason']} (suggested by {fix['by']}, approved by the user)"
    try:
        if fix["kind"] == "correct":
            correct(store, fix["block"], fix["text"], why)
            maintain._refresh(store)
        elif fix["kind"] == "take-out":
            maintain.take_out(store, fix["block"], why, fix=fid)
        else:
            maintain.undo_update(store, why, fix=fid)
    except (ToolError, maintain.MaintainError) as e:
        raise FixError(str(e)) from e
    fix.update(status="approved", decided=today(), decided_at=now_local())
    _save(store, fix)
    return fix


def decline(store: Store, fid: str, reason: str = "") -> dict:
    fix = get(store, fid)
    if fix.get("status") != "open":
        raise FixError(f"fix {fid} is already {fix.get('status')}")
    fix.update(status="declined", decided=today(), decided_at=now_local(), decision=reason.strip() or None)
    _save(store, fix)
    return fix


def stale(store: Store) -> list[tuple[dict, str]]:
    """Open fixes that no longer apply, with why (the doctor lists them)."""
    out = []
    for f in all_fixes(store, "open"):
        try:
            _check(store, f)
        except FixError as e:
            out.append((f, str(e)))
    return out
