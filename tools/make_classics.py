"""Download public-domain classics from Project Gutenberg and typeset them as clean PDFs
in public/library/<Author>/<Title>.pdf for the shared library.

    pip install pymupdf && python tools/make_classics.py

Only public-domain works. The Project Gutenberg header and license footer are removed, as their
license allows for redistributing the bare public-domain text.
"""
import html
import re
import sys
import time
import urllib.request
from pathlib import Path

import pymupdf

OUT = Path(__file__).resolve().parent.parent / "public" / "library"
BOOKS = {
    "Fyodor Dostoevsky": [(2554, "Crime and Punishment"), (28054, "The Brothers Karamazov"),
                          (600, "Notes from the Underground"), (2638, "The Idiot"), (8117, "The Possessed")],
    "Friedrich Nietzsche": [(1998, "Thus Spake Zarathustra"), (4363, "Beyond Good and Evil"),
                            (52319, "The Genealogy of Morals"), (19322, "The Antichrist"), (52190, "Ecce Homo")],
    "Edgar Allan Poe": [(2147, "The Works of Edgar Allan Poe, Volume 1"), (2148, "The Works of Edgar Allan Poe, Volume 2"),
                        (2149, "The Works of Edgar Allan Poe, Volume 3"), (2150, "The Works of Edgar Allan Poe, Volume 4"),
                        (2151, "The Works of Edgar Allan Poe, Volume 5")],
    "Jane Austen": [(1342, "Pride and Prejudice"), (158, "Emma"), (161, "Sense and Sensibility"),
                    (105, "Persuasion"), (121, "Northanger Abbey")],
    "Charles Dickens": [(1400, "Great Expectations"), (98, "A Tale of Two Cities"), (730, "Oliver Twist"),
                        (766, "David Copperfield"), (46, "A Christmas Carol")],
    "Leo Tolstoy": [(2600, "War and Peace"), (1399, "Anna Karenina"), (1938, "Resurrection"),
                    (689, "The Kreutzer Sonata and Other Stories"), (4761, "The Cossacks")],
    "Mark Twain": [(74, "The Adventures of Tom Sawyer"), (76, "Adventures of Huckleberry Finn"),
                   (1837, "The Prince and the Pauper"), (86, "A Connecticut Yankee in King Arthur's Court"),
                   (102, "The Tragedy of Pudd'nhead Wilson")],
    "Oscar Wilde": [(174, "The Picture of Dorian Gray"), (844, "The Importance of Being Earnest"),
                    (902, "The Happy Prince and Other Tales"), (921, "De Profundis"), (885, "An Ideal Husband")],
}

CSS = """
body { font-family: serif; font-size: 11pt; line-height: 1.45; text-align: justify; }
p { margin: 0 0 0.55em 0; text-indent: 1.2em; }
p.first { text-indent: 0; }
h2 { font-size: 14pt; text-align: center; margin: 1.6em 0 0.8em 0; font-weight: bold; }
h1 { font-size: 24pt; text-align: center; margin-top: 30%; }
.by { text-align: center; font-size: 14pt; margin-top: 1em; }
.note { text-align: center; font-size: 9pt; color: #666; margin-top: 4em; }
"""
HEADING = re.compile(r"^(CHAPTER|BOOK|PART|VOLUME|ACT|SCENE|STAVE|EPILOGUE|PROLOGUE|PREFACE|INTRODUCTION|CONTENTS|"
                     r"[IVXLC]+\.?$|[IVXLC]+\.\s|\d+\.?$)", re.I)


def fetch(book_id):
    url = f"https://www.gutenberg.org/cache/epub/{book_id}/pg{book_id}.txt"
    req = urllib.request.Request(url, headers={"User-Agent": "BookGlow-classics/0.1 (personal reading app)"})
    with urllib.request.urlopen(req, timeout=120) as r:
        return r.read().decode("utf-8-sig", errors="replace")


def body_text(raw):
    raw = raw.replace("\r\n", "\n")
    s = re.search(r"\*\*\*\s*START OF (THE|THIS) PROJECT GUTENBERG EBOOK[^\n]*\n", raw, re.I)
    e = re.search(r"\*\*\*\s*END OF (THE|THIS) PROJECT GUTENBERG EBOOK", raw, re.I)
    text = raw[s.end() if s else 0: e.start() if e else len(raw)]
    lines = text.split("\n")
    # drop transcriber credits at the top
    head = [l for l in lines[:40] if not re.match(r"\s*(produced by|e-?text prepared by|transcribed by|updated editions)", l, re.I)]
    text = "\n".join(head + lines[40:]).strip()
    return re.sub(r"(?<=\S)--(?=\S)|\s--\s", "\u2014", text)  # "--" -> em dash


def to_html(title, author, text):
    parts = [f"<h1>{html.escape(title)}</h1><p class='by'>{html.escape(author)}</p>"
             "<p class='note'>Public domain text.</p>"]
    first = True
    for block in re.split(r"\n\s*\n", text):
        lines = [l.strip() for l in block.split("\n") if l.strip()]
        if not lines:
            continue
        joined = " ".join(lines)
        if len(lines) <= 2 and len(joined) < 70 and (HEADING.match(joined) or joined.isupper()):
            parts.append(f"<h2>{html.escape(joined)}</h2>")
            first = True
            continue
        if len(lines) > 1 and max(len(l) for l in lines) < 48:  # verse or a list: keep the line breaks
            parts.append(f"<p class='first'>{'<br/>'.join(html.escape(l) for l in lines)}</p>")
        else:
            parts.append(f"<p class='{'first' if first else ''}'>{html.escape(joined)}</p>")
        first = False
    return "".join(parts)


def make_pdf(path, title, author, text):
    story = pymupdf.Story(html=to_html(title, author, text), user_css=CSS)
    page = pymupdf.Rect(0, 0, 420, 620)
    frame = page + (46, 50, -46, -56)
    writer = pymupdf.DocumentWriter(str(path))
    more = True
    while more:
        dev = writer.begin_page(page)
        more, _ = story.place(frame)
        story.draw(dev)
        writer.end_page()
    writer.close()
    # page numbers + metadata
    doc = pymupdf.open(str(path))
    for i, pg in enumerate(doc):
        if i:
            pg.insert_text((page.width / 2 - 8, page.height - 28), str(i + 1), fontsize=8, fontname="tiro", color=(.45, .45, .45))
    doc.set_metadata({"title": title, "author": author, "subject": "Public domain", "creator": "BookGlow"})
    doc.save(str(path) + ".tmp", garbage=3, deflate=True)
    doc.close()
    Path(str(path) + ".tmp").replace(path)


def main():
    only = set(sys.argv[1:])
    for author, books in BOOKS.items():
        if only and author not in only:
            continue
        folder = OUT / author
        folder.mkdir(parents=True, exist_ok=True)
        (folder / ".gitkeep").unlink(missing_ok=True)
        for book_id, title in books:
            out = folder / f"{title}.pdf"
            if out.exists():
                continue
            t0 = time.time()
            text = body_text(fetch(book_id))
            make_pdf(out, title, author, text)
            print(f"{author} / {title}: {out.stat().st_size / 1e6:.1f} MB, {time.time() - t0:.0f}s", flush=True)
            time.sleep(1.5)  # be gentle with Project Gutenberg


if __name__ == "__main__":
    main()
