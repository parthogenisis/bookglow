// In-browser dictionary (WordNet 3.0) and word-sense picking, no API needed.
// Data: public/dict/<first two letters>.json, built by tools/build_dict.py.

const shards = new Map();
export const shardOf = w => w.slice(0, 2).replace(/[^a-z]/g, "_");

export function loadShard(name) {
  if (!shards.has(name)) {
    shards.set(name, fetch(`/dict/${name}.json`).then(r => (r.ok ? r.json() : { w: {}, f: {} })).catch(() => {
      shards.delete(name); // network hiccup: try again next time
      return { w: {}, f: {} };
    }));
  }
  return shards.get(name);
}

/* ---------------- word frequencies (how rare is a word?) ---------------- */
let FREQ = null;
export async function loadFreq() {
  FREQ ??= await (await fetch("/words.json")).json();
}
export const zipf = w => (FREQ?.[w] || 0) / 10;

export function difficulty(z) {
  return z < 2.5 ? 5 : z < 3.0 ? 4 : z < 3.5 ? 3 : z < 4.0 ? 2 : 1;
}

/** Guesses at the dictionary form, for words the form table doesn't know. */
export function variants(w) {
  const out = [w];
  const add = s => s.length > 2 && !out.includes(s) && out.push(s);
  if (w.endsWith("ies") || w.endsWith("ied")) add(w.slice(0, -3) + "y");
  if (w.endsWith("es")) add(w.slice(0, -2));
  if (w.endsWith("s") && !w.endsWith("ss")) add(w.slice(0, -1));
  for (const suf of ["ed", "ing", "er", "est", "ly", "ness"]) {
    if (w.endsWith(suf)) {
      const stem = w.slice(0, -suf.length);
      add(stem); add(stem + "e");
      if (/(.)\1$/.test(stem)) add(stem.slice(0, -1));
      if (stem.endsWith("i")) add(stem.slice(0, -1) + "y");
    }
  }
  if (w.startsWith("en") && w.length > 6) add(w.slice(2)); // "encrimsoned" -> "crimsoned"
  return out;
}

/** Shards needed to look up this word (its own and the shards of its guessed forms). */
export function shardsFor(word) {
  return [...new Set(variants(word.toLowerCase()).map(shardOf))];
}

/** Synchronous lookup; call after the shards from shardsFor() are loaded. */
export function lookupLoaded(word) {
  const w = word.toLowerCase().replace(/’/g, "'");
  const tryWord = x => {
    const sh = shards.get(shardOf(x));
    return sh && typeof sh.then !== "function" ? sh : null;
  };
  for (const v of variants(w)) {
    const sh = tryWord(v);
    if (!sh) continue;
    if (sh.w[v]) return { lemma: v, senses: sh.w[v] };
    const base = sh.f[v];
    if (base) {
      const bsh = tryWord(base);
      if (bsh?.w[base]) return { lemma: base, senses: bsh.w[base] };
      return { lemma: base, senses: null, needs: shardOf(base) };
    }
  }
  return null;
}

/** Load whatever is needed, then look up. */
export async function lookup(word) {
  const names = shardsFor(word);
  const loaded = await Promise.all(names.map(loadShard));
  names.forEach((n, i) => shards.set(n, loaded[i]));
  let res = lookupLoaded(word);
  if (res?.needs) {
    shards.set(res.needs, await loadShard(res.needs));
    res = lookupLoaded(word);
  }
  return res?.senses ? res : null;
}

/** Mark loaded shards as plain objects so lookupLoaded can use them. */
export async function ensureShards(names) {
  await Promise.all([...names].map(async n => shards.set(n, await loadShard(n))));
}

/* ---------------- picking the sense that fits the sentence ---------------- */
const STOP = new Set(("a an the and or but if of to in on at by for with from as is was were be been being it its this that these " +
  "those he she they them his her their i me my we our you your not no so than then there here which who whom what when where " +
  "into upon over under about such any some all each one more most very can could would should will shall may might must do " +
  "did does had has have having also only even just same other").split(" "));
const SUBJECTS = new Set("to i he she we they you will would could can cannot might must shall should did not never".split(" "));
const DETERMINERS = new Set("a an the this that these those his her its their my your our some any each every no".split(" "));
export const isStop = t => STOP.has(t.toLowerCase());
const stem = t => t.replace(/(ings?|edly|ed|es|s|ly)$/, "");

function tokens(text) {
  return (text.toLowerCase().match(/[a-z]+/g) || []).filter(t => t.length > 2 && !STOP.has(t)).map(stem);
}

/** Rough part-of-speech guess from the neighbouring words. */
export function posHint(prev, word, next) {
  const w = word.toLowerCase(), p = (prev || "").toLowerCase().replace(/[^a-z]/g, "");
  if (/ly$/.test(w) && w.length > 4) return "adverb";
  if (SUBJECTS.has(p)) return "verb";
  if (DETERMINERS.has(p)) {
    const n = (next || "").toLowerCase();
    const nextIsWord = /^[a-z]+$/.test(n) && !STOP.has(n);
    return /[,.;:!?)]$/.test(word) || !nextIsWord ? "noun" : "adjective";
  }
  if (/(ed|ing)$/.test(w) && p && !DETERMINERS.has(p)) return "verb";
  return null;
}

/**
 * Simplified Lesk: the sense whose definition, example and synonyms share the most words with the
 * surrounding text gets points (rarer shared words count more). WordNet lists senses most-common-first,
 * and that order is right most of the time, so earlier senses get a clear head start, and a sense that
 * matches the guessed part of speech gets a bonus.
 */
export function chooseSense(senses, context, pos, lemma = "", neighbors = []) {
  const self = new Set(tokens(lemma));
  const ctx = new Set(tokens(context).filter(t => !self.has(t)));
  const near = new Set(tokens(neighbors.join(" ")).filter(t => !self.has(t))); // the words right before and after
  // "the sublime", "the desolate or terrible": no noun sense exists, so it is being used as an adjective
  if (pos === "noun" && !senses.some(s => s[0] === "noun")) pos = "adjective";
  let best = 0, bestScore = -Infinity;
  senses.forEach(([spos, def, ex, syns, , parent], i) => {
    let score = 0;
    for (const t of new Set(tokens(`${def} ${ex} ${syns.join(" ")} ${parent}`))) {
      if (self.has(t)) continue;
      if (near.has(t)) score += 3;                                   // shares a word with its immediate neighbours
      else if (ctx.has(t)) score += zipf(t) && zipf(t) > 4.5 ? 0.5 : 1;
    }
    score += [1.5, 0.8, 0.4][i] ?? 0;             // prior: most common senses first
    if (pos) score += spos === pos ? 2 : -0.5;     // fits the guessed part of speech?
    if (score > bestScore) { bestScore = score; best = i; }
  });
  return best;
}
