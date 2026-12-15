// Turns messy file names and PDF metadata into clean book titles and author names.
// Used by the browser (uploads) and by tools/build-catalog.mjs (shared library).

const SMALL = new Set("a an and as at but by for from in into nor of on or over the to up with vs via".split(" "));
const JUNK_BRACKET = /[([{][^)\]}]*(lib|drive|ebook|e-book|epub|mobi|pdf|www|\.com|\.org|\.net|retail|scan|ocr|converted|kindle|z-?lib|libgen|annas?|v\d|copy|final|draft)[^)\]}]*[)\]}]/gi;
const JUNK_WORDS = /\b(v\d+(\.\d+)?|pdfdrive|z-?lib(rary)?|libgen|ebook|e-book|epub|mobi|retail|ocr|scan(ned)?|www\.[^\s]+|[a-z0-9-]+\.(com|org|net))\b/gi;
const JUNK_META = /^(untitled|unknown|document\d*|doc\d*|title|book\d*|none|null|microsoft word|print|pdf|output|scan|img[\d_]*|\d+)$/i;

export function titleCase(s) {
  return s.toLowerCase().split(" ").map((w, i, all) =>
    i > 0 && i < all.length - 1 && SMALL.has(w) ? w : w.replace(/(^|[-'’(])(\p{L})/gu, (m, a, b) => a + b.toUpperCase())).join(" ");
}

/** "crime_and_punishment (z-lib.org)" -> "Crime and Punishment" */
export function cleanTitle(raw) {
  let t = String(raw || "")
    .replace(/\.(pdf|epub|mobi|docx?|txt|indd|qxd)$/i, "")
    .replace(/^microsoft (word|powerpoint) -\s*/i, "")
    .replace(/\.(docx?|indd|qxd)$/i, "")
    .replace(JUNK_BRACKET, " ")
    .replace(/[_+]+/g, " ")
    .replace(/(?<=\w)\.(?=\w{2,})/g, " ")       // dots used as spaces: "the.stranger"
    .replace(JUNK_WORDS, " ")
    .replace(/\s+/g, " ")
    .replace(/^[\s\-–—:.,]+|[\s\-–—:.,(]+$/g, "")
    .trim();
  if (!t) return "";
  const letters = t.replace(/[^\p{L}]/gu, "");
  if (letters && (letters === letters.toUpperCase() || letters === letters.toLowerCase())) t = titleCase(t);
  return t;
}

/** "DOSTOEVSKY, FYODOR" -> "Fyodor Dostoevsky" */
export function cleanAuthor(raw) {
  let a = cleanTitle(raw).replace(/\s*\(.*?\)\s*/g, " ").trim();
  if (!a || JUNK_META.test(a) || /^(admin|user|owner|author|administrator|[a-z]+\d+)$/i.test(a)) return "";
  const m = a.match(/^([^,]+),\s*([^,]+)$/); // "Last, First"
  if (m) a = `${m[2]} ${m[1]}`;
  return a;
}

/** Is a PDF's built-in title worth using? */
export function goodMetaTitle(t) {
  const c = cleanTitle(t);
  return c.length >= 2 && !JUNK_META.test(c) && !/^(microsoft|adobe|untitled)/i.test(c) && !/\.(docx?|indd|qxd|tmp)$/i.test(String(t));
}

/** Title and author from a file name like "Albert Camus - The Stranger.pdf" (or just "The Stranger.pdf"). */
export function fromFileName(name, folderAuthor = "") {
  const base = String(name).replace(/\.pdf$/i, "");
  const parts = base.split(/\s+[-–—]\s+/);
  let author = folderAuthor, title = base;
  if (parts.length > 1) {
    const first = cleanAuthor(parts[0]);
    // "Author - Title" (if the folder already names the author, drop it from the title)
    if (!folderAuthor || first.toLowerCase() === cleanAuthor(folderAuthor).toLowerCase()) {
      author = folderAuthor || first;
      title = parts.slice(1).join(" - ");
    }
  }
  return { title: cleanTitle(title) || cleanTitle(base) || "Untitled", author: cleanAuthor(author) };
}
