"""Sealing: only the user can seal a block. It hides the block from every agent and
search but keeps it in the log.

Agents run with the user's own file access, so a sealed block's texts (every version,
and its copies in summaries) are encrypted under a passphrase only the user's tool
asks for. The block's ID and place stay in clear, so the checks still run. The session
record that the block came from is never edited; sealing hides the memory, not the record.
"""

from __future__ import annotations

import base64
import json
import os

from .store import State, Store, StoreError, atomic_bytes


class SealError(RuntimeError):
    pass


def _fernet(passphrase: str, salt: bytes):
    from cryptography.fernet import Fernet
    from cryptography.hazmat.primitives.kdf.scrypt import Scrypt

    kdf = Scrypt(salt=salt, length=32, n=2**15, r=8, p=1)
    return Fernet(base64.urlsafe_b64encode(kdf.derive(passphrase.encode("utf-8"))))


def _path(store: Store):
    return store.p("state", "seal.json")


def is_set_up(store: Store) -> bool:
    return _path(store).exists()


def set_up(store: Store, passphrase: str) -> None:
    if is_set_up(store):
        raise SealError("a sealing passphrase is already set")
    if len(passphrase) < 8:
        raise SealError("use a passphrase of at least 8 characters")
    salt = os.urandom(16)
    f = _fernet(passphrase, salt)
    _path(store).write_text(json.dumps({"salt": base64.b64encode(salt).decode(),
                                        "check": f.encrypt(b"memsys-seal").decode()}), encoding="utf-8")


def unlock(store: Store, passphrase: str):
    if not is_set_up(store):
        raise SealError("no sealing passphrase yet; the first seal sets one")
    data = json.loads(_path(store).read_text(encoding="utf-8"))
    f = _fernet(passphrase, base64.b64decode(data["salt"]))
    try:
        if f.decrypt(data["check"].encode()) != b"memsys-seal":
            raise SealError("wrong passphrase")
    except Exception as e:
        raise SealError("wrong passphrase") from e
    return f


def objects_of(store: Store, bid: str) -> set[str]:
    """Every text this memory has had: placements, versions, and summary copies."""
    out = set()
    for e in store.log.entries():
        if e.get("op") == "night" and e.get("plan"):
            try:
                if bid in store.objects.get(e["plan"]):
                    out.add(e["plan"])
            except StoreError:
                pass
        if e.get("op") == "wrapup":
            out |= {b["obj"] for b in e["blocks"] if b["id"] == bid}
        elif e.get("id") == bid:
            for k in ("obj", "old", "new"):
                if e.get(k):
                    out.add(e[k])
    return out


def seal(store: Store, bid: str, fernet, reason: str = "") -> None:
    _change(store, bid, fernet, "seal", reason)


def unseal(store: Store, bid: str, fernet, reason: str = "") -> None:
    _change(store, bid, fernet, "unseal", reason)


def _change(store: Store, bid: str, cipher, op: str, reason: str) -> None:
    from .checks import is_open

    with store.lock():
        journal = store.seal_pending
        if journal.exists():
            job = json.loads(journal.read_bytes())
            if (job["op"], job["id"]) != (op, bid):
                raise SealError(f"finish {job['op']} {job['id']} first")
            # A killed append may leave an unterminated JSON fragment. Only the
            # journal owner can have appended after the recorded starting point.
            with store.log.path.open("r+b") as f:
                f.seek(job["offset"])
                tail = f.read()
                if tail and not tail.endswith(b"\n"):
                    f.truncate(job["offset"] + tail.rfind(b"\n") + 1)
                    f.flush()
                    os.fsync(f.fileno())
            if store.log.verify():
                raise SealError("log verification failed during sealing recovery")
        else:
            m = store.state().mems.get(bid)
            if m is None or m.latest is None:
                raise SealError(f"{bid} must be placed before it can be {op}ed")
            if m.sealed == (op == "seal"):
                raise SealError(f"{bid} is already {op}ed")
            job = dict(op=op, id=bid, reason=reason, objects=sorted(objects_of(store, bid)),
                       offset=store.log.path.stat().st_size, generation=os.urandom(16).hex())
            atomic_bytes(journal, json.dumps(job).encode())
        for h in job["objects"]:
            if op == "seal":
                store.objects.seal(h, cipher)
            else:
                store.objects.unseal(h, cipher.decrypt)
        m = store.state().mems[bid]
        entries = []
        if m.sealed != (op == "seal"):
            entries.append(dict(op=op, id=bid, actor="user-tool", reason=job["reason"]))
        if op == "unseal":
            if m.latest.level != 7:
                entries.append({"op": "archive", "id": bid, "from": m.latest.level, "actor": "user-tool",
                                "reason": "unsealed: comes back on level 7"})
            blk = store.block(m.latest.obj)
            if is_open(blk):
                new = store.objects.put(blk.with_tag("Status", "paused").render())
                entries.append(dict(op="version", id=bid, inst=m.latest.n, old=m.latest.obj, new=new,
                                    change="pause", actor="program", reason="unsealed onto level 7"))
        if entries:
            store.commit(entries)
        else:
            store.render()
        if op == "seal":
            _seal_night_files(store, bid, cipher)
            _drop_pending_recalls(store, bid)
        with store.lock(index=True):
            atomic_bytes(store.p("index", "generation"), job["generation"].encode())
            index = store.p("index")
            for pattern in ("words.json*", "wordlog.jsonl*", "vectors-*.npz*"):
                for path in index.glob(pattern):
                    path.unlink()
        store._blocks.clear()
        journal.unlink()


def read(store: Store, bid: str, fernet) -> str:
    st = store.state()
    m = st.mems.get(bid)
    if m is None:
        raise SealError(f"no block {bid}")
    return store.objects.read_sealed(m.latest.obj, fernet.decrypt)


def sealed_ids(st: State) -> list[str]:
    return sorted(bid for bid, m in st.mems.items() if m.sealed)


def _seal_night_files(store: Store, bid: str, fernet) -> None:
    """Night plans and refusals may quote a block; encrypt the ones that name it."""
    d = store.p("state", "night")
    if not d.exists():
        return
    for p in d.rglob("*"):
        if p.is_file() and p.suffix in (".json", ".txt", ".md"):
            data = p.read_bytes()
            if bid.encode() in data:
                sealed = p.with_name(p.name + ".sealed")
                atomic_bytes(sealed, fernet.encrypt(data))
                if fernet.decrypt(sealed.read_bytes()) != data:
                    raise SealError("night file verification failed")
                p.unlink()


def _drop_pending_recalls(store: Store, bid: str) -> None:
    d = store.p("state", "pending")
    if not d.exists():
        return
    for p in d.glob("*.json"):
        data = json.loads(p.read_text(encoding="utf-8-sig"))
        if bid in data.get("recalls", {}):
            data["recalls"].pop(bid)
            atomic_bytes(p, json.dumps(data, ensure_ascii=False, indent=1).encode())
