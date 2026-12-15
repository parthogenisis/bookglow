"""Step 1: pull words (with their positions) and page images out of a PDF."""
from __future__ import annotations

import re
from dataclasses import dataclass, field

import pymupdf as fitz

# A "core" word: letters, allowing inner apostrophes and hyphens (o'er, well-being).
CORE = re.compile(r"[A-Za-zÀ-ɏ](?:[A-Za-zÀ-ɏ'’-]*[A-Za-zÀ-ɏ])?")
SENT_END = re.compile(r"[.!?][\"'”’)\]]*$")
ABBREV = {"mr.", "mrs.", "ms.", "dr.", "st.", "jr.", "sr.", "vs.", "etc.", "e.g.", "i.e.", "mt.", "no."}


@dataclass
class Word:
    page: int
    box: tuple[int, int, int, int]  # x0, y0, x1, y1 scaled to 0..1000 of the page
    text: str                       # exactly as printed, e.g. "melancholy,"
    core: str                       # letters only, e.g. "melancholy"
    sent: int                       # sentence index across the whole book
    sent_start: bool                # first word of its sentence?
    sense: str | None = None        # glossary key, filled in later


@dataclass
class Page:
    width: float
    height: float
    image: bytes


@dataclass
class Extracted:
    title: str
    author: str
    pages: list[Page] = field(default_factory=list)
    words: list[Word] = field(default_factory=list)
    sentences: list[str] = field(default_factory=list)


def extract(pdf_path: str, zoom: float = 1.6, progress=None) -> Extracted:
    doc = fitz.open(pdf_path)
    meta = doc.metadata or {}
    out = Extracted(title=(meta.get("title") or "").strip(), author=(meta.get("author") or "").strip())

    sent, sent_start, sent_words = 0, True, []
    for pno, page in enumerate(doc):
        w, h = page.rect.width, page.rect.height
        pix = page.get_pixmap(matrix=fitz.Matrix(zoom, zoom), alpha=False)
        out.pages.append(Page(w, h, pix.tobytes("jpeg", jpg_quality=82)))

        for x0, y0, x1, y1, text, *_ in page.get_text("words", sort=True):
            m = CORE.search(text)
            box = (round(x0 / w * 1000), round(y0 / h * 1000), round(x1 / w * 1000), round(y1 / h * 1000))
            out.words.append(Word(pno, box, text, m.group(0) if m else "", sent, sent_start))
            sent_words.append(text)
            sent_start = False
            if SENT_END.search(text) and text.lower() not in ABBREV:
                out.sentences.append(" ".join(sent_words))
                sent, sent_start, sent_words = sent + 1, True, []
        if progress:
            progress("Reading pages", pno + 1, len(doc))
    if sent_words:
        out.sentences.append(" ".join(sent_words))
    return out
