"""在本地安装的 Python 环境中运行，不读取权重。"""

import unittest

import numpy as np

from scripts.pii.worker import decode, predictions


class SyntheticSession:
    def run(self, outputs, feed):
        ids = feed["input_ids"][0]
        if len(ids) > 512 or (ids[0], ids[-1]) != (0, 2):
            raise AssertionError("窗口没有正确保留首尾标记")
        scores = np.zeros((1, len(ids), 3))
        # 两个相邻 token 恰好跨越两个窗口各自保留区间的交界。
        for i, token in enumerate(ids):
            tag = {446: 1, 447: 2}.get(token, 0)
            scores[0, i, tag] = 12
        return [scores]


class GuardTest(unittest.TestCase):
    def test_long_input(self):
        labels = {"0": "O", "1": "B-private_person", "2": "I-private_person"}
        for size in (510, 511, 892, 893, 1840):
            ids = [0, *range(1, size + 1), 2]
            tags = predictions(ids, SyntheticSession(), labels)
            offsets = [(n, n + 1) for n in range(size)]
            text = "🌿" + "文" * (size - 1)
            self.assertEqual(
                decode(text, offsets, tags),
                [{"kind": "person", "start": 446, "end": 448}],
            )

    def test_incomplete(self):
        with self.assertRaises(ValueError):
            decode("甲乙", [(0, 1), (1, 2)], [("O", 1.0)])

    def test_minimum_token_confidence(self):
        tags = [("B-account", 0.99), ("I-account", 0.7), ("B-email", 0.8)]
        spans = decode("甲乙丙", [(0, 1), (1, 2), (2, 3)], tags)
        self.assertEqual(spans, [{"kind": "email", "start": 2, "end": 3}])
