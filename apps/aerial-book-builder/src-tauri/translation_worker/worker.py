"""One approved local language job per invocation. No model discovery or download."""

import json
import os
import re
import sys
from pathlib import Path

MAX_INPUT = 512 * 1024
MAX_AUDIO_INPUT = 1_281_024
MAX_REPLY = 2 * 1024 * 1024
MAX_SENTENCES = 2048
LANGUAGE = re.compile(r"[a-z]{2,3}(?:-[A-Z]{2})?")
TARGETS = frozenset(
    "en pt es ru pl hu ro bg id hi fr de sv nl it vi zh sk ht no uk km ja ar si fil th my".split()
)
CONTROL = re.compile(r"</?s>|<unk>|<pad>|<2[a-zA-Z0-9_]+>|<extra_id_[0-9]+>")


def local_only(event, _args):
    """Refuse network and additional process operations in the Python runtime."""
    if event.startswith(
        (
            "socket.",
            "urllib.",
            "http.",
            "subprocess.",
            "_winapi.CreateProcess",
            "os.system",
            "os.exec",
            "os.spawn",
            "os.startfile",
        )
    ):
        raise PermissionError("Unsupported worker operation")


class SourcePieces:
    """Normalize Marian and Transformers exports without double-adding EOS."""

    def __init__(self, processor, folder):
        config = json.loads((folder / "config.json").read_text(encoding="utf-8"))
        if (
            type(config.get("add_source_eos")) is not bool
            or config.get("add_source_bos", False) is not False
            or config.get("eos_token", "</s>") != "</s>"
        ):
            raise ValueError()
        self.processor = processor
        self.append = not config["add_source_eos"]

    def encode(self, text, out_type):
        words = self.processor.encode(text, out_type=out_type)
        if not words or any(word in {"</s>", "<s>", "<unk>"} for word in words):
            raise ValueError()
        return words + ["</s>"] if self.append else words


def degenerate(output, input_size):
    # In a broken conversion an apparently complete result can contain a
    # repeated phrase many times. Never offer that result for acceptance.
    if len(output) > 5 * input_size + 24:
        return True
    for width in range(1, min(12, len(output) // 4) + 1):
        for start in range(len(output) - width * 4 + 1):
            phrase = output[start : start + width]
            if phrase * 4 == output[start : start + width * 4]:
                return True
    return False


def load_pair(folder):
    import ctranslate2
    import sentencepiece

    if data := os.environ.get("COMPANION_LANGUAGE_DATA"):
        path = Path(data)
        if not path.is_absolute():
            raise ValueError()
        tokenizer = sentencepiece.SentencePieceProcessor(
            model_proto=(path / "spiece.model").read_bytes()
        )
        model = ctranslate2.Translator(
            str(path),
            device="cpu",
            compute_type="int8",
            inter_threads=1,
            intra_threads=4,
        )
        return tokenizer, tokenizer, model

    # Pass tokenizer bytes and a local converted model directory only. The
    # native host holds read locks on the verified runtime and pair files.
    source = sentencepiece.SentencePieceProcessor(
        model_proto=(folder / "source.spm").read_bytes()
    )
    target = sentencepiece.SentencePieceProcessor(
        model_proto=(folder / "target.spm").read_bytes()
    )
    model = ctranslate2.Translator(
        str(folder), device="cpu", inter_threads=1, intra_threads=2
    )
    return SourcePieces(source, folder), target, model


def text_ok(text, limit):
    return (
        isinstance(text, str)
        and bool(text.strip())
        and len(text) <= limit
        and all(c.isprintable() or c in "\n\u00a0\u202f" for c in text)
    )


def translate(request, root, factory):
    if not isinstance(request, dict) or set(request) != {"source", "target", "texts"}:
        raise ValueError()
    source, target, texts = request["source"], request["target"], request["texts"]
    if (
        not LANGUAGE.fullmatch(source)
        or not LANGUAGE.fullmatch(target)
        or source == target
        or not isinstance(texts, list)
        or not 1 <= len(texts) <= MAX_SENTENCES
        or not all(text_ok(text, 1200) for text in texts)
    ):
        raise ValueError()
    extra = bool(os.environ.get("COMPANION_LANGUAGE_DATA"))
    src, dest = source.split("-")[0], target.split("-")[0]
    if extra and (
        src not in TARGETS
        or dest not in TARGETS
        or src == dest
        or any(CONTROL.search(text) for text in texts)
    ):
        raise ValueError()
    encoder, decoder, model = factory(root / "models" / source / target)
    if extra:
        pieces = [
            encoder.encode(f"<2{dest}> {text}", out_type=str) + ["</s>"]
            for text in texts
        ]
    else:
        pieces = [encoder.encode(text, out_type=str) for text in texts]
    if any(not words or len(words) > 510 or "<unk>" in words for words in pieces):
        raise ValueError()
    batches = model.translate_batch(
        pieces,
        beam_size=2 if extra else 4,
        max_batch_size=16 if extra else 8,
        max_input_length=0,
        max_decoding_length=512,
        return_end_token=True,
    )
    if len(batches) != len(texts):
        raise ValueError()
    translated = []
    for batch, words in zip(batches, pieces, strict=True):
        best = batch.hypotheses[0]
        if (
            not best
            or best[-1] != "</s>"
            or any(CONTROL.search(w) for w in best[:-1])
            or degenerate(best[:-1], len(words))
        ):
            raise ValueError()
        result = decoder.decode(best[:-1])
        if extra:
            result = result.replace("\u200b", " ").strip()
        if not text_ok(result, 4800) or CONTROL.search(result):
            raise ValueError()
        translated.append(result)
    return {"translations": translated}


def process(input_stream, output_stream, root, factory):
    try:
        raw = input_stream.read(MAX_AUDIO_INPUT + 1)
        if len(raw) > MAX_AUDIO_INPUT:
            return 1
        request = json.loads(raw.decode("utf-8"))
        if isinstance(request, dict) and "pcm" in request:
            from voice import recognize

            result = recognize(request, root)
        elif isinstance(request, dict) and "kind" in request:
            from authoring import draft

            result = draft(request, root)
        else:
            if len(raw) > MAX_INPUT:
                return 1
            result = translate(request, root, factory)
        encoded = json.dumps(result, ensure_ascii=False).encode("utf-8")
        if len(encoded) > MAX_REPLY:
            return 1
        output_stream.write(encoded)
    except Exception:
        # The parent receives a failure code only, never data or diagnostics.
        return 1
    return 0


if __name__ == "__main__":
    if not getattr(sys, "frozen", False) or len(sys.argv) != 1:
        sys.exit(1)
    sys.addaudithook(local_only)
    sys.exit(
        process(
            sys.stdin.buffer,
            sys.stdout.buffer,
            Path(sys.executable).resolve().parent,
            load_pair,
        )
    )
