"""Evaluation: is the right block reached, and from which level? Is the answer right?

Questions are drawn at random from old summaries (so they aren't only what the user
already remembers), some from real recalls in the log. Each avoids its block's
distinctive words or is asked in another language, so keyword search isn't flattered.
An agent writes the questions; the program measures finding, and, if asked, has an
agent answer and judge for using. Churn is read from the nightly log.
"""

from __future__ import annotations

import datetime as dt
import json
import random
import re
import uuid
from pathlib import Path

from . import config
from .blocks import SID_RE
from .night import ask_agent
from .store import SealedError, State, Store, StoreError, in_force
from .textutil import extract_json, today


def _qpath(store: Store) -> Path:
    p = store.p("eval", "questions.json")
    p.parent.mkdir(parents=True, exist_ok=True)
    return p


def questions(store: Store) -> list[dict]:
    p = _qpath(store)
    return json.loads(p.read_text(encoding="utf-8")) if p.exists() else []


def save_questions(store: Store, qs: list[dict]) -> None:
    _qpath(store).write_text(json.dumps(qs, ensure_ascii=False, indent=1), encoding="utf-8")


def resolve(store: Store, st: State, bid: str) -> str:
    """The block that answers now: follow Replaced by to the newest."""
    seen = set()
    while bid not in seen:
        seen.add(bid)
        m = st.mems.get(bid)
        if not m or not m.latest or m.sealed or m.latest.level == config.ARCHIVE:
            return bid
        try:
            nxt = store.block(m.latest.obj).list_tag("Replaced by")
        except (SealedError, StoreError):
            return bid
        if not nxt:
            return bid
        bid = nxt[-1]
    return bid


def draw(store: Store, n: int | None = None, use_agent: bool = False, seed: int | None = None) -> str:
    st = store.state()
    ecfg = store.cfg["eval"]
    n = n or ecfg["questions"]
    cutoff = (dt.date.fromisoformat(today()) - dt.timedelta(days=ecfg["min_age_days"])).isoformat()
    have = {q["block"] for q in questions(store)}
    pool = []
    for w in st.wrapups:
        if w["date"] > cutoff:
            continue
        for b in w["blocks"]:
            m = st.mems.get(b["id"])
            if b.get("recalled") or not m or m.sealed or b["id"] in have:
                continue
            pool.append(b["id"])
    recalled = [bid for bid, m in st.mems.items()
                if not m.sealed and bid not in have and any(u["kind"] == "recall" for u in m.uses)]
    rng = random.Random(seed)
    k_rec = min(len(recalled), round(n * ecfg["recall_share"]))
    picks = [(bid, "recall") for bid in rng.sample(recalled, k_rec)]
    rest = [b for b in dict.fromkeys(pool) if b not in {p for p, _ in picks}]
    picks += [(bid, "random") for bid in rng.sample(rest, min(len(rest), n - len(picks)))]
    if not picks:
        return "No blocks old enough to draw questions from yet."
    lines = [
        "Write one question for each memory block below: a question the block answers, as the user might ask "
        "it some months later. Avoid the block's distinctive words (names, rare terms, its exact phrases), or "
        "ask it in another language than the block's, so keyword search isn't flattered. Reply with JSON only: "
        '{"questions": [{"block": "<ID>", "question": "...", "lang": "en"}]}',
        "",
    ]
    for bid, _ in picks:
        m = st.mems[bid]
        lines.append(store.text(m.latest.obj))
        lines.append("")
    prompt = "\n".join(lines)
    out = store.p("eval", f"draw-{today()}.md")
    out.write_text(prompt, encoding="utf-8")
    meta = store.p("eval", f"draw-{today()}.json")
    meta.write_text(json.dumps(dict(picks), indent=1), encoding="utf-8")
    if not use_agent:
        return (f"Drew {len(picks)} blocks. The prompt is in {out}; have an agent answer it, save its JSON, and run: "
                f"mem eval add --file <that file>")
    reply = ask_agent(store, prompt)
    data = extract_json(reply)
    tmp = store.p("eval", f"draw-{today()}-reply.json")
    tmp.write_text(json.dumps(data, ensure_ascii=False, indent=1), encoding="utf-8")
    return add_questions(store, str(tmp), sources=dict(picks))


