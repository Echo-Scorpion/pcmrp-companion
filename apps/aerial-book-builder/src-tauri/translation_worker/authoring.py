"""Build constrained proposals, with a local model choosing among grounded continuations.

Unconstrained completion of a procedure can introduce new operations. The
decoder here can rank but never extend the vocabulary of a reviewed choice.
"""

from __future__ import annotations

import base64
import json
import re
from pathlib import Path

FORBIDDEN = re.compile(
    r"(?:https?://|<\||<image>|<fake_token_around_image>|<global-img>|<end_of_utterance>)",
    re.I,
)
SENSITIVE = re.compile(
    r"""\b(?:no|not|only|unless|if|never|without|until|after|before|always|shall|must|otherwise|danger|caution|warning|require[ds]?|unsafe|safety|critical|stop|disconnect|bypass|energize|guard|disable|lockout|tagout|ppe)\b|["'“”‘’]""",
    re.I,
)
OPENING = re.compile(
    r"^(?:(?:um+|uh+|okay|ok|please|so|we need to|you need to|would you|could you|go ahead and)[ ,]+)+",
    re.I,
)
ACTIONS = {
    "perform a visual inspection of": (
        "Visually inspect",
        "Take a close look at",
        "Look closely at",
    ),
    "perform an inspection of": ("Inspect", "Check", "Examine"),
    "carry out an inspection of": ("Inspect", "Check", "Examine"),
    "perform a check of": ("Check", "Verify"),
    "take a measurement of": ("Measure",),
    "make use of": ("Use",),
    "verify": ("Check", "Confirm", "Verify"),
    "inspect": ("Inspect", "Examine", "Check"),
    "select": ("Select", "Choose", "Pick"),
    "check": ("Check", "Verify", "Confirm"),
    "write down": ("Write down",),
    "record": ("Record", "Note"),
    "position": ("Position", "Place"),
    "place": ("Place", "Position"),
    "ensure": ("Confirm", "Verify", "Check"),
    "utilize": ("Use",),
}


def clean(value, maximum=1200, blank=False):
    if (
        not isinstance(value, str)
        or len(value) > maximum
        or not value.isprintable()
        or FORBIDDEN.search(value)
    ):
        raise ValueError()
    if not blank and not value.strip():
        raise ValueError()
    return value


def rank(model, prompt, variants, pixels=None):
    approved = list(dict.fromkeys(variants))
    if not approved or len(approved) > 16:
        raise ValueError()
    order = model.rank(prompt, list(approved), pixels)
    if (
        not isinstance(order, list)
        or len(order) != len(approved)
        or set(order) != set(approved)
    ):
        raise ValueError()
    return order


def root_phrase(text):
    short = OPENING.sub("", text.strip()).rstrip(" .")
    if not short or not short[0].isalpha():
        raise ValueError()
    action = short.split(" ", 1)[0]
    if action.isupper() or not action.isalpha():
        raise ValueError()
    variants = (action[0].upper() + action[1:],)
    for prefix, choices in ACTIONS.items():
        if short.lower().startswith(prefix + " "):
            action = short[: len(prefix)]
            variants = choices
            break
    rest = short[len(action) :].strip()
    if not rest or len(rest) < 2:
        raise ValueError()
    # "Check that…" and "Check for…" are not transitive noun phrases.
    if (
        rest.lower().startswith(("that ", "for ", "whether ", "to "))
        and "Inspect" in variants
    ):
        variants = tuple(word for word in variants if word != "Inspect")
    return variants, rest


