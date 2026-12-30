"""Score complete, approved replies on CPU. Never decode free-form model text."""

from __future__ import annotations

from pathlib import Path

import numpy as np
import onnxruntime as ort
from tokenizers import Tokenizer


class Scorer:
    def __init__(self, root: Path):
        self.root = root
        self.options = ort.SessionOptions()
        self.options.intra_op_num_threads = 1
        self.options.inter_op_num_threads = 1
        self.options.log_severity_level = 3
        self.options.enable_cpu_mem_arena = False
        self.options.enable_mem_pattern = False
        self.tokenizer = Tokenizer.from_file(str(root / "tokenizer.json")).compile()
        self.embed = self._session("embed_tokens")
        self.decoder = self._session("decoder_model_merged")
        self.inputs = [i.name for i in self.decoder.get_inputs()[3:]]

    def _session(self, name: str):
        return ort.InferenceSession(
            str(self.root / "onnx" / (name + "_quantized.onnx")),
            sess_options=self.options,
            providers=["CPUExecutionProvider"],
        )

    def _picture(self, pixels):
        rgb = np.frombuffer(pixels, dtype=np.uint8).reshape(512, 512, 3)
        data = rgb.transpose(2, 0, 1).astype(np.float32) / 127.5 - 1.0
        result = self._session("vision_encoder").run(
            None,
            {
                "pixel_values": data[None, None],
                "pixel_attention_mask": np.ones((1, 1, 512, 512), dtype=bool),
            },
        )[0][0]
        if result.shape != (64, 576) or not np.isfinite(result).all():
            raise ValueError()
        return result

    def _decode(self, ids, before, history, pixels=None):
        embedded = self.embed.run(
            None, {"input_ids": np.asarray([ids], dtype=np.int64)}
        )[0]
        if pixels is not None:
            mask = np.asarray(ids) == self.tokenizer.token_to_id("<image>")
            if mask.sum() != 64:
                raise ValueError()
            embedded[0, mask] = self._picture(pixels)
        total = before + len(ids)
        data = {
            "inputs_embeds": embedded,
            "position_ids": np.arange(before, total, dtype=np.int64)[None],
            "attention_mask": np.ones((1, total), dtype=np.int64),
            **dict(zip(self.inputs, history, strict=True)),
        }
        logits, *past = self.decoder.run(None, data)
        return logits[0], past

    @staticmethod
    def _probability(logits, ids):
        # Log softmax without keeping an additional matrix of every vocabulary score.
        relative = logits - logits.max(axis=1, keepdims=True)
        total = relative[np.arange(len(ids)), ids].sum(dtype=np.float64)
        total -= np.log(
            np.exp(relative, out=relative).sum(axis=1, dtype=np.float64)
        ).sum()
        if not np.isfinite(total):
            raise ValueError()
        return total

    def rank(self, prompt, candidates, pixels=None):
        prefix = "<|im_start|>User:"
        if pixels is not None:
            prefix += (
                "<fake_token_around_image><global-img>"
                + "<image>" * 64
                + "<fake_token_around_image>"
            )
        else:
            prefix += " "
        ids = self.tokenizer.encode(
            prefix + prompt + "<end_of_utterance>\nAssistant:"
        ).ids
        if not 0 < len(ids) <= 384 or not 0 < len(candidates) <= 16:
            raise ValueError()
        history = [np.zeros((1, 3, 0, 64), dtype=np.float32)] * len(self.inputs)
        prefill, past = self._decode(ids, 0, history, pixels)
        first = prefill[-1:].copy()
        del prefill

        def score(text):
            # Bound the work per option. Long shared objects remain verbatim.
            tokens = self.tokenizer.encode(" " + text).ids[:48]
            if not tokens:
                raise ValueError()
            result = self._probability(first, tokens[:1])
            if len(tokens) > 1:
                rest, _ = self._decode(tokens[:-1], len(ids), past)
                result += self._probability(rest, tokens[1:])
            return result / len(tokens)

        return sorted(candidates, key=score, reverse=True)
