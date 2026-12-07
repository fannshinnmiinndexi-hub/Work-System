"""Generate a disposable Dreaming store for bench-dreaming.cjs; never uses the user's memory."""
import datetime as dt
import json
import sys
from pathlib import Path

root = Path(sys.argv[1]).resolve()
sys.path.insert(0, str(root))

from memsys.store import Store

Store.init(root / "store", "bytes4")
dreams = root / "dreams"
dreams.mkdir()
with (dreams / "log.jsonl").open("w", encoding="utf-8") as log:
    for i in range(int(sys.argv[2])):
        date = (dt.date(2025, 1, 1) + dt.timedelta(days=i)).isoformat()
        (dreams / f"{date}.md").write_text(f"A synthetic dream for {date}. Nothing personal.", encoding="utf-8")
        log.write(json.dumps(dict(op="dream", key=date, date=date, tokens=11)) + "\n")
