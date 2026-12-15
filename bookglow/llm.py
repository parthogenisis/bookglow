"""Step 3: explain the hard words in context.

Backends (pick with BOOKGLOW_BACKEND or --backend):
  ollama   free, runs on your computer      (https://ollama.com, e.g. `ollama pull qwen2.5:7b`)
  gemini   free tier, needs GEMINI_API_KEY  (https://aistudio.google.com/apikey)
  openai   any OpenAI-compatible API: OpenAI, Groq (free tier), OpenRouter, LM Studio...
           needs OPENAI_API_KEY, optional OPENAI_BASE_URL
  wordnet  free & offline dictionary, no context awareness (the fallback)
  auto     first of ollama / gemini / openai that is available, else wordnet
"""
from __future__ import annotations

import json
import os
import re

import httpx

SYSTEM = (
    "You build a reading glossary for a book. For each word you are given, explain the meaning it has "
    "IN THIS PASSAGE (not every dictionary sense), in plain, simple English. Reply with JSON only."
)

USER_TEMPLATE = """PASSAGE:
<<<
{passage}
>>>

CANDIDATE WORDS: {candidates}

ALREADY IN THE GLOSSARY (if a word is used here with one of these meanings, set "reuse_id" to that id):
{known}

Keep only words a typical adult reader might not know, or common words used in an unusual or old-fashioned sense here.
You may add up to 5 other hard words or short phrases from the passage that are missing from the list.

Return exactly this JSON shape:
{{"entries": [{{
  "word": "the word as it appears in the passage",
  "lemma": "dictionary form, lowercase",
  "pos": "noun | verb | adjective | adverb | phrase",
  "meaning": "max 20 words, the sense used in this passage",
  "difficulty": 1-5 (5 = very rare),
  "picturable": true if a photo or drawing would help imagine it (objects, places, animals, plants, clothing, buildings), else false,
  "image_query": "2-4 word image search query if picturable, else empty",
  "reuse_id": "id from the list above, or null"
}}]}}"""


def _parse_json(text: str) -> dict:
    text = text.strip()
    if text.startswith("```"):
        text = re.sub(r"^```[a-zA-Z]*\n?|```$", "", text).strip()
    try:
        return json.loads(text)
    except json.JSONDecodeError:
        m = re.search(r"\{.*\}", text, re.S)
        if not m:
            raise
        return json.loads(m.group(0))


class Backend:
    name = "base"
    model = ""

    def complete(self, system: str, user: str) -> str:
        raise NotImplementedError

    def annotate(self, passage: str, candidates: list[str], known: dict[str, list[dict]]) -> list[dict]:
        user = USER_TEMPLATE.format(
            passage=passage,
            candidates=json.dumps(sorted(set(candidates)), ensure_ascii=False),
            known=json.dumps(known, ensure_ascii=False) if known else "(none)",
        )
        last_err = None
        for _ in range(3):
            try:
                data = _parse_json(self.complete(SYSTEM, user))
                entries = data.get("entries", data if isinstance(data, list) else [])
                return [e for e in entries if isinstance(e, dict) and e.get("word") and e.get("meaning")]
            except (json.JSONDecodeError, httpx.HTTPError, KeyError, ValueError) as e:
                last_err = e
        raise RuntimeError(f"{self.name} failed on a chunk: {last_err}")


class Ollama(Backend):
    name = "ollama"

    def __init__(self, model=None, host=None):
        self.model = model or os.environ.get("OLLAMA_MODEL", "qwen2.5:7b")
        self.host = (host or os.environ.get("OLLAMA_HOST", "http://localhost:11434")).rstrip("/")

    @classmethod
    def available(cls) -> bool:
        try:
            httpx.get(os.environ.get("OLLAMA_HOST", "http://localhost:11434").rstrip("/") + "/api/tags", timeout=1.5)
            return True
        except httpx.HTTPError:
            return False

    def complete(self, system, user):
        r = httpx.post(f"{self.host}/api/chat", timeout=600, json={
            "model": self.model, "stream": False, "format": "json", "options": {"temperature": 0.2},
            "messages": [{"role": "system", "content": system}, {"role": "user", "content": user}],
        })
        r.raise_for_status()
        return r.json()["message"]["content"]


