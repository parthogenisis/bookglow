"""PDF -> .rbook converter.

    python -m bookglow.convert book.pdf                 # writes book.rbook
    python -m bookglow.convert book.pdf --backend ollama --model qwen2.5:7b --no-images

.rbook is a zip:
    manifest.json   title, author, page count, which model wrote the glossary
    pages.json      per page: size, image path, words [x0,y0,x1,y1,text,senseKey|null] (coords 0..1000)
    glossary.json   senseKey -> {lemma, pos, meaning, difficulty, picturable, image, count}
    pages/0001.jpg  page images
    images/*.jpg    pictures for glossary entries
"""
from __future__ import annotations

import argparse
import json
import re
import sys
import time
import zipfile
from pathlib import Path

import httpx

from . import __version__
from .candidates import ensure_wordnet, find_candidates, lemma_of
from .extract import Extracted, extract
from .images import fetch_image
from .llm import Backend, get_backend

CHUNK_WORDS = 1200


def _chunks(ex: Extracted, size: int = CHUNK_WORDS):
    """Yield (start, end) word-index ranges that end on sentence boundaries."""
    start = 0
    n = len(ex.words)
    while start < n:
        end = min(start + size, n)
        while end < n and ex.words[end].sent == ex.words[end - 1].sent:
            end += 1
            if end - start > size * 2:  # a runaway "sentence" (tables, verse without stops)
                break
        yield start, end
        start = end


def _norm(s: str) -> str:
    return s.lower().replace("’", "'").strip(" .,;:!?\"'()[]")


def _assign(ex: Extracted, start: int, end: int, entry_word: str, entry_lemma: str, key: str) -> int:
    """Attach `key` to every matching word (or multi-word phrase) in the range. Returns matches."""
    parts = [_norm(p) for p in entry_word.split()]
    hits = 0
    if len(parts) > 1:
        for i in range(start, end - len(parts) + 1):
            if all(_norm(ex.words[i + j].core) == parts[j] for j in range(len(parts))):
                for j in range(len(parts)):
                    ex.words[i + j].sense = key
                hits += 1
        return hits
    target, lemma = parts[0] if parts else "", _norm(entry_lemma)
    for i in range(start, end):
        w = ex.words[i]
        core = _norm(w.core)
        if core and (core == target or (lemma and lemma_of(w.core)[0] == lemma)):
            w.sense = key
            hits += 1
    return hits


def _slug(s: str) -> str:
    return re.sub(r"[^a-z0-9]+", "-", s.lower()).strip("-")[:60] or "img"


def build_glossary(ex: Extracted, backend: Backend, threshold=None, progress=None) -> dict:
    cand_idx = set(find_candidates(ex.words, threshold))
    glossary: dict[str, dict] = {}
    by_lemma: dict[str, list[str]] = {}
    chunks = list(_chunks(ex))
    for ci, (start, end) in enumerate(chunks):
        cands = [ex.words[i].core for i in range(start, end) if i in cand_idx]
        if cands:
            first, last = ex.words[start].sent, ex.words[end - 1].sent
            passage = " ".join(ex.sentences[first:last + 1])
            known = {}
            for c in set(cands):
                lem = lemma_of(c)[0]
                if lem in by_lemma:
                    known[lem] = [{"id": k, "meaning": glossary[k]["meaning"]} for k in by_lemma[lem]]
            for e in backend.annotate(passage, cands, known):
                word = str(e["word"]).strip()
                lemma = _norm(str(e.get("lemma") or word))
                key = e.get("reuse_id")
                if key not in glossary:  # same lemma, same meaning: reuse instead of duplicating
                    meaning = _norm(str(e["meaning"]))
                    key = next((k for k in by_lemma.get(lemma, []) if _norm(glossary[k]["meaning"]) == meaning), None)
                if key not in glossary:
                    key = f"{lemma}#{len(by_lemma.get(lemma, [])) + 1}"
                    try:
                        diff = min(5, max(1, int(e.get("difficulty", 3))))
                    except (TypeError, ValueError):
                        diff = 3
                    entry = {
                        "word": word, "lemma": lemma, "pos": str(e.get("pos") or ""),
                        "meaning": str(e["meaning"]).strip(), "difficulty": diff,
                        "picturable": bool(e.get("picturable")),
                        "image_query": str(e.get("image_query") or "").strip(),
                        "image": None, "image_source": None, "count": 0,
                    }
                    hits = _assign(ex, start, end, word, lemma, key)
                    if hits:
                        glossary[key] = entry
                        by_lemma.setdefault(lemma, []).append(key)
                        entry["count"] = hits
                else:
                    glossary[key]["count"] += _assign(ex, start, end, word, lemma, key)
        if progress:
            progress("Explaining hard words", ci + 1, len(chunks))
    return glossary


