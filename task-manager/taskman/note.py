"""Items in words, for agents: one line each (`mem task list`), and the lines a session starts with
(DESIGN.md "At session start, after level 1: the items agents owe and anything overdue, at most about
ten lines. The user's own items stay on their board")."""

from __future__ import annotations

from datetime import datetime

from . import clock
from .store import Tasks, now_local

NAMES = {"user": "the user", "claude": "Claude Code", "codex": "Codex", "grok": "Grok", "agent": "an agent", "work": "Work"}
MOST = 10


def _when(item: dict) -> str:
    r, w = item.get("repeat"), item.get("when")
    guess = lambda k: " (an agent's guess)" if item.get("set_by", {}).get(k) not in (None, "user") else ""  # noqa: E731
    if r == "once":
        return (w.replace("T", " ") + guess("when")) if w else "no time"
    if r == "weekdays":
        return "habit, " + ",".join(item.get("days") or []) + (f" at {w}" if w else "")
    between = f", {item['between'][0]}–{item['between'][1]}" if item.get("between") else ""
    return f"every {item.get('every')} min{between}" + (" (running)" if item.get("running") else " (stopped)")


def line(item: dict, now: datetime) -> str:
    f = clock.flags(item, now)
    parts = [item["id"], item["what"], NAMES.get(item["owner"], item["owner"]), _when(item)]
    if item.get("check_by"):
        g = " (an agent's guess)" if item.get("set_by", {}).get("check_by") not in (None, "user") else ""
        parts.append(f"check by {item['check_by'].replace('T', ' ')}{g}" + (" OVERDUE" if f.get("overdue") else ""))
    if f.get("late"):
        parts.append("its time passed")
    if f.get("ticked"):
        parts.append("ticked today")
    if item["state"] != "open":
        parts.append(item["state"])
    if item.get("folder"):
        parts.append(f"in {item['folder']}")
    return " · ".join(parts)


def start_lines(root, mem: str, now: datetime | None = None) -> str:
    """The task part of a session's start note: how to use the list, then the agents' items and
    anything overdue. Nothing if the list was never used."""
    tasks = Tasks(root)
    if not tasks.path.exists():
        return ""
    now = now or now_local()
    st = tasks.state()
    open_ = [i for i in st["items"].values() if i["state"] == "open"]
    agents = [i for i in open_ if i["owner"] != "user"]
    overdue = [i for i in open_ if i["owner"] == "user" and clock.flags(i, now).get("overdue")]
    shown = sorted(agents, key=lambda i: clock.flags(i, now).get("next") or "9") + overdue
    text = (f"The task list (the user's and agents'; not memory): {mem} task list · show <id> · add · change · tick · "
            f"close (--help for each). Add --session <this session's memory ID>. When the user may not want the "
            f"change, add --suggest: it waits for the user to accept it.")
    if st.get("settings", {}).get("agents") == "all":
        text += (" The user lets agents do all she can in the list (Work's Settings): give a run its permissions, "
                 "change a run she gave them, accept, decline (accept <sid>, decline <sid>) and skip a missed run.")
    if not shown:
        return text
    rows = [f"- {line(i, now)}" for i in shown[:MOST]]
    if len(shown) > MOST:
        rows.append(f"- … and {len(shown) - MOST} more: {mem} task list")
    return text + "\nAgents' items and anything overdue:\n" + "\n".join(rows)
