# BookGlow

Read PDF books with a built-in glossary. When you add a book, BookGlow reads it once, finds the hard
words, and has an AI model write down what each one means *in that sentence*. Words you can picture
get an image from Wikimedia Commons. Then you just read: hover over an underlined word (or tap it on
a phone) to see its meaning, with the picture behind it.

Everything runs in your browser except one small serverless function that talks to the AI model, so it
runs free on Vercel. You don't need Python or anything else installed.

## Put it on Vercel (about 5 minutes)

1. **Get a free Gemini API key** at https://aistudio.google.com/apikey (sign in with Google → *Create API key*).
2. Go to https://vercel.com/new, sign in with GitHub, and **import** the `bookglow` repository.
3. Leave the settings as they are (Framework preset: *Other*). Open **Environment Variables** and add:
   - `GEMINI_API_KEY` = your key
   - `APP_PASSWORD` = any password *(recommended: your site is public, and this stops strangers from using up your free quota)*
4. Click **Deploy**. Vercel gives you a link like `bookglow-xxxx.vercel.app`. Open it and drop in a PDF.

If you add or change a variable later, go to *Deployments → ⋯ → Redeploy* to apply it.

### Other AI providers (optional)

Instead of Gemini you can use any OpenAI-compatible API, e.g. **Groq** (free tier):
`OPENAI_API_KEY=...`, `OPENAI_BASE_URL=https://api.groq.com/openai/v1`, `OPENAI_MODEL=llama-3.3-70b-versatile`.
Use `GEMINI_MODEL` to pick a different Gemini model.

## Using it

- **Add a book:** drop a PDF on the page. Keep the tab open while it converts. You'll see a progress bar,
  and on the free tier it may pause now and then for rate limits. That's normal.
- **Hover** (or tap) an underlined word to see its meaning and picture.
- **Underline level:** only underline words at this difficulty (1–5) or harder.
- **Words:** a side panel listing the hard words on the current page.
- **Double-click** any other word for a quick dictionary lookup.
- **Download .rbook** to back up a converted book, or to open it in another browser via *Add a book*.

Books are stored **in your browser** (IndexedDB), not on the server. They stay until you delete them
or clear the site's data. A different browser or device starts with an empty shelf, so use
*.rbook* files to move books between them.

## How it works

| Step | Where | What |
|---|---|---|
| 1. Extract | browser (`public/convert.js`) | pdf.js reads every word and its position on the page |
| 2. Filter | browser | a word-frequency list (`public/words.json`) picks the rare words, plus common words old books use differently ("gay", "awful") |
| 3. Explain | Vercel function (`api/explain.js`) | the book goes to Gemini about 900 words at a time; it returns JSON with each word's meaning in context, difficulty, and whether it can be pictured |
| 4. Pictures | browser | Wikimedia Commons search for words that can be pictured |
| 5. Save | browser | everything goes into IndexedDB; *Download* packs it as a `.rbook` zip |

`.rbook` (version 2) contents:
```
manifest.json   title, author, pages, counts, cover
pages.json      {pages: [{w, h, words: [[x0, y0, x1, y1, text, glossaryKey|null]]}]}   coords 0..1000
glossary.json   key -> {word, lemma, pos, meaning, difficulty, picturable, image, image_source, count}
original.pdf
```

## Run it locally (optional, needs Node 18+)

```bash
GEMINI_API_KEY=your-key npm run dev      # http://localhost:3000
```

## Python version

`python/` holds the earlier version: a local Python server plus a command-line converter that also
works with Ollama or offline WordNet. See `python/README.md`.

## Limits

- Scanned PDFs have no text to read and need OCR first.
- Word boxes are estimated from the font, so on unusual PDFs an underline can be slightly off.
- A long book on Gemini's free tier can take a while because of rate limits.
