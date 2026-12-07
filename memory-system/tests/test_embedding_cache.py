"""Tests for reusing vectors only with compatible embedding assets and settings."""

import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from memsys import embed, search
from memsys.store import Store


class EmbeddingCacheTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory(dir=Path.cwd())
        self.addCleanup(tmp.cleanup)
        self.addCleanup(embed.set_embedder, None)
        self.root = Path(tmp.name)
        self.model = self.root / "model"
        self.model.mkdir()
        (self.model / "model.onnx").write_bytes(b"old weights")
        (self.model / "tokenizer.json").write_text("{}", encoding="utf-8")
        self.cfg = {"embedding": {"backend": "onnx", "path": str(self.model)}}

    def test_files_and_settings_invalidate_loaded_models(self):
        with patch.object(embed, "OnnxEmbedder", side_effect=embed.Embedder) as load:
            original = embed.get_embedder(self.cfg)
            self.assertIs(embed.get_embedder(self.cfg), original)
            load.assert_called_once()

            for setting, value in (("pooling", "cls"), ("max_length", 256),
                                   ("query_prefix", "query: "), ("passage_prefix", "passage: ")):
                with self.subTest(setting=setting):
                    cfg = {"embedding": dict(self.cfg["embedding"], **{setting: value})}
                    self.assertNotEqual(embed.get_embedder(cfg).cache_key, original.cache_key)

            model = self.model / "model.onnx"
            previous = model.stat()
            replacement = self.model / "replacement"
            replacement.write_bytes(b"new weights")
            os.utime(replacement, ns=(previous.st_atime_ns, previous.st_mtime_ns))
            replacement.replace(model)
            changed_model = embed.get_embedder(self.cfg)
            self.assertNotEqual(changed_model.cache_key, original.cache_key)

            (self.model / "tokenizer.json").write_text('{"changed":true}', encoding="utf-8")
            changed_tokenizer = embed.get_embedder(self.cfg)
            self.assertNotEqual(changed_tokenizer.cache_key, changed_model.cache_key)

            (self.model / "external-weights").write_bytes(b"external tensor data")
            self.assertNotEqual(embed.get_embedder(self.cfg).cache_key, changed_tokenizer.cache_key)

    def test_file_change_during_load_requires_retry(self):
        def changing_model(cfg):
            (self.model / "tokenizer.json").write_text('{"changed":true}', encoding="utf-8")
            return embed.Embedder(cfg)

        with patch.object(embed, "OnnxEmbedder", side_effect=changing_model):
            with self.assertRaisesRegex(embed.EmbedError, "changed while loading"):
                embed.get_embedder(self.cfg)
        with patch.object(embed, "OnnxEmbedder", side_effect=embed.Embedder):
            self.assertIsNotNone(embed.get_embedder(self.cfg).cache_key)

    @unittest.skipIf(search.np is None, "requires the numpy package")
    def test_index_reuses_matching_vectors_and_ignores_name_only_cache(self):
        store = Store.init(self.root / "store", "bytes4")
        store.cfg["embedding"] = self.cfg["embedding"].copy()
        store.p("index", "vectors-onnx-model-model-onnx.npz").write_text("legacy cache", encoding="utf-8")

        with patch.object(embed, "OnnxEmbedder", side_effect=embed.Embedder):
            original = search.Index(store)
            self.assertEqual(original.vecs, {})
            original.vecs["object"] = search.np.array([1.0, 0.0])
            original.save(keep={"object"})
            embed.set_embedder(None)

            same_config = search.Index(store)
            self.assertEqual(same_config._vec_path, original._vec_path)
            search.np.testing.assert_array_equal(same_config.vecs["object"], [1.0, 0.0])

            store.cfg["embedding"]["max_length"] = 256
            changed_config = search.Index(store)
            self.assertNotEqual(changed_config._vec_path, original._vec_path)
            self.assertEqual(changed_config.vecs, {})

    def test_remote_model_has_no_persistent_cache_key(self):
        cfg = {"embedding": {"backend": "sentence-transformers", "path": "test/remote-model"}}
        with patch.object(embed, "STEmbedder", side_effect=embed.Embedder):
            self.assertIsNone(embed.get_embedder(cfg).cache_key)
