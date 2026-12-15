"""Builds public/dict/*.json from WordNet 3.0 (free license) for the in-browser dictionary.

    pip install nltk wordfreq && python tools/build_dict.py

Each shard (by first two letters, e.g. "ta.json"; see shardOf in public/dictionary.js) is:
  {"w": {lemma: [[pos, definition, example, [synonyms], picturable, hypernym], ...]},   # senses, most common first
   "f": {inflected form: lemma}}                                                     # crept -> creep, sedges -> sedge
"""
import json, re, sys
from collections import defaultdict
from pathlib import Path

import nltk
try:
    nltk.data.find("corpora/wordnet.zip")
except LookupError:
    nltk.download("wordnet", quiet=True)
from nltk.corpus import wordnet as wn
from wordfreq import top_n_list, zipf_frequency

OUT = Path(__file__).resolve().parent.parent / "public" / "dict"
MAX_SENSES = 5
VISUAL = {"artifact.n.01", "organism.n.01", "natural_object.n.01", "body_part.n.01", "food.n.02",
          "geological_formation.n.01", "body_of_water.n.01", "structure.n.01", "plant_part.n.01",
          "land.n.04", "celestial_body.n.01", "material.n.01", "covering.n.02", "vehicle.n.01"}
NOT_VISUAL = {"person.n.01"}  # "proprietor" is a person: a photo of "a person" doesn't help
POS = {"n": "noun", "v": "verb", "a": "adjective", "s": "adjective", "r": "adverb"}
WORD = re.compile(r"^[a-z][a-z'-]*[a-z]$")


def clean(d):
    d = re.sub(r";\s*-\s*[A-Z][\w.' ]*(?=;|$)", "", d)
    d = re.sub(r"(;\s*)+", "; ", d).strip(" ;")
    return d


picture_cache = {}
def picturable(s):
    if s.pos() != "n":
        return 0, ""
    if s.name() not in picture_cache:
        hyper = {h.name() for h in s.closure(lambda x: x.hypernyms())} | {h.name() for h in s.closure(lambda x: x.instance_hypernyms())}
        vis = bool(hyper & VISUAL) and not (hyper & NOT_VISUAL)
        parent = (s.hypernyms() or s.instance_hypernyms() or [None])[0]
        picture_cache[s.name()] = (int(vis), parent.lemmas()[0].name().replace("_", " ") if (vis and parent) else "")
    return picture_cache[s.name()]


shards = defaultdict(lambda: {"w": {}, "f": {}})
def shard(w):
    return re.sub(r"[^a-z]", "_", w[:2])

count = 0
for lemma in sorted({l.replace("_", " ") for l in wn.all_lemma_names()}):
    if not WORD.match(lemma):
        continue
    senses = []
    for s in wn.synsets(lemma)[:MAX_SENSES]:
        vis, parent = picturable(s)
        syns = [l.name().replace("_", " ") for l in s.lemmas() if l.name().lower() != lemma][:4]
        ex = (s.examples() or [""])[0][:120]
        senses.append([POS[s.pos()], clean(s.definition()), ex, syns, vis, parent])
    if senses:
        shards[shard(lemma)]["w"][lemma] = senses
        count += 1

# inflected forms that appear in real text
forms = 0
for w in top_n_list("en", 120000):
    if not WORD.match(w):
        continue
    for pos in ("n", "v", "a", "r"):
        base = wn.morphy(w, pos)
        if base and base != w and WORD.match(base) and base in shards[shard(base)]["w"]:
            shards[shard(w)]["f"][w] = base
            forms += 1
            break

OUT.mkdir(parents=True, exist_ok=True)
for old in OUT.glob("*.json"):
    old.unlink()
total = 0
for letter, data in sorted(shards.items()):
    p = OUT / f"{letter}.json"
    p.write_text(json.dumps(data, ensure_ascii=False, separators=(",", ":")))
    total += p.stat().st_size
print(f"{count} words, {forms} inflected forms, {len(shards)} shards, {total/1e6:.1f} MB", file=sys.stderr)