class Gemini(Backend):
    name = "gemini"

    def __init__(self, model=None):
        self.key = os.environ["GEMINI_API_KEY"]
        self.model = model or os.environ.get("GEMINI_MODEL", "gemini-2.5-flash")

    @classmethod
    def available(cls) -> bool:
        return bool(os.environ.get("GEMINI_API_KEY"))

    def complete(self, system, user):
        url = f"https://generativelanguage.googleapis.com/v1beta/models/{self.model}:generateContent"
        r = httpx.post(url, params={"key": self.key}, timeout=300, json={
            "systemInstruction": {"parts": [{"text": system}]},
            "contents": [{"role": "user", "parts": [{"text": user}]}],
            "generationConfig": {"temperature": 0.2, "responseMimeType": "application/json"},
        })
        r.raise_for_status()
        return r.json()["candidates"][0]["content"]["parts"][0]["text"]


class OpenAICompatible(Backend):
    name = "openai"

    def __init__(self, model=None):
        self.key = os.environ.get("OPENAI_API_KEY", "")
        self.base = os.environ.get("OPENAI_BASE_URL", "https://api.openai.com/v1").rstrip("/")
        self.model = model or os.environ.get("OPENAI_MODEL", "gpt-4o-mini")

    @classmethod
    def available(cls) -> bool:
        return bool(os.environ.get("OPENAI_API_KEY"))

    def complete(self, system, user):
        r = httpx.post(f"{self.base}/chat/completions", timeout=300,
                       headers={"Authorization": f"Bearer {self.key}"}, json={
            "model": self.model, "temperature": 0.2, "response_format": {"type": "json_object"},
            "messages": [{"role": "system", "content": system}, {"role": "user", "content": user}],
        })
        r.raise_for_status()
        return r.json()["choices"][0]["message"]["content"]


# Hypernyms that mean "this is a physical thing you could photograph".
_VISUAL_ROOTS = {
    "artifact.n.01", "organism.n.01", "natural_object.n.01", "body_part.n.01", "food.n.02",
    "geological_formation.n.01", "body_of_water.n.01", "structure.n.01", "plant_part.n.01",
    "land.n.04", "celestial_body.n.01", "material.n.01",
}
_POS_NAMES = {"n": "noun", "v": "verb", "a": "adjective", "s": "adjective", "r": "adverb"}


def _clean_def(d: str) -> str:
    d = re.sub(r";\s*-\s*[A-Z][\w.' ]*(?=;|$)", "", d)  # quotation credits: "; - Shakespeare"
    d = re.sub(r"(;\s*)+", "; ", d).strip(" ;")
    return d[:1].upper() + d[1:]


class WordNet(Backend):
    """Offline dictionary. Always works, but picks the most common sense, not the one in context."""
    name = "wordnet"
    model = "wordnet-3.0"

    def annotate(self, passage, candidates, known):
        from nltk.corpus import wordnet as wn

        from .candidates import difficulty, lemma_of, zipf
        out = []
        for word in sorted(set(candidates)):
            lemma, pos = lemma_of(word)
            synsets = wn.synsets(lemma, pos) if pos else wn.synsets(lemma)
            if not synsets:
                continue
            s = synsets[0]
            picturable = s.pos() == "n" and any(
                h.name() in _VISUAL_ROOTS for h in s.closure(lambda x: x.hypernyms()))
            out.append({
                "word": word, "lemma": lemma, "pos": _POS_NAMES.get(s.pos(), "other"),
                "meaning": _clean_def(s.definition()), "difficulty": difficulty(max(zipf(word.lower()), zipf(lemma))),
                "picturable": picturable, "image_query": lemma if picturable else "", "reuse_id": None,
            })
        return out


def get_backend(name: str | None = None, model: str | None = None) -> Backend:
    name = (name or os.environ.get("BOOKGLOW_BACKEND", "auto")).lower()
    if name == "auto":
        for cls in (Ollama, Gemini, OpenAICompatible):
            if cls.available():
                return cls(model)
        return WordNet()
    return {"ollama": Ollama, "gemini": Gemini, "openai": OpenAICompatible}.get(name, lambda m: WordNet())(model)


def lookup(word: str) -> dict | None:
    """Quick offline lookup for a word that is not in the book's glossary."""
    entries = WordNet().annotate("", [word], {})
    return entries[0] if entries else None
