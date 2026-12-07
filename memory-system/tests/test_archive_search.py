"""Tests for filtering archive instances before reading their objects."""

import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from memsys import search
from memsys.store import Store


class ArchiveSearchTests(unittest.TestCase):
    def test_archive_filters_reuse_cached_fields_across_store_opens(self):
        with tempfile.TemporaryDirectory(dir=Path.cwd()) as root:
            store = Store.init(root, "bytes4")
            store.cfg["embedding"] = {"backend": "none"}
            sid = "20261122-abcd"
            first, second, third = [f"{sid}.{n}" for n in range(1, 4)]

            def obj(bid, date, area, person, topics):
                return store.objects.put(
                    f"### {date} \u2014 Fixture\nID: {bid}\nKind: fact\nStatus: paused\n"
                    f"Area: {area}\nPeople: {person}\nTopics: {topics}\nBlue quartz.\nSource: {sid} [e001]"
                )

            early = obj(first, "2026-11-02", "work", "Avery, Sam", "music")
            recent = obj(first, "2026-11-20", "study", "Bryn", "cycling")
            work = obj(second, "2026-11-08", "work", "Avery", "music, reading")
            study = obj(third, "2026-11-04", "study", "Bryn", "cycling")
            blocks = [dict(id=bid, obj=h) for bid, h in ((first, early), (second, work), (third, study))]
            store.commit([
                dict(op="wrapup", session=sid, date="2026-11-22", writer="test", reads_from=1,
                     reads_to=1, blocks=blocks),
                *[dict(op="place", level=3, wrapup=2, actor="memory-session", **block) for block in blocks],
                *[{"op": "archive", "id": block["id"], "from": 3, "actor": "user-tool"} for block in blocks],
                dict(op="place", id=first, obj=recent, level=3, recalled=True, wrapup=2, actor="memory-session"),
                {"op": "archive", "id": first, "from": 3, "actor": "user-tool"},
            ])

            index = search.Index(store)
            path = store.p("index", "words.json")
            path.write_text(json.dumps(dict(signature=index.seg.signature, words={})), encoding="utf-8")

            def lookup(filters, expected_reads):
                reopened = Store(root)
                reopened.cfg["embedding"] = {"backend": "none"}
                with patch.object(reopened.objects, "get", wraps=reopened.objects.get) as get:
                    hits, more, info = search.hybrid_search(reopened, 7, "quartz", filters)
                self.assertEqual(get.call_count, expected_reads)
                self.assertFalse(more)
                return [(h.doc.inst.id, h.doc.inst.n, h.doc.inst.obj) for h in hits], info["candidates"]

            self.assertEqual(lookup({"topics": ["missing"]}, 4), ([], 0))
            self.assertEqual(lookup({"topics": ["missing"]}, 0), ([], 0))
            filters = dict(kind="FACT", area="WORK", people=["unknown", "AVERY"], topics=["MUSIC"],
                           since="2026-11-02", until="2026-11-08")
            self.assertEqual(lookup(filters, 2), ([(second, 1, work), (first, 1, early)], 2))

            edited = obj(second, "2026-11-08", "study", "Bryn", "cycling")
            store.commit([dict(op="version", id=second, old=work, new=edited)])
            self.assertEqual(lookup(filters, 2), ([(first, 1, early)], 1))
            self.assertEqual(lookup(filters, 1), ([(first, 1, early)], 1))
