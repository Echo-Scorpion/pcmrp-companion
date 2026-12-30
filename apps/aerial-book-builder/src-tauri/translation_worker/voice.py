"""Offline timestamps from one up-to-30 second mono 16 kHz PCM16 recording."""

import base64
import math
import re
from pathlib import Path

MAX_SAMPLES = 480000
FIRST_TIME = 50364
LAST_TIME = FIRST_TIME + 1500
LANGUAGE = re.compile(r"[a-z]{2,3}(?:-[A-Z]{2})?")


def language_token(value, vocabulary):
    if not isinstance(value, str) or not LANGUAGE.fullmatch(value):
        raise ValueError()
    return vocabulary.index(f"<|{value.split('-', 1)[0]}|>")


def word_bytes():
    # In the tokenizer byte alphabet, code points outside the visible Latin
    # intervals are assigned starting at U+0100 in ascending byte order.
    visible = {
        b for b in range(256) if 33 <= b <= 126 or 161 <= b <= 172 or 174 <= b <= 255
    }
    table = {chr(b): b for b in visible}
    for index, b in enumerate(sorted(set(range(256)) - visible)):
        table[chr(256 + index)] = b
    return table


BYTES = word_bytes()


def decode(ids, vocabulary):
    pieces = []
    for i in ids:
        if not 0 <= i < min(len(vocabulary), 50257):
            raise ValueError()
        pieces.append(vocabulary[i])
    try:
        raw = bytes(BYTES[c] for word in pieces for c in word)
    except KeyError as exc:
        raise ValueError() from exc
    value = raw.decode("utf-8").strip(" ")
    if not 0 < len(value) <= 1200 or not value.isprintable():
        raise ValueError()
    for size in range(1, min(12, len(ids) // 4) + 1):
        for start in range(len(ids) - 4 * size + 1):
            if ids[start : start + size] * 4 == ids[start : start + size * 4]:
                raise ValueError()
    return value


def timeline(ids, vocabulary, duration_ms):
    """Require complete opening and closing tokens. Never infer missing text."""
    if not 1 <= duration_ms <= 30000 or not 3 <= len(ids) < 420:
        raise ValueError()
    steps = []
    start = None
    pending = []
    for token in ids:
        if type(token) is not int or token < 0 or token > LAST_TIME:
            raise ValueError()
        if token < FIRST_TIME:
            if start is None:
                raise ValueError()
            pending.append(token)
            continue
        at = (token - FIRST_TIME) * 20
        if start is None:
            if at >= duration_ms or (steps and at < steps[-1]["endMs"]):
                raise ValueError()
            start = at
            continue
        # The decoder predicts time in 20 ms ticks over a silence-padded input.
        # A final end just beyond the actual recording may be clipped to its end.
        if not pending or at <= start or at > duration_ms + 1300:
            raise ValueError()
        steps.append(
            {
                "startMs": start,
                "endMs": min(duration_ms, at),
                "text": decode(pending, vocabulary),
            }
        )
        start = None
        pending = []
    if pending or start is not None or not 1 <= len(steps) <= 40:
        raise ValueError()
    return steps


def features(samples):
    """Whisper's 80 area-weighted Slaney bands at a 10 ms hop, for one 30 s window."""
    import numpy as np

    if (
        samples.ndim != 1
        or not 1 <= samples.size <= 480000
        or not np.isfinite(samples).all()
    ):
        raise ValueError()
    audio = np.zeros(480000, dtype=np.float32)
    audio[: samples.size] = samples
    frames = np.lib.stride_tricks.sliding_window_view(
        np.pad(audio, 200, mode="reflect"), 400
    )[:-1:160]
    spectrum = np.fft.rfft(frames * np.hanning(401)[:400].astype(np.float32), axis=1)
    power = np.square(np.abs(spectrum), dtype=np.float32)
    # Slaney spacing is linear through 1 kHz and logarithmic above 1 kHz.
    scale = 27.0 / np.log(6.4)
    steps = np.linspace(0, 15 + scale * np.log(8), 82)
    edges = 1000 * np.where(steps < 15, steps / 15, np.exp((steps - 15) / scale))
    hz = np.arange(201, dtype=np.float64) * 40
    rise = (hz - edges[:-2, None]) / np.diff(edges)[:-1, None]
    fall = (edges[2:, None] - hz) / np.diff(edges)[1:, None]
    weights = (
        np.clip(np.minimum(rise, fall), 0, 1) * (2 / (edges[2:] - edges[:-2]))[:, None]
    )
    energies = weights.astype(np.float32) @ power.T
    db = np.log10(np.maximum(energies, 1e-10))
    normalized = (np.clip(db, db.max() - 8, None) + 4) / 4
    return np.ascontiguousarray(normalized[None, :, :], dtype=np.float32)


def transcribe(folder: Path, pcm: bytes, language: str):
    import numpy as np
    import ctranslate2

    audio = np.frombuffer(pcm, dtype="<i2").astype(np.float32) / 32768
    if float(np.max(np.abs(audio))) < 0.006:
        return []
    vocabulary = (folder / "vocabulary.txt").read_text(encoding="utf-8").splitlines()
    if (
        len(vocabulary) != LAST_TIME + 1
        or vocabulary[FIRST_TIME] != "<|0.00|>"
        or vocabulary[LAST_TIME] != "<|30.00|>"
        or vocabulary[50257] != "<|endoftext|>"
    ):
        raise ValueError()
    prompt = [
        vocabulary.index("<|startoftranscript|>"),
        language_token(language, vocabulary),
        vocabulary.index("<|transcribe|>"),
    ]
    engine = ctranslate2.models.Whisper(
        str(folder), device="cpu", compute_type="int8", inter_threads=1, intra_threads=2
    )
    matrix = features(audio)
    answer = engine.generate(
        ctranslate2.StorageView.from_array(matrix),
        [prompt],
        beam_size=3,
        max_length=420,
        return_scores=True,
        return_no_speech_prob=True,
    )[0]
    score = answer.scores[0]
    if not math.isfinite(score) or not math.isfinite(answer.no_speech_prob):
        raise ValueError()
    if score < -1.0 or answer.no_speech_prob > 0.6:
        raise ValueError()
    return timeline(answer.sequences_ids[0], vocabulary, len(pcm) // 32)


def recognize(request, root, engine=transcribe):
    if not isinstance(request, dict) or set(request) != {"pcm", "language"}:
        raise ValueError()
    language = request["language"]
    if not isinstance(language, str) or not LANGUAGE.fullmatch(language):
        raise ValueError()
    encoded = request["pcm"]
    if not isinstance(encoded, str) or not 1 <= len(encoded) <= 1280000:
        raise ValueError()
    data = base64.b64decode(encoded, validate=True)
    if len(data) % 2 or not 8000 <= len(data) <= MAX_SAMPLES * 2:
        raise ValueError()
    return {"segments": engine(root / "voice", data, language)}