def add_images(glossary: dict, progress=None) -> dict[str, bytes]:
    files: dict[str, bytes] = {}
    found: dict[str, tuple[str, str] | None] = {}
    todo = [k for k, e in glossary.items() if e["picturable"] and e["image_query"]]
    failures = 0
    with httpx.Client(headers={"User-Agent": "BookGlow/0.1 (personal e-reader)"}, timeout=20,
                      follow_redirects=True) as client:
        for i, key in enumerate(todo):
            q = glossary[key]["image_query"]
            if q not in found and failures < 3:
                try:
                    res = fetch_image(q, client)
                    failures = 0
                except httpx.HTTPError:
                    res, failures = None, failures + 1  # 3 errors in a row: assume offline, stop trying
                if res:
                    data, ext, source = res
                    path = f"images/{_slug(q)}.{ext}"
                    files[path] = data
                    found[q] = (path, source)
                else:
                    found[q] = None
            if found.get(q):
                glossary[key]["image"], glossary[key]["image_source"] = found[q]
            if progress:
                progress("Finding pictures", i + 1, len(todo))
    return files


def write_rbook(out_path: Path, ex: Extracted, glossary: dict, images: dict[str, bytes], manifest: dict):
    pages = []
    for pno, p in enumerate(ex.pages):
        pages.append({"w": round(p.width, 1), "h": round(p.height, 1), "img": f"pages/{pno + 1:04d}.jpg",
                      "words": []})
    for w in ex.words:
        pages[w.page]["words"].append([*w.box, w.text, w.sense])

    tmp = out_path.with_suffix(".rbook.part")
    with zipfile.ZipFile(tmp, "w") as z:
        z.writestr("manifest.json", json.dumps(manifest, indent=2, ensure_ascii=False), zipfile.ZIP_DEFLATED)
        z.writestr("pages.json", json.dumps({"pages": pages}, ensure_ascii=False, separators=(",", ":")),
                   zipfile.ZIP_DEFLATED)
        z.writestr("glossary.json", json.dumps(glossary, ensure_ascii=False, separators=(",", ":")),
                   zipfile.ZIP_DEFLATED)
        for pno, p in enumerate(ex.pages):
            z.writestr(f"pages/{pno + 1:04d}.jpg", p.image, zipfile.ZIP_STORED)
        for path, data in images.items():
            z.writestr(path, data, zipfile.ZIP_STORED)
    tmp.replace(out_path)


def convert(pdf_path: str | Path, out_path: str | Path, backend: Backend | None = None, images: bool = True,
            threshold=None, book_id: str | None = None, progress=None) -> dict:
    pdf_path, out_path = Path(pdf_path), Path(out_path)
    ensure_wordnet()
    backend = backend or get_backend()
    t0 = time.time()
    ex = extract(str(pdf_path), progress=progress)
    if not ex.words:
        raise ValueError("No text found in this PDF. It is probably scanned images; run OCR on it first.")
    glossary = build_glossary(ex, backend, threshold, progress)
    files = add_images(glossary, progress) if images else {}
    manifest = {
        "format": "rbook", "version": 1, "generator": f"bookglow {__version__}",
        "id": book_id or out_path.stem, "title": ex.title or pdf_path.stem.replace("_", " "),
        "author": ex.author, "pages": len(ex.pages), "words": len(ex.words),
        "glossary_entries": len(glossary), "glossary_backend": backend.name, "glossary_model": backend.model,
        "images": len(files), "created": time.strftime("%Y-%m-%dT%H:%M:%S"),
        "seconds": round(time.time() - t0, 1),
    }
    if progress:
        progress("Packaging", 1, 1)
    write_rbook(out_path, ex, glossary, files, manifest)
    return manifest


def main(argv=None):
    ap = argparse.ArgumentParser(description="Convert a PDF book into a .rbook with a built-in glossary.")
    ap.add_argument("pdf")
    ap.add_argument("-o", "--out", help="output .rbook path (default: next to the PDF)")
    ap.add_argument("--backend", choices=["auto", "ollama", "gemini", "openai", "wordnet"], default=None)
    ap.add_argument("--model", default=None)
    ap.add_argument("--threshold", type=float, default=None,
                    help="word-frequency cutoff (Zipf scale, default 3.6). Lower = fewer, rarer words.")
    ap.add_argument("--no-images", action="store_true", help="skip fetching pictures from Wikimedia Commons")
    a = ap.parse_args(argv)

    backend = get_backend(a.backend, a.model)
    print(f"Glossary backend: {backend.name} {backend.model}", file=sys.stderr)
    last = [""]

    def progress(stage, done, total):
        line = f"\r{stage}: {done}/{total}"
        if stage != last[0] and last[0]:
            print(file=sys.stderr)
        last[0] = stage
        print(line, end="", file=sys.stderr, flush=True)

    out = a.out or str(Path(a.pdf).with_suffix(".rbook"))
    m = convert(a.pdf, out, backend, images=not a.no_images, threshold=a.threshold, progress=progress)
    print(f"\nWrote {out}: {m['pages']} pages, {m['glossary_entries']} glossary entries, "
          f"{m['images']} pictures in {m['seconds']}s", file=sys.stderr)


if __name__ == "__main__":
    main()
