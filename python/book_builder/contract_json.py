"""Strict object decoding shared by the named service contract surfaces."""

import json


def unique_object(pairs):
    result = dict(pairs)
    if len(result) != len(pairs):
        raise ValueError("Duplicate field")
    return result


def read_object(body: bytes):
    value = json.loads(body.decode("utf-8"), object_pairs_hook=unique_object)
    if not isinstance(value, dict):
        raise ValueError("Expected an object")
    return value
