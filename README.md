# BookGlow

Read PDF books with a built-in dictionary. Hover over an underlined hard word (or tap it on a phone)
to see what it means, with a picture behind it when the word is something you can picture.

There are no API keys, no AI service and no server code: everything runs in your browser. Adding a book
is instant. Hard words are found and looked up while you read: first the page you're on, then the rest
of the book in the background.

## Put it on Vercel

1. Go to https://vercel.com/new, sign in with GitHub, and **import** the `bookglow` repository.
2. Click **Deploy**. Nothing else to configure (no environment variables needed).

`vercel.json` sets the project up as a plain static site that serves the `public/` folder.

## Shared library (only you can add books)

Books in `public/library/` show up for everyone in a **Shared library** section. Other people can read
them, and only people who can push to this GitHub repo (you) can add them. Visitors' own PDFs stay
private in their browser.

Books are kept in **author folders**: `public/library/<Author name>/<Title>.pdf`.
The folder name becomes the author and the shared library shows one shelf per author.

To add a book:
1. On GitHub, open `public/library/` and click the author's folder. For a new author, use
   **Add file → Upload files** and drag the PDF in, then click the file name in the commit box and
   type `New Author Name/` in front of it.
2. Upload the PDF. The file name becomes the title, so name it after the book (`The Stranger.pdf`).
   Messy names are cleaned automatically: `the_stranger (z-lib.org).pdf` shows as *The Stranger*.
3. Commit. Vercel redeploys and rebuilds `catalog.json` (`tools/build-catalog.mjs`).

Flat files named `Author - Title.pdf` directly in `public/library/` also work.
GitHub's web upload takes files up to 25 MB each; keep the whole repo under about 1 GB.
Only add books you have the right to share publicly.

## Using it

- **Start page:** choose *Read existing books* (shared library) or *Upload your own* (private to your browser).
- **Add a book:** under *Upload your own*, drop a PDF. It opens straight away, with a cleaned-up title.
- **Hover** (or tap) an underlined word: you get its meaning, an example, other meanings, and a picture if one helps.
- **Underline level:** only underline words at this difficulty (1–5) or harder.
- **Words:** a side panel listing the hard words on the current page.
- **Double-click** any other word to look it up.

Books, prepared pages and found pictures are stored **in your browser** (IndexedDB). A different browser
or device starts with an empty shelf; just add the PDF there too.

## How it works

| Step | File | What |
|---|---|---|
| Read the page | `public/analyze.js` | pdf.js reads every word and its position on the page |
| Find hard words | `public/analyze.js` | a word-frequency list (`public/words.json`) flags words rarer than everyday English |
| Look them up | `public/dictionary.js` | WordNet 3.0, split into 529 small files (`public/dict/ta.json` etc.) that are downloaded only when needed |
| Pick the meaning | `public/dictionary.js` | guesses the part of speech from the neighbouring words, compares each definition with the surrounding text ("simplified Lesk"), and favours the most common meaning |
| Pictures | `public/analyze.js` | Wikimedia Commons, searched when you hover over a word that can be pictured, then cached |

A dictionary can't really understand a sentence, so it sometimes picks the wrong meaning (on our sample
text it got about 17 of 22 right). That's why every card also lists the other meanings.

To rebuild the dictionary files: `pip install nltk wordfreq && python tools/build_dict.py`.

## Run it locally (optional, needs Node 18+)

```bash
npm run dev      # http://localhost:3000
```

## Python version

`python/` holds the earlier version: a local Python server plus a command-line converter that can use
an LLM (Ollama, Gemini, OpenAI-compatible) for meanings in context. See `python/README.md`.

## Limits

- Scanned PDFs have no text to read and need OCR first.
- Word boxes are estimated from the font, so on unusual PDFs an underline can be slightly off.

## Credits

WordNet 3.0 © Princeton University (see `public/dict/LICENSE-WordNet.txt`). pdf.js © Mozilla (Apache 2.0).
Word frequencies from the `wordfreq` project. Pictures from Wikimedia Commons, credited on each card.