def add_questions(store: Store, file: str, sources: dict | None = None) -> str:
    data = json.loads(Path(file).read_text(encoding="utf-8"))
    items = data["questions"] if isinstance(data, dict) else data
    if sources is None:
        metas = sorted(store.p("eval").glob("draw-*[0-9].json"))
        sources = json.loads(metas[-1].read_text(encoding="utf-8")) if metas else {}
    st = store.state()
    qs = questions(store)
    added = 0
    for it in items:
        unknown = it.get("unknown") is True and it.get("block") is None
        if (not unknown and it.get("block") not in st.mems) or not it.get("question"):
            continue
        qs.append({"id": f"q{len(qs) + 1:03d}", "block": it.get("block"), "question": it["question"],
                   "lang": it.get("lang", ""), "historical": it.get("historical") is True,
                   "source": sources.get(it.get("block"), "manual" if unknown else "random"), "added": today()})
        added += 1
    save_questions(store, qs)
    return f"Added {added} questions; {len(qs)} in all."


def find(store: Store, st: State, bid: str, question: str, index=None) -> dict:
    """Where a session would reach the block: levels 1 to 3 are read in full; levels 4 to 6
    are searched one at a time; level 7 only when the user asks."""
    from .search import rank_hybrid, token_pages

    m = st.mems.get(bid)
    if not m or not m.latest or m.sealed:
        return {"found": None, "level": None, "rank": None}
    level = m.latest.level
    if level == config.ARCHIVE:
        return {"found": None, "level": level, "rank": None}
    if level in config.JUDGED_LEVELS:
        return {"found": level, "level": level, "rank": None}
    hits, _ = rank_hybrid(store, level, question, index=index, st=st)
    pages = token_pages(hits, config.SEARCH_BUDGET[level])
    offset = 0
    for page, page_hits in enumerate(pages[:5], start=1):
        for rank, hit in enumerate(page_hits, start=offset + 1):
            if hit.doc.inst.id == bid:
                return {"found": level if page == 1 else None, "level": level, "rank": rank, "page": page}
        offset += len(page_hits)
    return {"found": None, "level": level, "rank": None}


def churn(store: Store, nights: int = 30) -> dict:
    per_night: dict[str, int] = {}
    batch = 0
    for e in in_force(store.log.entries()):
        if e["op"] in ("move", "archive"):
            batch += 1
        elif e["op"] == "night":
            if e.get("status") == "applied":
                per_night[e["date"]] = per_night.get(e["date"], 0) + batch
            batch = 0
    recent = sorted(per_night.items())[-nights:]
    vals = [v for _, v in recent]
    return {"nights": len(vals), "mean": (sum(vals) / len(vals)) if vals else 0.0, "max": max(vals, default=0)}


def run(store: Store, using: bool = False, st: State | None = None, ask=None) -> dict:
    from .search import Index

    st = st or store.state()
    qs = questions(store)
    index = Index(store)
    rows = []
    for q in qs:
        want = q["block"] if q.get("historical") else resolve(store, st, q["block"])
        f = find(store, st, want, q["question"], index)
        row = {"q": q["id"], "block": q["block"], "answers": want, "replaced": want != q["block"], **f}
        if using:
            row.update(_using(store, st, q, want, index, ask))
        rows.append(row)
    targets = [r for r in rows if r["block"] is not None]
    found = [r for r in targets if r["found"]]
    by_level: dict[int, int] = {}
    for r in found:
        by_level[r["found"]] = by_level.get(r["found"], 0) + 1
    res = {
        "date": today(),
        "questions": len(rows),
        "found": len(found),
        "found_share": (len(found) / len(targets)) if targets else None,
        "found_by_level": by_level,
        "targets": len(targets),
        "lost": [r["q"] for r in targets if not r["found"]],
        "churn": churn(store),
        "rows": rows,
    }
    if using and rows:
        res["right_share"] = sum(1 for r in rows if r.get("right")) / len(rows)
        rep = [r for r in rows if r.get("replaced")]
        res["newer_used_share"] = (sum(1 for r in rep if r.get("newer_used")) / len(rep)) if rep else None
        res["repeat_share"] = sum(1 for r in rows if r.get("repeat")) / len(rows)
    out = store.p("eval", "runs")
    out.mkdir(parents=True, exist_ok=True)
    run_id = dt.datetime.now().strftime("%Y-%m-%dT%H%M%S%f") + "-" + uuid.uuid4().hex[:8]
    res.update(run_id=run_id, store_sequence=st.seq)
    (out / f"{run_id}.json").write_text(json.dumps(res, ensure_ascii=False, indent=1), encoding="utf-8")
    return res


