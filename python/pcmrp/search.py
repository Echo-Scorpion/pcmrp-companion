"""Shared operator search syntax for captured, desktop and database-backed lists."""

import fnmatch
import re

# Split on an unescaped ampersand. Backslash quotes search operators and itself.
_TOKENS = re.compile(r"\\[&*%_\\]|.", re.DOTALL)


class SearchQuery:
    """All terms must match at least one field. SQL patterns use ESCAPE backslash."""

    def __init__(self, query):
        self.patterns = []
        self._tests = []
        tokens = []
        for token in _TOKENS.findall(query.lower()):
            if token == "&":
                self._add(tokens)
                tokens = []
            else:
                tokens.append(token)
        self._add(tokens)

    def _add(self, tokens):
        while tokens and tokens[-1].isspace():
            tokens.pop()
        first = next((i for i, token in enumerate(tokens) if not token.isspace()), len(tokens))
        tokens = tokens[first:]
        if not tokens:
            return
        leading, trailing = tokens[0] == "*", tokens[-1] == "*"
        # An explicitly trailing star alone makes a prefix search; vice versa for suffix.
        if not (trailing or leading):
            tokens = ["%", *tokens, "%"]
        pieces, sql, glob = [], [], []
        for token in tokens:
            if token in ("*", "%"):
                if not pieces or pieces[-1] != ("many", ""):
                    pieces.append(("many", ""))
                    sql.append("%")
                    glob.append("*")
            elif token == "_":
                pieces.append(("one", ""))
                sql.append("_")
                glob.append("?")
            else:
                literal = token[-1]
                pieces.append(("literal", literal))
                sql.append(("\\" if literal in "%_\\" else "") + literal)
                glob.append({"*": "[*]", "?": "[?]", "[": "[[]"}.get(literal, literal))
        self.patterns.append("".join(sql))
        prefix_any, suffix_any = pieces[0][0] == "many", pieces[-1][0] == "many"
        core = pieces[int(prefix_any) : len(pieces) - int(suffix_any)]
        if all(kind == "literal" for kind, _ in core):
            word = "".join(char for _, char in core)
            if prefix_any and suffix_any:
                self._tests.append(lambda value: word in value)
            elif prefix_any:
                self._tests.append(lambda value: value.endswith(word))
            elif suffix_any:
                self._tests.append(lambda value: value.startswith(word))
            else:
                self._tests.append(lambda value: value == word)
        else:
            self._tests.append(re.compile(fnmatch.translate("".join(glob))).match)

    def may_match_any_term(self, values):
        """Can this field supply even one term, including in a multi-field search?"""
        return any(test(value) for value in (str(v).lower() for v in values) for test in self._tests)

    def matches_lower(self, values):
        """Use pre-normalized row fields. The single-term inventory scan is a hot path."""
        for test in self._tests:
            if len(values) == 3:
                if not (test(values[0]) or test(values[1]) or test(values[2])):
                    return False
            elif not any(map(test, values)):
                return False
        return True

    def matches(self, *fields):
        if not self._tests:
            return True
        return self.matches_lower(tuple(str(field).lower() for field in fields if field is not None))
