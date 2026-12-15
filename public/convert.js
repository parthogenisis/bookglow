// PDF -> BookGlow book, entirely in the browser except for the LLM call (/api/explain).
//
// Book format (also what a downloaded .rbook zip contains):
//   manifest.json  {format:"rbook", version:2, id, title, author, pages, glossary_entries, ...}
//   pages.json     {pages: [{w, h, words: [[x0,y0,x1,y1,text,senseKey|null], ...]}]}   coords 0..1000
//   glossary.json  {senseKey: {word, lemma, pos, meaning, difficulty, picturable, image_query, image, image_source, count}}
//   original.pdf
import * as pdfjs from "./vendor/pdf.min.mjs";
import { unzipSync, zipSync, strToU8, strFromU8 } from "./vendor/fflate.mjs";

pdfjs.GlobalWorkerOptions.workerSrc = "/vendor/pdf.worker.min.mjs";
export { pdfjs };

const CHUNK_WORDS = 900;
const THRESHOLD = 3.6; // Zipf: words rarer than this are candidates
const SENT_END = /[.!?]["'”’)\]]*$/;
const ABBREV = new Set(["mr.", "mrs.", "ms.", "dr.", "st.", "jr.", "sr.", "vs.", "etc.", "e.g.", "i.e.", "mt.", "no."]);
const CORE = /[A-Za-zÀ-ɏ](?:[A-Za-zÀ-ɏ'’-]*[A-Za-zÀ-ɏ])?/;
export const OLD_SENSES = new Set(("gay awful nice silly presently anon ere nay thee thou thy thine hath doth art wherefore " +
  "whence hither thither countenance intercourse ejaculate ejaculated fancy quit want mean sensible naughty egregious " +
  "brave cunning fond condescension condescending pretty spinster closet physic humour humor tolerable office parts " +
  "interest engaged wit").split(" "));

/* ---------------- word frequencies ---------------- */
let FREQ = null;
export async function loadFreq() {
  FREQ ??= await (await fetch("/words.json")).json();
}
const z = w => (FREQ[w] || 0) / 10;

function variants(w) {
  const out = [w];
  const add = s => s.length > 2 && out.push(s);
  if (w.endsWith("ies")) add(w.slice(0, -3) + "y");
  if (w.endsWith("ied")) add(w.slice(0, -3) + "y");
  if (w.endsWith("es")) add(w.slice(0, -2));
  if (w.endsWith("s") && !w.endsWith("ss")) add(w.slice(0, -1));
  for (const suf of ["ed", "ing", "er", "est"]) {
    if (w.endsWith(suf)) {
      const stem = w.slice(0, -suf.length);
      add(stem); add(stem + "e");
      if (/(.)\1$/.test(stem)) add(stem.slice(0, -1)); // "grappled" ok, "stopped" -> "stop"
    }
  }
  if (w.endsWith("ily")) add(w.slice(0, -3) + "y");
  if (w.endsWith("ly")) add(w.slice(0, -2));
  if (w.endsWith("ness")) add(w.slice(0, -4));
  return out;
}

/** Best guess at the dictionary form, and how common the word family is. */
export function lemmaInfo(word) {
  const w = word.toLowerCase().replace(/’/g, "'");
  let best = w, bestZ = z(w);
  for (const v of variants(w).slice(1)) if (z(v) > bestZ) { best = v; bestZ = z(v); }
  return { lemma: best, zipf: bestZ, known: bestZ > 0 };
}

/* ---------------- 1. extract words with positions ---------------- */
const measureCtx = document.createElement("canvas").getContext("2d");
function measure(text, family) {
  measureCtx.font = `100px ${family || "serif"}`;
  return measureCtx.measureText(text).width;
}

export async function extract(pdf, progress) {
  const pages = [], words = [];
  let sent = 0, sentStart = true;
  for (let p = 1; p <= pdf.numPages; p++) {
    const page = await pdf.getPage(p);
    const vp = page.getViewport({ scale: 1 });
    const W = vp.width, H = vp.height;
    pages.push({ w: Math.round(W * 10) / 10, h: Math.round(H * 10) / 10, words: [] });
    const tc = await page.getTextContent();
    let prev = null; // previous item geometry, to glue words split across items

    for (const item of tc.items) {
      if (!item.str) { if (item.hasEOL) prev = null; continue; }
      const tx = pdfjs.Util.transform(vp.transform, item.transform);
      const fh = Math.hypot(tx[2], tx[3]) || 10;
      const x = tx[4], base = tx[5];
      const width = item.width * (Math.hypot(vp.transform[0], vp.transform[1]) || 1);
      const style = tc.styles[item.fontName] || {};
      const top = base - fh * (style.ascent || 0.8), bottom = base - fh * (style.descent || -0.2);
      const full = measure(item.str, style.fontFamily) || 1;
      const continues = prev && Math.abs(prev.base - base) < fh * 0.3 && x - prev.right < fh * 0.15 &&
        !/\s$/.test(prev.str) && !/^\s/.test(item.str);

      for (const m of item.str.matchAll(/\S+/g)) {
        const a = x + (measure(item.str.slice(0, m.index), style.fontFamily) / full) * width;
        const b = x + (measure(item.str.slice(0, m.index + m[0].length), style.fontFamily) / full) * width;
        const box = [a / W * 1000, top / H * 1000, b / W * 1000, bottom / H * 1000].map(Math.round);
        const last = words[words.length - 1];
        if (continues && m.index === 0 && last && last.page === p - 1) {
          // glue: "Fe" + "eble" -> "Feeble"
          last.text += m[0];
          last.box = [Math.min(last.box[0], box[0]), Math.min(last.box[1], box[1]), Math.max(last.box[2], box[2]), Math.max(last.box[3], box[3])];
        } else {
          words.push({ page: p - 1, box, text: m[0], sent, sentStart });
          sentStart = false;
        }
        const w = words[words.length - 1];
        w.core = (w.text.match(CORE) || [""])[0];
        if (SENT_END.test(w.text) && !ABBREV.has(w.text.toLowerCase()) && !w.ended) {
          w.ended = true; sent++; sentStart = true;
        }
      }
      prev = { base, right: x + width, str: item.str };
      if (item.hasEOL) prev = null;
    }
    page.cleanup();
    progress?.("Reading pages", p, pdf.numPages);
  }
  return { pages, words };
}

/* ---------------- 2. cheap filter ---------------- */
export function findCandidates(words) {
  const out = new Set();
  words.forEach((w, i) => {
    const core = w.core;
    if (!core || core.length < 3 || /\d/.test(core)) return;
    const lw = core.toLowerCase();
    const { lemma, zipf, known } = lemmaInfo(core);
    if (OLD_SENSES.has(lw) || OLD_SENSES.has(lemma)) return out.add(i);
    if (/^[A-Z]/.test(core) && (!w.sentStart || !known)) return; // probably a name
    if (zipf >= THRESHOLD) return;
    if (!known && !/^[a-z]+$/.test(lw)) return; // junk or foreign text
    out.add(i);
  });
  return out;
}

/* ---------------- 3. ask the LLM ---------------- */
function* chunks(words, size = CHUNK_WORDS) {
  let start = 0;
  while (start < words.length) {
    let end = Math.min(start + size, words.length);
    while (end < words.length && words[end].sent === words[end - 1].sent && end - start < size * 2) end++;
    yield [start, end];
    start = end;
  }
}

const norm = s => String(s).toLowerCase().replace(/’/g, "'").replace(/^[\s.,;:!?"'()[\]]+|[\s.,;:!?"'()[\]]+$/g, "");

function assign(words, start, end, entryWord, entryLemma, key) {
  const parts = entryWord.split(/\s+/).map(norm).filter(Boolean);
  let hits = 0;
  if (parts.length > 1) {
    for (let i = start; i <= end - parts.length; i++) {
      if (parts.every((p, j) => norm(words[i + j].core) === p)) {
        for (let j = 0; j < parts.length; j++) words[i + j].sense = key;
        hits++;
      }
    }
    return hits;
  }
  const target = parts[0] || "", lemma = norm(entryLemma);
  for (let i = start; i < end; i++) {
    const core = norm(words[i].core);
    if (!core) continue;
    if (core === target || (lemma && (lemmaInfo(core).lemma === lemma ||
        (lemma.length >= 4 && core.startsWith(lemma) && core.length - lemma.length <= 3)))) {
      words[i].sense = key;
      hits++;
    }
  }
  return hits;
}

const sleep = ms => new Promise(r => setTimeout(r, ms));

async function explainChunk(body, password, onWait) {
  for (let attempt = 0; attempt < 6; attempt++) {
    const r = await fetch("/api/explain", {
      method: "POST",
      headers: { "Content-Type": "application/json", ...(password ? { "x-app-password": password } : {}) },
      body: JSON.stringify(body),
    });
    if (r.ok) return (await r.json()).entries || [];
    const err = (await r.json().catch(() => ({}))).error || r.statusText;
    if (r.status === 401 || r.status === 500 && /No model configured/.test(err)) throw new Error(err);
    const wait = r.status === 429 ? 15000 * (attempt + 1) : 3000 * (attempt + 1);
    onWait?.(r.status === 429 ? `Free-tier limit reached, waiting ${wait / 1000}s…` : `Retrying (${err.slice(0, 80)})…`);
    await sleep(wait);
  }
  throw new Error("The model kept failing on part of this book.");
}

export async function buildGlossary(words, { password, progress, onWait } = {}) {
  const cands = findCandidates(words);
  const glossary = {}, byLemma = {};
  const all = [...chunks(words)];
  let failed = 0;
  for (let ci = 0; ci < all.length; ci++) {
    const [start, end] = all[ci];
    const list = [];
    for (let i = start; i < end; i++) if (cands.has(i)) list.push(words[i].core);
    if (list.length) {
      const passage = words.slice(start, end).map(w => w.text).join(" ");
      const known = {};
      for (const c of new Set(list)) {
        const lem = lemmaInfo(c).lemma;
        if (byLemma[lem]) known[lem] = byLemma[lem].map(k => ({ id: k, meaning: glossary[k].meaning }));
      }
      let entries = [];
      try {
        entries = await explainChunk({ passage, candidates: list, known }, password, onWait);
      } catch (e) {
        if (/password|No model configured/i.test(e.message)) throw e;
        failed++;
      }
      for (const e of entries) {
        const word = String(e.word).trim();
        const lemma = norm(e.lemma || word);
        let key = glossary[e.reuse_id] ? e.reuse_id : null;
        if (!key) key = (byLemma[lemma] || []).find(k => norm(glossary[k].meaning) === norm(e.meaning)) || null;
        if (key) { glossary[key].count += assign(words, start, end, word, lemma, key); continue; }
        key = `${lemma}#${(byLemma[lemma]?.length || 0) + 1}`;
        const hits = assign(words, start, end, word, lemma, key);
        if (!hits) continue;
        const d = Math.min(5, Math.max(1, parseInt(e.difficulty, 10) || 3));
        glossary[key] = {
          word, lemma, pos: String(e.pos || ""), meaning: String(e.meaning).trim(), difficulty: d,
          picturable: !!e.picturable, image_query: String(e.image_query || "").trim(),
          image: null, image_source: null, count: hits,
        };
        (byLemma[lemma] ||= []).push(key);
      }
    }
    progress?.("Explaining hard words", ci + 1, all.length);
  }
  return { glossary, failed };
}

/* ---------------- 4. pictures from Wikimedia Commons ---------------- */
async function findImage(query) {
  const u = new URL("https://commons.wikimedia.org/w/api.php");
  Object.entries({
    origin: "*", action: "query", format: "json", generator: "search", gsrnamespace: 6,
    gsrsearch: `${query} filetype:bitmap`, gsrlimit: 6, prop: "imageinfo", iiprop: "url|mime", iiurlwidth: 480,
  }).forEach(([k, v]) => u.searchParams.set(k, v));
  const r = await fetch(u, { signal: AbortSignal.timeout(10000) });
  if (!r.ok) return null;
  const pages = Object.values((await r.json()).query?.pages || {}).sort((a, b) => (a.index ?? 99) - (b.index ?? 99));
  for (const p of pages) {
    const info = p.imageinfo?.[0] || {};
    if (info.thumburl && /image\/(jpeg|png)/.test(info.mime || "")) return { url: info.thumburl, source: info.descriptionurl };
  }
  return null;
}

export async function addImages(glossary, progress) {
  const todo = Object.entries(glossary).filter(([, e]) => e.picturable && e.image_query);
  const cache = new Map();
  let done = 0, errors = 0;
  const worker = async () => {
    while (todo.length) {
      const [, e] = todo.shift();
      const q = e.image_query.toLowerCase();
      if (!cache.has(q) && errors < 3) {
        cache.set(q, findImage(q).catch(() => { errors++; return null; }));
      }
      const res = await cache.get(q);
      if (res) { e.image = res.url; e.image_source = res.source; }
      progress?.("Finding pictures", ++done, done + todo.length);
    }
  };
  await Promise.all([worker(), worker(), worker(), worker()]);
}

/* ---------------- whole pipeline ---------------- */
export async function convertPdf(file, { password, progress, onWait } = {}) {
  await loadFreq();
  const data = new Uint8Array(await file.arrayBuffer());
  const task = pdfjs.getDocument({ data: data.slice() });
  const pdf = await task.promise;
  const meta = (await pdf.getMetadata().catch(() => null))?.info || {};
  const { pages, words } = await extract(pdf, progress);
  if (!words.length) throw new Error("No text found in this PDF. It is probably scanned images; it needs OCR first.");
  const { glossary, failed } = await buildGlossary(words, { password, progress, onWait });
  await addImages(glossary, progress);

  for (const w of words) pages[w.page].words.push([...w.box, w.text, w.sense || null]);

  // small cover image
  const first = await pdf.getPage(1);
  const vp = first.getViewport({ scale: 360 / first.getViewport({ scale: 1 }).width });
  const canvas = document.createElement("canvas");
  canvas.width = vp.width; canvas.height = vp.height;
  await first.render({ canvasContext: canvas.getContext("2d"), viewport: vp, canvas }).promise;
  await task.destroy();

  const id = `${file.name.replace(/\.pdf$/i, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 50) || "book"}-${Math.random().toString(36).slice(2, 8)}`;
  const manifest = {
    format: "rbook", version: 2, id,
    title: (meta.Title || "").trim() || file.name.replace(/\.pdf$/i, "").replace(/[_-]+/g, " "),
    author: (meta.Author || "").trim(), pages: pages.length, words: words.length,
    glossary_entries: Object.keys(glossary).length, failed_chunks: failed,
    images: Object.values(glossary).filter(e => e.image).length,
    created: new Date().toISOString(), cover: canvas.toDataURL("image/jpeg", 0.75),
  };
  return { manifest, pages: { pages }, glossary, pdf: new Blob([data], { type: "application/pdf" }) };
}

/* ---------------- .rbook import / export ---------------- */
export async function toRbook(book, pdfBlob) {
  const files = {
    "manifest.json": strToU8(JSON.stringify(book.manifest, null, 2)),
    "pages.json": strToU8(JSON.stringify(book.pages)),
    "glossary.json": strToU8(JSON.stringify(book.glossary)),
    "original.pdf": [new Uint8Array(await pdfBlob.arrayBuffer()), { level: 0 }],
  };
  return new Blob([zipSync(files, { level: 6 })], { type: "application/zip" });
}

export async function fromRbook(file) {
  const files = unzipSync(new Uint8Array(await file.arrayBuffer()));
  const read = n => { if (!files[n]) throw new Error(`Not a BookGlow web .rbook (missing ${n}).`); return JSON.parse(strFromU8(files[n])); };
  const manifest = read("manifest.json");
  if (!files["original.pdf"]) throw new Error("This .rbook was made by the Python version; re-convert the PDF here.");
  manifest.id = `${manifest.id.replace(/-[a-z0-9]{6}$/, "")}-${Math.random().toString(36).slice(2, 8)}`;
  return { manifest, pages: read("pages.json"), glossary: read("glossary.json"),
           pdf: new Blob([files["original.pdf"]], { type: "application/pdf" }) };
}
