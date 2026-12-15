"""Step 2: cheaply pick out words that are probably hard, before any LLM is involved."""
from __future__ import annotations

import os
from functools import lru_cache

from wordfreq import zipf_frequency

from .extract import Word

# Common words that older books often use in a different sense. Always sent to the LLM.
OLD_SENSES = {
    "gay", "awful", "nice", "silly", "presently", "anon", "ere", "nay", "thee", "thou", "thy", "thine",
    "hath", "doth", "art", "wherefore", "whence", "hither", "thither", "countenance", "intercourse",
    "ejaculate", "ejaculated", "fancy", "quit", "want", "mean", "sensible", "naughty", "egregious",
    "brave", "cunning", "fond", "condescension", "condescending", "pretty", "spinster", "closet",
    "physic", "humour", "humor", "tolerable", "office", "parts", "interest", "engaged", "wit",
}


def ensure_wordnet() -> None:
    """Download the free WordNet dictionary on first use (about 10 MB)."""
    import nltk
    try:
        nltk.data.find("corpora/wordnet.zip")
    except LookupError:
        try:
            nltk.data.find("corpora/wordnet")
        except LookupError:
            nltk.download("wordnet", quiet=True)


@lru_cache(maxsize=100_000)
def lemma_of(word: str) -> tuple[str, str | None]:
    """Base form and WordNet part of speech: 'crept' -> ('creep', 'v')."""
    from nltk.corpus import wordnet as wn
    w = word.lower().replace("’", "'")
    for pos in ("n", "v", "a", "r"):
        base = wn.morphy(w, pos)
        if base:
            return base, pos
    return w, None


@lru_cache(maxsize=100_000)
def zipf(word: str) -> float:
    return zipf_frequency(word, "en")


def difficulty(z: float) -> int:
    """1 (easy) .. 5 (rare), from how often the word appears in everyday English."""
    if z < 2.5:
        return 5
    if z < 3.0:
        return 4
    if z < 3.5:
        return 3
    if z < 4.0:
        return 2
    return 1


def find_candidates(words: list[Word], threshold: float | None = None) -> list[int]:
    """Indexes into `words` worth asking the LLM about."""
    threshold = threshold if threshold is not None else float(os.environ.get("BOOKGLOW_THRESHOLD", 3.6))
    picked = []
    for i, w in enumerate(words):
        core = w.core
        if len(core) < 3 or any(c.isdigit() for c in core):
            continue
        lemma, pos = lemma_of(core)
        lw = core.lower()
        if lw in OLD_SENSES or lemma in OLD_SENSES:
            picked.append(i)
            continue
        if core[0].isupper() and (not w.sent_start or pos is None):
            continue  # most likely a name: "Usher", "London"
        z = max(zipf(lw), zipf(lemma))
        if z >= threshold:
            continue
        if z == 0 and pos is None:
            continue  # not a known English word: junk, OCR noise or foreign text
        picked.append(i)
    return picked
