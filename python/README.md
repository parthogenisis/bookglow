# BookGlow

> This is the original Python version. Run these commands from inside the `python/` folder. The main web version (for Vercel) is described in the README at the repository root.

Read PDF books with a built-in glossary. When you add a book, BookGlow converts it **once** into a
`.rbook` file: an LLM reads the whole book, finds the hard words, and writes down what each one means
*in that sentence*, and Wikimedia Commons supplies pictures for the words you can picture. After that,
reading is instant and works offline. Hover over an underlined word to see its meaning, with the
picture behind it.

## Run it

```bash
python3 -m venv .venv
source .venv/bin/activate          # Windows: .venv\Scripts\activate
pip install -r requirements.txt
python server.py                   # open http://127.0.0.1:8000
```

Drop a PDF on the page. A progress bar shows each step, and the book appears on your shelf when it's ready.
Try `samples/usher.pdf` (run `python samples/make_sample.py` to rebuild it).

## Pick the LLM that explains the words

BookGlow uses the first one it finds, in this order:

| Option | Cost | Setup |
|---|---|---|
| **Ollama** (runs on your computer) | Free | Install from ollama.com, then `ollama pull qwen2.5:7b` and keep Ollama running |
| **Google Gemini** | Free tier | `export GEMINI_API_KEY=...` (get a key at aistudio.google.com) |
| **OpenAI-compatible APIs**: OpenAI, Groq (free tier), OpenRouter, LM Studio | Varies | `export OPENAI_API_KEY=...` plus, for anything other than OpenAI, `OPENAI_BASE_URL` (e.g. `https://api.groq.com/openai/v1`) and `OPENAI_MODEL` |
| **WordNet** (offline dictionary) | Free | Nothing. Used when none of the above is set up. It gives the most common meaning, not the one in context |

To force one, set `BOOKGLOW_BACKEND=ollama|gemini|openai|wordnet`. Change the model with `OLLAMA_MODEL`,
`GEMINI_MODEL` or `OPENAI_MODEL`.

## Command-line converter

```bash
python -m bookglow.convert mybook.pdf                       # writes mybook.rbook
python -m bookglow.convert mybook.pdf --backend ollama --no-images --threshold 3.2
```

`--threshold` controls which words count as hard (word-frequency Zipf scale, default 3.6). Lower values pick fewer, rarer words.

## Reading

- **Hover** an underlined word to see its meaning (and a picture, if it has one).
- **Underline level** slider: only underline words at this difficulty (1–5) or harder.
- **Words** button: a side panel listing the hard words on the current page.
- **Double-click** any other word for a quick dictionary lookup.
- The app remembers your page and zoom level for each book.

## How conversion works

1. **Extract** (`bookglow/extract.py`): PyMuPDF renders each page as an image and records every word with its position.
2. **Filter** (`bookglow/candidates.py`): word-frequency data picks the rare words, plus a list of common words that old books use differently ("gay", "intercourse"). This is why a whole book costs only a few LLM calls.
3. **Explain** (`bookglow/llm.py`): the book is sent in roughly 1,200-word chunks. The model returns JSON with a meaning in context, difficulty, and whether the word can be pictured. A word that has the same meaning everywhere gets one shared entry; a different sense gets its own.
4. **Pictures** (`bookglow/images.py`): Wikimedia Commons thumbnails for words that can be pictured.
5. **Package** (`bookglow/convert.py`) as a `.rbook` zip file:

```
manifest.json   title, author, pages, which model wrote the glossary
pages.json      per page: size, image, words [x0, y0, x1, y1, text, glossaryKey|null]  (coords 0..1000)
glossary.json   key -> {word, lemma, pos, meaning, difficulty, picturable, image, count}
pages/0001.jpg  page images
images/*.jpg    pictures for glossary entries
```

## Limits / next steps

- Scanned PDFs have no text layer. Run OCR first (e.g. `ocrmypdf in.pdf out.pdf`).
- Pages render as images, so very large books produce large `.rbook` files (about 100 KB per page).
- Ideas: stock video clips (Pexels API), generated "scene" images for descriptive passages, a vocabulary list with flashcards.
