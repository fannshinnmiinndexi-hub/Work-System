"""Regression coverage for pagination in retrieval evaluations."""

import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from memsys import config, evaluate, search
from memsys.store import Store


class EvaluationSearchTests(unittest.TestCase):
    def test_find_ranks_once_with_the_original_five_page_limit(self):
        with tempfile.TemporaryDirectory(dir=Path.cwd()) as root:
            store = Store.init(root, "bytes4")
            store.cfg["embedding"] = {"backend": "none"}
            sid = "20261122-abcd"
            blocks = []
            for number in range(1, 7):
                bid = f"{sid}.{number}"
                obj = store.objects.put(
                    f"### 2026-11-22 \u2014 Fixture\nID: {bid}\nKind: fact\nStatus: current\n"
                    f"Area: work\nBlue quartz.\nSource: {sid} [e001]"
                )
                blocks.append(dict(id=bid, obj=obj))
            store.commit([
                dict(op="wrapup", session=sid, date="2026-11-22", writer="test", reads_from=1,
                     reads_to=1, blocks=blocks),
                *[dict(op="place", level=3, wrapup=2, actor="memory-session", **block) for block in blocks],
                *[dict(op="move", id=block["id"], **{"from": 3, "to": 4}) for block in blocks],
            ])
            state = store.state()
            index = search.Index(store)
            cases = [
                (6, "quartz", dict(found=4, level=4, rank=1, page=1)),
                (2, "quartz", dict(found=None, level=4, rank=5, page=5)),
                (1, "quartz", dict(found=None, level=4, rank=None)),
                (6, "unmatched", dict(found=None, level=4, rank=None)),
            ]
            with patch.dict(config.SEARCH_BUDGET, {4: 1}):
                for number, query, expected in cases:
                    with (
                        self.subTest(number=number, query=query),
                        patch.object(search, "bm25", wraps=search.bm25) as rank,
                    ):
                        result = evaluate.find(store, state, f"{sid}.{number}", query, index)
                        self.assertEqual(result, expected)
                        rank.assert_called_once()
