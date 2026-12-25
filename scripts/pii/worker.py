"""AstrLink Guard 的离线 CPU 进程。输入每行一批文本，输出仅含类别和 UTF-16 区间。"""

import hashlib
import json
from pathlib import Path
import sys

import numpy as np
import onnxruntime as ort
from tokenizers import Tokenizer

WINDOW, OVERLAP = 510, 128  # 两个位置保留给 <s> 和 </s>
MIN_SCORE = 0.8
KINDS = {
    "private_person": "person",
    "phone": "phone",
    "email": "email",
    "private_address": "address",
    "account": "account",
    "payment_card": "secret",
    "common_secret": "secret",
    "ip_address": "url",
    "url": "url",
    "private_date": "date",
}


def load(root):
    model = json.loads(Path(__file__).with_name("model.json").read_bytes())
    folder = root / model["revision"]
    for name, expected in model["files"].items():
        with (folder / name).open("rb") as source:
            if hashlib.file_digest(source, "sha256").hexdigest() != expected:
                raise ValueError("模型文件校验失败")
    folder /= "int8"
    labels = json.loads((folder / "config.json").read_bytes())["id2label"]
    tokenizer = Tokenizer.from_file(str(folder / "tokenizer.json"))
    tokenizer.no_truncation()
    tokenizer.encode_special_tokens = True
    options = ort.SessionOptions()
    options.intra_op_num_threads = 2
    session = ort.InferenceSession(
        str(folder / "model_int8.onnx"), options, providers=["CPUExecutionProvider"]
    )
    return tokenizer, session, labels


def predictions(ids, session, labels):
    # 重叠处只取更靠近窗口中心的一次预测，先拼回完整序列，再解码跨窗实体。
    for start in range(0, len(ids) - 2, WINDOW - OVERLAP):
        end = min(start + WINDOW, len(ids) - 2)
        tokens = np.array([[ids[0], *ids[start + 1 : end + 1], ids[-1]]], dtype=np.int64)
        feed = {
            "input_ids": tokens,
            "attention_mask": np.ones_like(tokens),
            "token_type_ids": np.zeros_like(tokens),
        }
        logits = session.run(["logits"], feed)[0]
        if logits.shape != (*tokens.shape, len(labels)) or not np.isfinite(logits).all():
            raise ValueError("模型输出不完整")
        last = end == len(ids) - 2
        left = 0 if start == 0 else OVERLAP // 2
        right = end - start if last else WINDOW - OVERLAP // 2
        scores = logits[0, left + 1 : right + 1]
        confidence = 1 / np.exp(scores - scores.max(axis=1, keepdims=True)).sum(axis=1)
        for index, score in zip(scores.argmax(axis=1), confidence, strict=True):
            yield labels[str(index)], float(score)
        if last:
            break


def decode(text, offsets, tags):
    utf16 = [0]
    for char in text:
        utf16.append(utf16[-1] + (2 if ord(char) > 0xFFFF else 1))
    entities = []
    current = None
    for (start, end), (label, score) in zip(offsets, tags, strict=True):
        if start == end:
            continue
        tag, _, entity = label.partition("-")
        if tag == "O":
            current = None
        elif tag == "B" or current is None or current["entity"] != entity:
            current = dict(entity=entity, start=start, end=end, score=score)
            entities.append(current)
        else:
            current["end"] = end
            current["score"] = min(score, current["score"])
    return [
        dict(kind=KINDS[item["entity"]], start=utf16[item["start"]], end=utf16[item["end"]])
        for item in entities if item["score"] >= MIN_SCORE
    ]


def detect(text, tokenizer, session, labels):
    if not text.strip():
        return []
    encoding = tokenizer.encode(text)
    ids = encoding.ids
    if len(ids) <= 2 or encoding.overflowing:
        raise ValueError("分词结果不完整")
    return decode(text, encoding.offsets[1:-1], predictions(ids, session, labels))


def main():
    try:
        ort.disable_telemetry_events()
        model = load(Path(sys.argv[1]))
    except Exception:
        return 2
    try:
        for line in sys.stdin.buffer:
            result = [detect(text, *model) for text in json.loads(line)]
            del line
            print(json.dumps(result, separators=(",", ":")), flush=True)
    except Exception:
        # 不让异常栈和输入片段进入诊断信息。
        return 3
    return 0


if __name__ == "__main__":
    sys.exit(main())