def _using(store: Store, st: State, q: dict, want: str, index, ask=None) -> dict:
    from .cli_agent import compact_level_one
    from .search import hybrid_search

    ask = ask or (lambda p: ask_agent(store, p))
    parts = [compact_level_one(store)]
    opened = []
    available = {i.id for i in st.level_insts(1)}
    seen = set(available)
    prompt_tokens = 0
    trace = []
    instructions = (
        "Answer from memory. Preserve uncertainty and changes of mind. Cite supporting IDs. "
        "If unsupported, say so. Reply as JSON. To finish use {\"answer\":\"...\"}. "
        "To browse titles use {\"level\":2,\"page\":1,\"query\":\"search terms\"} "
        "(levels 2–6, 12 per page). To read one listed title use {\"show\":\"ID\"}."
    )
    answer = ""
    for turn in range(9):
        prompt = instructions + "\n" + "\n".join(parts) + "\nQuestion: " + q["question"]
        if turn == 8:
            prompt += "\nGive your final answer now."
        try:
            prompt_tokens += store.tokenizer().count(prompt)
            action = extract_json(ask(prompt))
        except ValueError:
            break
        if not isinstance(action, dict):
            break
        if isinstance(action.get("answer"), str):
            answer = action["answer"]
            break
        bid = action.get("show")
        if isinstance(bid, str) and bid in seen:
            block = store.live_block(bid, st)
            if block:
                parts.append(block.render())
                opened.append(bid)
                available.add(bid)
            continue
        lv, page = action.get("level"), action.get("page", 1)
        if type(lv) != int or lv not in range(2, 7) or type(page) != int or page < 1:
            parts.append("Choose a permitted level and positive page, or answer.")
            continue
        trace.append(lv)
        if lv < 4:
            items = st.level_insts(lv)[(page - 1) * 12:page * 12]
            blocks = [store.block(i.obj) for i in items]
        else:
            hits, _, _ = hybrid_search(store, lv, str(action.get("query") or q["question"]),
                                       page=page, index=index, st=st, cards=True)
            blocks = [hit.doc.block for hit in hits]
        seen.update(block.id for block in blocks)
        parts.append("\n".join(block.card() for block in blocks) or "No matches.")
    m = st.mems.get(want)
    expected = "No accessible supporting memory. Acknowledge uncertainty."
    if m and m.latest and not m.sealed and m.latest.level < 7:
        block = store.block(m.latest.obj)
        expected = block.render()
        for sid, eid in block.citations():
            entry = store.records.entry(sid, eid)
            if entry:
                expected += f"\n{eid} {entry.kind}: {entry.text}"
    citations = set(re.findall(rf"{SID_RE}\.\d+", answer))
    cited_text = "\n".join(store.live_block(bid, st).render() for bid in sorted(citations & available))
    judge = ask(
        "Judge correctness, speaker, uncertainty, current versus historical intent, and support against the evidence. Reply with JSON only: "
        '{"right": true|false, "newer_used": true|false|null, "repeat": true|false}. "newer_used": if the '
        "truth replaced an older fact, did the answer use the newer one? \"repeat\": would the user have had "
        "to tell it again?\n\n"
        f"Question: {q['question']}\n\nTruth:\n{expected}\n\nEvidence cited by reader:\n{cited_text}\n\nAnswer:\n{answer}"
    )
    try:
        j = extract_json(judge)
    except ValueError:
        j = {}
    if not isinstance(j, dict):
        j = {}
    supported = citations <= available and (bool(citations) or expected.startswith("No accessible"))
    return {
        "reader_input_tokens": prompt_tokens,
        "supported_citations": supported,
        "levels_opened": trace,
        "blocks_opened": opened,
        "memory_tokens": sum(store.tokenizer().count(x) for x in parts),
        "right": bool(answer.strip()) and supported and j.get("right") is True,
        "newer_used": j.get("newer_used"),
        "repeat": j.get("repeat") is True,
    }


def last_run(store: Store) -> dict:
    runs = sorted(store.p("eval", "runs").glob("*.json")) if store.p("eval", "runs").exists() else []
    if not runs:
        return {}
    return json.loads(runs[-1].read_text(encoding="utf-8"))


def format_run(res: dict) -> str:
    if not res:
        return "No evaluation has run yet."
    if not res.get("questions"):
        return "No questions yet: mem eval draw"
    targets = res.get("targets", res["questions"])
    lines = [f"Evaluation of {res['date']}: {res['found']} of {targets} target blocks reachable."]
    if res["found_by_level"]:
        lines.append("Found by level: " + ", ".join(f"{k}: {v}" for k, v in sorted(res["found_by_level"].items(),
                                                                                    key=lambda x: int(x[0]))))
    if res["lost"]:
        lines.append("Not found: " + ", ".join(res["lost"]))
    if res.get("right_share") is not None:
        lines.append(f"Right answers: {res['right_share']:.0%}. Would repeat: {res['repeat_share']:.0%}."
                     + (f" Newer fact used: {res['newer_used_share']:.0%}." if res.get("newer_used_share") is not None
                        else ""))
    c = res["churn"]
    lines.append(f"Churn: {c['mean']:.1f} blocks moved a night on average, {c['max']} at most, over {c['nights']} nights.")
    return "\n".join(lines)
