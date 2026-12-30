"""Rank the authorized text of a Kanban release before choosing a page.

The service owns paging, so sending cards to a desktop and filtering one page
there would miss matches. Never try to correct an ID, code or part number.
"""

from functools import lru_cache
from itertools import chain, islice
from unicodedata import normalize


def _fold(text):
    return normalize("NFC", (text or "").casefold())


def _similar(token, word):
    """Skills' adjacent-swap distance, bounded to the useful prefix and edit band."""
    length = len(token)
    limit = 1 if length <= 5 else 2 if length <= 9 else 3
    width = min(length + limit, len(word))
    if width < length - limit:
        return False
    last = prior = list(range(width + 1))
    for i, char in enumerate(token, 1):
        row = [limit + 1] * (width + 1)
        row[0] = i
        for j in range(max(1, i - limit), min(width, i + limit) + 1):
            row[j] = min(last[j] + 1, row[j - 1] + 1, last[j - 1] + (char != word[j - 1]))
            if i > 1 and j > 1 and char == word[j - 2] and token[i - 2] == word[j - 1]:
                row[j] = min(row[j], prior[j - 2] + 1)
        if min(row) > limit:
            return False
        prior, last = last, row
    return min(last[length - limit :]) <= limit


def _matcher(query):
    if not query:
        return lambda *_: 0
    phrase = _fold(query)
    terms = phrase.split()
    # Repeated descriptions, purposes and names are common. Do not keep these
    # caches (or any employee names) across searches, users or instances.
    similar = lru_cache(maxsize=4096)(_similar)

    @lru_cache(maxsize=512)
    def rank(text, identifiers=()):
        fields = tuple(map(_fold, text + identifiers))
        if any(phrase in field for field in fields):
            return 0
        candidates = None
        for term in terms:
            if any(term in field for field in fields):
                continue
            if len(term) < 3 or not term.isalpha():
                return None
            if candidates is None:
                words = (word.strip(".,:;!?()[]{}") for field in fields[: len(text)] for word in field.split())
                candidates = [word for word in words if word.isalpha()]
            if not any(similar(term, word) for word in candidates):
                return None
        # All words appear but a name is not contiguous, or spelling differed.
        if not identifiers or candidates is not None:
            return 1
        return 0

    return rank


def matching_page(rows, options, offset):
    """Use signed scope and sort order, preferring literal descriptions unless explicitly sorted."""
    part = _matcher(options.part_description)
    creator = _matcher(options.created_by)
    stop = offset + options.per_page + 1
    buckets = ([], [])
    total = 0
    exact_creator = not options.created_by
    for row in rows:
        maker = creator((row["created_by"],))
        if maker is None or (exact_creator and maker):
            continue
        if not exact_creator and maker == 0:
            # A literal creator match anywhere in scope excludes the near names,
            # including matches encountered on earlier pages.
            exact_creator = True
            buckets = ([], [])
            total = 0
        match = part((row.get("description"), row.get("used_for")), (row.get("part_number"), row.get("item_code")))
        if match is not None:
            total += 1
            bucket = buckets[0 if options.sort else match]
            if len(bucket) < stop:
                bucket.append(row["card_id"])
    return list(islice(chain(*buckets), offset, stop)), total