# Keep the correction list small. A misspelling in an ordinary word is a
# suggestion. Part identifiers, units, acronyms and case-sensitive labels
# must be copied literally, even if they happen to look like a known typo.
SPELLING = {
    "chekc": "check",
    "chcek": "check",
    "insepct": "inspect",
    "inspecct": "inspect",
    "verfiy": "verify",
    "recrod": "record",
    "teh": "the",
    "lable": "label",
    "lables": "labels",
    "braket": "bracket",
    "brakets": "brackets",
    "visable": "visible",
    "allignment": "alignment",
    "aligment": "alignment",
    "measurment": "measurement",
    "measurments": "measurements",
    "recieve": "receive",
    "attatch": "attach",
    "seperate": "separate",
    "documment": "document",
    "corect": "correct",
    "washser": "washer",
    "asssembly": "assembly",
    "postion": "position",
    "refrence": "reference",
    "equiptment": "equipment",
    "quantitiy": "quantity",
}
WORDS = re.compile(r"(?<!\S)([A-Za-z]+)(?=(?:[.,])?(?:\s|$))")
AGREEMENT = re.compile(
    r"\b(that the (?:label|bracket|washer|mark|hole|part|bolt|sheet|pin|nut|edge)(s?)) (is|are)\b",
    re.I,
)


def clean_entry(text):
    if re.search(r"[?!;]|\.(?=\s+\S)", text):
        raise ValueError()

    def spell(match):
        word = match.group()
        if word.islower():
            return SPELLING.get(word, word)
        if match.start() == 0 and word.istitle():
            return SPELLING.get(word.lower(), word).capitalize()
        return word

    def agree(match):
        return match[1] + (" are" if match[2] else " is")

    sentence = WORDS.sub(spell, " ".join(text.split()))
    sentence = re.sub(r"(?<!\S)(the|a|an)(?: \1)+(?= )", r"\1", sentence)
    return AGREEMENT.sub(agree, sentence)


def wording(text, load):
    if SENSITIVE.search(text):
        raise ValueError()
    words, object_text = root_phrase(clean_entry(text))
    options = []
    for prefix in ("", "Please ", "Make sure you ", "Remember to "):
        for verb in words:
            line = (
                prefix
                + (verb[0].lower() + verb[1:] if prefix else verb)
                + " "
                + object_text
                + "."
            )
            if line.casefold() != text.strip().casefold() and len(line) <= 1200:
                options.append(line)
    if len(set(options)) < 3:
        raise ValueError()
    prompt = (
        "Give a concise work instruction with the same meaning as this line. " + text
    )
    result = rank(load(), prompt, options)
    return {"options": result[:3]}


def explanation(key, encoded, load):
    if (
        SENSITIVE.search(key)
        or not isinstance(encoded, str)
        or len(encoded) != 1_048_576
    ):
        raise ValueError()
    pixels = base64.b64decode(encoded, validate=True)
    if len(pixels) != 512 * 512 * 3:
        raise ValueError()
    words, subject = root_phrase(key)
    if len(subject) > 180 or re.search(r"[\d!?;\n]|\.(?:\s|$)", subject):
        raise ValueError()
    if subject.lower().startswith(("that ", "for ", "whether ", "to ")):
        subject = subject.split(" ", 1)[1]
        if not subject.strip():
            raise ValueError()
        return {
            "reason": rank(
                load(),
                "Use the picture to explain this key point. " + key,
                [
                    "A shared example makes this check easier to repeat consistently.",
                    "The picture helps the team spot a difference during this check.",
                    "Comparing the result with the example helps the team notice a mismatch.",
                ],
                pixels,
            )[0]
        }
    options = []
    if words[0] in ("Check", "Inspect", "Verify", "Confirm", "Visually inspect"):
        options.extend(
            (
                f"Comparing {subject} with the photo helps catch a mismatch.",
                f"A clear example helps everyone use the same standard when checking {subject}.",
            )
        )
    if words[0] in ("Position", "Place", "Align", "Fit", "Install", "Orient", "Insert"):
        options.extend(
            (
                f"The position of {subject} is easier to check against the example.",
                f"The example helps each person put {subject} in the same position.",
            )
        )
    if words[0] in ("Select", "Choose", "Use", "Pick"):
        options.append(f"The example helps distinguish {subject} from similar items.")
    options.extend(
        (
            f"The photo gives everyone a common reference for {subject}.",
            f"A visual reference makes differences easier to spot when reviewing {subject}.",
            f"The picture helps the team check {subject} against the example.",
        )
    )
    prompt = (
        "Use the picture and this key point to choose the reason for this step. " + key
    )
    result = rank(load(), prompt, options, pixels)
    return {"reason": result[0]}


