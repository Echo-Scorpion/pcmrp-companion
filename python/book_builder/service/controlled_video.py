"""Validate finalized video metadata with small random reads, skipping frame payloads."""

from collections.abc import Callable
from dataclasses import dataclass
from functools import lru_cache

from .controlled_values import CHUNK_BYTES
from .sop_video import video_duration


@dataclass(frozen=True, slots=True, eq=False)
class _Window:
    read: Callable[[int, int], bytes]
    start: int
    stop: int

    def __len__(self):
        return self.stop - self.start

    def __getitem__(self, item):
        if isinstance(item, slice):
            start, stop, _ = item.indices(len(self))
            return _Window(self.read, self.start + start, self.start + max(start, stop))
        if not 0 <= item < len(self):
            raise IndexError
        return self.read(self.start + item, 1)[0]

    def __bytes__(self):
        if len(self) > 32:
            raise ValueError
        return self.read(self.start, len(self))

    def __eq__(self, other):
        return isinstance(other, bytes) and len(self) == len(other) and bytes(self) == other


def validate_video(file, get_part):
    @lru_cache(maxsize=4)
    def part(position):
        return get_part(position)

    def read(start, size):
        position, skip = divmod(start, CHUNK_BYTES)
        data = part(position * CHUNK_BYTES)[skip : skip + size]
        if len(data) < size:
            data += part((position + 1) * CHUNK_BYTES)[: size - len(data)]
        if len(data) != size:
            raise ValueError
        return data

    try:
        video_duration(file.media_type, _Window(read, 0, file.byte_length))
    finally:
        part.cache_clear()
    return 1
