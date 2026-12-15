// Finds the hard words on one PDF page and looks them up, in the browser, as the reader gets there.
//
// Page data (cached in IndexedDB as "<bookId>:<pageIndex>"):
//   {w, h, words: [[x0, y0, x1, y1, text, key|null]], entries: {key: Entry}}     coords 0..1000
//   Entry: {word, lemma, pos, meaning, example, others: [[pos, meaning]], difficulty, picturable, image_query}
import * as pdfjs from "./vendor/pdf.min.mjs";
import { chooseSense, difficulty, ensureShards, isStop, loadFreq, lookupLoaded, posHint, shardsFor, variants, zipf } from "./dictionary.js";

pdfjs.GlobalWorkerOptions.workerSrc = "/vendor/pdf.worker.min.mjs";
export { pdfjs };

const THRESHOLD = 3.6; // Zipf: words rarer than this count as hard
const CORE = /[A-Za-zÀ-ɏ](?:[A-Za-zÀ-ɏ'’-]*[A-Za-zÀ-ɏ])?/;
const SENT_END = /[.!?]["'”’)\]]*$/;
const ABBREV = new Set(["mr.", "mrs.", "ms.", "dr.", "st.", "jr.", "sr.", "vs.", "etc.", "e.g.", "i.e.", "mt.", "no."]);
const OLD_SENSES = new Set(("ere nay thee thou thy thine hath doth wherefore whence hither thither countenance anon " +
  "physic humour tolerable spinster").split(" "));

/* ---------------- words and their positions ---------------- */
const measureCtx = document.createElement("canvas").getContext("2d");
function measure(text, family) {
  measureCtx.font = `100px ${family || "serif"}`;
  return measureCtx.measureText(text).width;
}

async function extractPage(page) {
  const vp = page.getViewport({ scale: 1 });
  const W = vp.width, H = vp.height;
  const tc = await page.getTextContent();
  const words = [];
  let prev = null, sentStart = true;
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
      if (continues && m.index === 0 && last) { // a word split across two text runs: glue it back
        last.text += m[0];
        last.box = [Math.min(last.box[0], box[0]), Math.min(last.box[1], box[1]), Math.max(last.box[2], box[2]), Math.max(last.box[3], box[3])];
      } else {
        words.push({ box, text: m[0], sentStart });
        sentStart = false;
      }
      const w = words[words.length - 1];
      w.core = (w.text.match(CORE) || [""])[0];
      if (SENT_END.test(w.text) && !ABBREV.has(w.text.toLowerCase())) sentStart = true;
    }
    prev = { base, right: x + width, str: item.str };
    if (item.hasEOL) prev = null;
  }
  return { w: Math.round(W * 10) / 10, h: Math.round(H * 10) / 10, words };
}

function isCandidate(w) {
  const core = w.core;
  if (!core || core.length < 3 || /\d/.test(core)) return false;
  const lw = core.toLowerCase();
  if (OLD_SENSES.has(lw)) return true;
  if (/^[A-Z]/.test(core) && !w.sentStart) return false; // probably a name
  const z = Math.max(...variants(lw).map(zipf));
  return z < THRESHOLD;
}

/* ---------------- one page ---------------- */
export const ANALYSIS_VERSION = 2; // bump when analysis changes, so cached pages are redone

export async function analyzePage(pdf, index) {
  await loadFreq();
  const page = await pdf.getPage(index + 1);
  const { w, h, words } = await extractPage(page);
  page.cleanup();

  const cands = words.map((x, i) => (isCandidate(x) ? i : -1)).filter(i => i >= 0);
  const needed = new Set(cands.flatMap(i => shardsFor(words[i].core)));
  await ensureShards(needed);
  // forms like "crept" point at a lemma in another shard ("cr" -> "cr" is fine, "went" -> "go" is not)
  const second = new Set();
  for (const i of cands) { const r = lookupLoaded(words[i].core); if (r?.needs) second.add(r.needs); }
  if (second.size) await ensureShards(second);

  const entries = {};
  const out = words.map(x => [...x.box, x.text, null]);
  for (const i of cands) {
    const word = words[i];
    const res = lookupLoaded(word.core);
    if (!res?.senses) continue;
    const context = words.slice(Math.max(0, i - 15), i + 16).map(x => x.text).join(" ");
    const pos = posHint(words[i - 1]?.core, word.text, words[i + 1]?.core);
    // nearest real word before and after (skipping "the", "of", ...), within the same sentence
    const near = dir => {
      for (let k = 1; k <= 3; k++) {
        const w = words[i + dir * k];
        if (!w || (dir < 0 ? /[.!?;]$/.test(w.text) : /[.!?;]$/.test(words[i + k - 1].text))) return "";
        if (w.core && !isStop(w.core)) return w.core.toLowerCase();
      }
      return "";
    };
    const prevWord = near(-1), nextWord = near(1);
    const si = chooseSense(res.senses, context, pos, `${res.lemma} ${word.core}`, [prevWord, nextWord]);
    const key = `${res.lemma}#${si}`;
    if (!entries[key]) {
      const [spos, def, ex, syns, vis, parent] = res.senses[si];
      const z = Math.max(zipf(word.core.toLowerCase()), zipf(res.lemma));
      entries[key] = {
        word: word.core, lemma: res.lemma, pos: spos, meaning: def[0].toUpperCase() + def.slice(1),
        example: ex, others: res.senses.filter((_, j) => j !== si).slice(0, 2).map(s => [s[0], s[1]]),
        difficulty: OLD_SENSES.has(word.core.toLowerCase()) ? 3 : difficulty(z),
        picturable: !!vis, image_query: vis ? res.lemma : "", hint: parent,
        // most specific picture search first: "black tarn", "tarn lake", "tarn"
        image_queries: vis ? imageQueries(res.lemma, parent, prevWord, nextWord) : [],
        image_match: vis ? [res.lemma, ...syns].map(x => x.toLowerCase()) : [],
      };
    }
    out[i][5] = key;
  }
  return { v: ANALYSIS_VERSION, w, h, words: out, entries };
}

function imageQueries(lemma, parent, prev, next) {
  const q = [];
  const describes = w => w && w.length > 2 && zipf(w) >= 3 && !/(ly|ing)$/.test(w); // plain describing words: "black", "gray", "oaken"
  if (describes(prev)) q.push(`${prev} ${lemma}`);
  if (parent && parent !== lemma) q.push(`${lemma} ${parent}`);
  q.push(lemma);
  return [...new Set(q)];
}

/** Small cover image of page 1, as a data URL. */
export async function renderCover(pdf) {
  const first = await pdf.getPage(1);
  const vp = first.getViewport({ scale: 360 / first.getViewport({ scale: 1 }).width });
  const canvas = document.createElement("canvas");
  canvas.width = vp.width; canvas.height = vp.height;
  await first.render({ canvasContext: canvas.getContext("2d"), viewport: vp, canvas }).promise;
  return canvas.toDataURL("image/jpeg", 0.75);
}

/* ---------------- pictures from Wikimedia Commons, on demand ---------------- */
export async function findImage(query, match = []) {
  const u = new URL("https://commons.wikimedia.org/w/api.php");
  Object.entries({
    origin: "*", action: "query", format: "json", generator: "search", gsrnamespace: 6,
    gsrsearch: `${query} filetype:bitmap`, gsrlimit: 6, prop: "imageinfo", iiprop: "url|mime", iiurlwidth: 480,
  }).forEach(([k, v]) => u.searchParams.set(k, v));
  const r = await fetch(u, { signal: AbortSignal.timeout(10000) });
  if (!r.ok) throw new Error("image search failed");
  const pages = Object.values((await r.json()).query?.pages || {}).sort((a, b) => (a.index ?? 99) - (b.index ?? 99));
  const fits = title => {
    if (!match.length) return true;
    const t = title.toLowerCase().replace(/[_-]/g, " ");
    return match.some(m => new RegExp(`\\b${m.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(s|es)?\\b`).test(t));
  };
  for (const p of pages) {
    const info = p.imageinfo?.[0] || {};
    if (info.thumburl && /image\/(jpeg|png)/.test(info.mime || "") && fits(p.title || "")) return { url: info.thumburl, source: info.descriptionurl };
  }
  return null;
}