QUESTIONS = {
    "expected": (
        "What result should you see for {}?",
        "Which result confirms {}?",
        "Which result matches {}?",
    ),
    "instruction": (
        "What do you do for {}?",
        "Which instruction goes with {}?",
        "Which action belongs to {}?",
    ),
    "warning": (
        "Which warning applies to {}?",
        "Which warning belongs with {}?",
        "Which warning accompanies {}?",
    ),
    "title": (
        "Which step includes this instruction? {}",
        "Which heading matches this instruction? {}",
        "Which step asks you to do this? {}",
    ),
}


def short_answers(step):
    result = {}
    for field in QUESTIONS:
        value = step[field]
        if value.strip() and len(value) <= 96:
            result[field] = value
    return result


def quiz(steps, load):
    if (
        not isinstance(steps, list)
        or not 2 <= len(steps) <= 40
        or len(json.dumps(steps, ensure_ascii=False, separators=(",", ":"))) > 12000
    ):
        raise ValueError()
    facts = {}
    for index, s in enumerate(steps, 1):
        if (
            not isinstance(s, dict)
            or set(s) != {"step", *QUESTIONS}
            or type(s["step"]) is not int
            or s["step"] != index
        ):
            raise ValueError()
        for field in QUESTIONS:
            clean(s[field], blank=field in ("warning", "expected"))
        for answer in short_answers(s).values():
            facts.setdefault(answer.strip().casefold(), answer)
    if len(facts) < 3:
        raise ValueError()

    candidates = []
    for field, templates in QUESTIONS.items():
        for step in steps:
            choices = short_answers(step)
            hint = step["instruction"] if field == "title" else step["title"]
            if field not in choices or not hint.strip() or len(hint) > 240:
                continue
            answer = choices[field]
            if answer.casefold() in hint.casefold():
                continue
            same = {value.strip().casefold() for value in choices.values()}
            others = [
                value
                for k, value in facts.items()
                if k not in same and k not in hint.casefold()
            ]
            if len(others) < 2:
                continue
            # Prefer a fair choice between three instructions, three outcomes,
            # or three warnings instead of giving away the answer by its format.
            peers = {s[field].strip().casefold() for s in steps}
            comparable = [v for v in others if v.strip().casefold() in peers]
            if len(comparable) >= 2:
                others = comparable
            cue = hint.rstrip(" .?!")
            candidates.append(
                (step["step"], answer, others, [t.format(cue) for t in templates])
            )
    if not candidates:
        raise ValueError()
    result = []
    seen = set()
    scorer = load()
    # Prioritize different source steps, then use another facet of an earlier step.
    for index, answer, others, templates in candidates + candidates[:5]:
        unused = [line for line in templates if line.casefold() not in seen]
        if not unused:
            continue
        question = rank(
            scorer, "Choose the clearest question answered by " + answer, unused
        )[0]
        ranked = rank(scorer, question, others[:6])
        correct = (len(result) * 2 + len(answer)) % 3
        options = ranked[:2]
        options.insert(correct, answer)
        seen.add(question.casefold())
        result.append(
            {"step": index, "prompt": question, "choices": options, "correct": correct}
        )
        if len(result) == 5:
            return {"questions": result}
    raise ValueError()


def propose(request, load):
    if not isinstance(request, dict) or not re.fullmatch(
        r"en(?:-[A-Z]{2})?", str(request.get("language", ""))
    ):
        raise ValueError()
    kind = request.get("kind")
    extra = set(request) - {"kind", "language"}
    if kind == "polish" and extra == {"text"}:
        return wording(clean(request["text"]), load)
    if kind == "reason" and extra == {"keyPoints", "rgb"}:
        return explanation(clean(request["keyPoints"]), request["rgb"], load)
    if kind == "quiz" and extra == {"steps"}:
        return quiz(request["steps"], load)
    raise ValueError()


def draft(request, root: Path):
    def load():
        from local_scorer import Scorer

        return Scorer(root / "writer")

    return propose(request, load)
