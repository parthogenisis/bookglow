import { db } from "./db.js";
import { ANALYSIS_VERSION, analyzePage, findImage, pdfjs, renderCover } from "./analyze.js";
import { lookup, zipf, difficulty, loadFreq } from "./dictionary.js";
import { cleanAuthor, cleanTitle, fromFileName, goodMetaTitle } from "./titles.js";

const $ = (s, el = document) => el.querySelector(s);
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const store = {
  get: (k, d) => { try { return JSON.parse(localStorage.getItem("bookglow:" + k)) ?? d; } catch { return d; } },
  set: (k, v) => localStorage.setItem("bookglow:" + k, JSON.stringify(v)),
};
const strip = w => String(w).replace(/^[^\p{L}]+|[^\p{L}]+$/gu, "");

/* =========================== Running book =========================== */
// Your own sprite: put a horizontal sprite sheet at public/sprite/sprite.png and describe it in
// public/sprite/sprite.json, e.g. {"frames": 8, "frameWidth": 64, "frameHeight": 64, "fps": 12}.
// Without those files the built-in running book is used.
fetch("/sprite/sprite.json").then(r => (r.ok ? r.json() : null)).then(cfg => {
  if (!cfg?.frames) return;
  const { frames, frameWidth: w, frameHeight: h, fps = 12, scale = 1 } = cfg;
  const el = document.createElement("div");
  el.className = "sprite";
  Object.assign(el.style, {
    width: `${w * scale}px`, height: `${h * scale}px`, backgroundImage: "url(/sprite/sprite.png)",
    backgroundSize: `${frames * w * scale}px ${h * scale}px`, "--sprite-end": `-${frames * w * scale}px`,
    animation: `sprite-run ${frames / fps}s steps(${frames}) infinite`,
  });
  $("#runner svg").replaceWith(el);
}).catch(() => {});

let runnerTimer = 0;
function runner(on, text) {
  clearTimeout(runnerTimer);
  if (on) {
    $("#runner-text").textContent = text;
    runnerTimer = setTimeout(() => { $("#runner").hidden = false; }, 250); // don't flash for quick jobs
  } else {
    $("#runner").hidden = true;
  }
}

/* =========================== Library =========================== */

const adding = new Map(); // key -> {title, status, error}

// Shared library: PDFs in the GitHub repo (public/library/), listed in catalog.json at deploy time.
let catalogP = null;
const catalog = () => (catalogP ??= fetch("/library/catalog.json", { cache: "no-cache" }).then(r => (r.ok ? r.json() : { books: [] }))
  .then(c => c.books || []).catch(() => { catalogP = null; return []; }));

/** Read a PDF once to get what the library needs: page sizes, metadata, cover. */
async function makeManifest(data, fileName, extra = {}) {
  const task = pdfjs.getDocument({ data: data.slice() });
  try {
    const pdf = await task.promise;
    const meta = (await pdf.getMetadata().catch(() => null))?.info || {};
    const sizes = [];
    for (let i = 1; i <= pdf.numPages; i++) {
      const vp = (await pdf.getPage(i)).getViewport({ scale: 1 });
      sizes.push([Math.round(vp.width * 10) / 10, Math.round(vp.height * 10) / 10]);
    }
    const slug = fileName.replace(/\.pdf$/i, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 50) || "book";
    return {
      id: `${slug}-${Math.random().toString(36).slice(2, 8)}`,
      // clean titles: prefer a real built-in title, otherwise tidy up the file name ("crime_and_punishment (z-lib)")
      title: goodMetaTitle(meta.Title) ? cleanTitle(meta.Title) : fromFileName(fileName.split("/").pop()).title,
      author: cleanAuthor(meta.Author) || fromFileName(fileName.split("/").pop()).author, pages: pdf.numPages, sizes, prepared: 0,
      created: new Date().toISOString(), cover: await renderCover(pdf), ...extra,
    };
  } finally {
    await task.destroy();
  }
}

const lib = { view: "shared", sort: "added", group: "none", q: "" };
const VIEWS = {
  shared: { title: "Shared library", sub: "Books anyone can read. Pick one to start.", sort: "author", group: "author",
            empty: "No shared books yet." },
  mine: { title: "My books", sub: "Your own PDFs, stored privately in this browser.", sort: "added", group: "none",
          empty: "No books yet. Drop a PDF above to get started." },
};
function setView(view) {
  lib.view = view;
  const v = VIEWS[view];
  lib.sort = store.get(`sort:${view}`, v.sort);
  lib.group = store.get(`group:${view}`, v.group);
  $("#sort").value = lib.sort;
  $("#group").value = lib.group;
  $("#lib-title").textContent = v.title;
  $("#lib-sub").textContent = v.sub;
  $("#drop").hidden = view !== "mine";
  $("#search").placeholder = view === "mine" ? "Search your books" : "Search titles and authors";
}
const progressOf = b => (b.pages > 1 ? Math.min(1, (b.lastPage || 0) / (b.pages - 1)) : b.lastRead ? 1 : 0);
const statusOf = b => (!b.lastRead ? "Not started" : progressOf(b) >= 0.97 ? "Finished" : "Reading");
const SORTS = {
  added: (a, b) => b.created.localeCompare(a.created),
  read: (a, b) => (b.lastRead || "").localeCompare(a.lastRead || "") || SORTS.added(a, b),
  title: (a, b) => a.title.localeCompare(b.title),
  author: (a, b) => (a.author || "~").localeCompare(b.author || "~") || a.title.localeCompare(b.title),
  progress: (a, b) => progressOf(b) - progressOf(a),
};

function bookCard(b) {
  const pct = Math.round(progressOf(b) * 100);
  return `
    <div class="book" data-id="${esc(b.id)}">
      <div class="cover">${b.cover ? `<img src="${b.cover}" alt="">` : `<div class="ph">${esc(b.title)}</div>`}</div>
      <h3>${esc(b.title)}</h3>
      <div class="meta">${b.shared ? `<span class="badge">Shared</span> ` : ""}${b.author ? esc(b.author) + " · " : ""}${
        b.notDownloaded ? (b.size < 1e6 ? `${Math.ceil(b.size / 1e3)} KB` : `${(b.size / 1e6).toFixed(1)} MB`) : `${b.pages} pages`}${b.lastRead ? ` · ${pct}% read` : ""}</div>
      ${b.lastRead ? `<div class="bar-track"><div class="bar-fill" style="width:${pct}%"></div></div>` : ""}
      <div class="actions">${b.notDownloaded ? "" : `<a href="#" data-act="delete">${b.shared ? "Remove download" : "Delete"}</a>`}</div>
    </div>`;
}

const countLabel = n => (n ? `${n} book${n === 1 ? "" : "s"}` : "");

async function loadLibrary() {
  const q = lib.q.toLowerCase();
  const local = (await db.all("books")).map(b => b.manifest);
  const have = new Set(local.map(b => b.id));
  const shared = (await catalog()).filter(c => !have.has(c.id))
    .map(c => ({ ...c, shared: true, notDownloaded: true, created: "", pages: 0 }));
  const all = [...local, ...shared];
  $("#shared-count").textContent = countLabel(all.filter(b => b.shared).length);
  $("#mine-count").textContent = countLabel(all.filter(b => !b.shared).length);
  const books = all.filter(b => (lib.view === "shared") === !!b.shared)
    .filter(b => !q || `${b.title} ${b.author}`.toLowerCase().includes(q))
    .sort(SORTS[lib.sort] || SORTS.added);
  $("#jobs").innerHTML = [...adding.values()].map(j => `
    <div class="job ${j.error ? "error" : ""}"><div class="job-top">
      <span><b>${esc(j.title)}</b></span>
      <span class="muted">${j.error ? "Failed: " + esc(j.error) : "Adding…"}</span>
    </div></div>`).join("");
  let html;
  if (lib.group === "none") {
    html = `<div class="shelf">${books.map(bookCard).join("")}</div>`;
  } else {
    const groups = new Map();
    const order = lib.group === "status" ? ["Reading", "Not started", "Finished"] : lib.group === "source" ? ["Shared library", "My books"] : [];
    order.forEach(g => groups.set(g, []));
    for (const b of books) {
      const g = lib.group === "author" ? b.author || "Unknown author" : lib.group === "source" ? (b.shared ? "Shared library" : "My books") : statusOf(b);
      if (!groups.has(g)) groups.set(g, []);
      groups.get(g).push(b);
    }
    const keys = [...groups.keys()].filter(k => groups.get(k).length);
    if (lib.group === "author") keys.sort((a, b) => a.localeCompare(b));
    html = keys.map(k => `<h2 class="group-title">${esc(k)} <span class="muted small">${groups.get(k).length}</span></h2>
      <div class="shelf">${groups.get(k).map(bookCard).join("")}</div>`).join("");
  }
  $("#shelf").innerHTML = html;
  $("#empty").textContent = VIEWS[lib.view].empty;
  $("#empty").hidden = books.length > 0 || adding.size > 0 || !!q;
  runner(adding.size > 0, "Adding your book…");
}

async function addFile(file) {
  if (!file) return;
  if (!/\.pdf$/i.test(file.name) && file.type !== "application/pdf") return alert("Please choose a PDF file.");
  const key = crypto.randomUUID();
  adding.set(key, { title: file.name.replace(/\.pdf$/i, "") });
  loadLibrary();
  try {
    const data = new Uint8Array(await file.arrayBuffer());
    const manifest = await makeManifest(data, file.name);
    await db.put("pdfs", manifest.id, new Blob([data], { type: "application/pdf" }));
    await db.put("books", manifest.id, { manifest });
    adding.delete(key);
  } catch (e) {
    console.error(e);
    adding.get(key).error = /Invalid PDF/i.test(e.message) ? "This file isn't a readable PDF." : e.message;
    setTimeout(() => { adding.delete(key); loadLibrary(); }, 8000);
  }
  loadLibrary();
}

$("#sort").addEventListener("change", e => { lib.sort = e.target.value; store.set(`sort:${lib.view}`, lib.sort); loadLibrary(); });
$("#group").addEventListener("change", e => { lib.group = e.target.value; store.set(`group:${lib.view}`, lib.group); loadLibrary(); });
$("#search").addEventListener("input", e => { lib.q = e.target.value.trim(); loadLibrary(); });

$("#file").addEventListener("change", e => { [...e.target.files].forEach(addFile); e.target.value = ""; });
const drop = $("#drop");
["dragenter", "dragover"].forEach(t => drop.addEventListener(t, e => { e.preventDefault(); drop.classList.add("over"); }));
["dragleave", "drop"].forEach(t => drop.addEventListener(t, e => { e.preventDefault(); drop.classList.remove("over"); }));
drop.addEventListener("drop", e => [...e.dataTransfer.files].forEach(addFile));

$("#shelf").addEventListener("click", async e => {
  const el = e.target.closest(".book");
  if (!el) return;
  e.preventDefault();
  const id = el.dataset.id;
  if (e.target.dataset.act === "delete") {
    const shared = id.startsWith("shared-");
    if (confirm(shared ? "Remove the downloaded copy? It stays in the shared library." : "Delete this book from this browser?")) {
      await Promise.all([db.del("books", id), db.del("pdfs", id), db.delRange("pages", `${id}:`, `${id}:￿`)]);
      loadLibrary();
    }
  } else {
    location.hash = "#/book/" + id;
  }
});

/* =========================== Reader =========================== */

const R = {
  id: null, manifest: null, task: null, pdf: null,
  data: [],              // analysed pages (filled as we go)
  pending: new Map(),    // page index -> promise
  current: 0, session: 0,
  level: store.get("level", 3),
  width: store.get("width", 760),
  observer: null, rendered: new Map(), waiting: new Set(),
};

async function downloadShared(id) {
  const entry = (await catalog()).find(c => c.id === id);
  if (!entry) return;
  runner(true, "Fetching book…");
  try {
    const r = await fetch(entry.file);
    if (!r.ok) throw new Error("Could not download this book.");
    const data = new Uint8Array(await r.arrayBuffer());
    const manifest = await makeManifest(data, decodeURIComponent(entry.file), { id, title: entry.title, author: entry.author, shared: true });
    await db.put("pdfs", id, new Blob([data], { type: "application/pdf" }));
    await db.put("books", id, { manifest });
  } finally {
    runner(false);
  }
}

async function openBook(id) {
  if (id.startsWith("shared-") && !(await db.get("books", id))) await downloadShared(id);
  const [book, blob] = await Promise.all([db.get("books", id), db.get("pdfs", id)]);
  if (!book || !blob) throw new Error("This book is not in this browser.");
  await R.task?.destroy();
  const session = ++R.session;
  Object.assign(R, { id, manifest: book.manifest, data: [], pending: new Map(), rendered: new Map(), current: 0 });
  R.task = pdfjs.getDocument({ data: new Uint8Array(await blob.arrayBuffer()) });
  R.pdf = await R.task.promise;

  $("#library").hidden = true;
  $("#home").hidden = true;
  $("#reader").hidden = false;
  const m = book.manifest;
  document.title = m.title + " · BookGlow";
  $("#book-title").textContent = m.title + (m.author ? " — " + m.author : "");

  const box = $("#pages");
  box.innerHTML = "";
  box.style.setProperty("--page-w", R.width + "px");
  R.observer?.disconnect();
  R.observer = new IntersectionObserver(entries => {
    for (const en of entries) {
      if (!en.isIntersecting) continue;
      const i = +en.target.dataset.i;
      renderPage(en.target);
      if (!R.data[i]) { R.waiting.add(i); runner(true, "Finding hard words…"); }
      ensurePage(i).then(() => session === R.session && buildLayer(en.target)).catch(console.error)
        .finally(() => { R.waiting.delete(i); if (!R.waiting.size) runner(false); });
    }
  }, { root: box, rootMargin: "1000px 0px" });

  m.sizes.forEach(([w, h], i) => {
    const el = document.createElement("div");
    el.className = "page";
    el.dataset.i = i;
    el.style.aspectRatio = `${w} / ${h}`;
    el.innerHTML = `<canvas></canvas><div class="num">${i + 1}</div>`;
    box.appendChild(el);
    R.observer.observe(el);
  });

  const saved = Math.min(store.get("pos:" + id, 0), m.pages - 1);
  requestAnimationFrame(() => { box.children[saved]?.scrollIntoView(); onScroll(); wakeUnderlines(); });
  background(session, saved);
}

/** Analyse a page once: from the cache if we've seen it, otherwise now. */
function ensurePage(i) {
  if (R.data[i]) return Promise.resolve(R.data[i]);
  if (!R.pending.has(i)) {
    const id = R.id, pdf = R.pdf;
    R.pending.set(i, (async () => {
      let page = await db.get("pages", `${id}:${i}`);
      if (!page || page.v !== ANALYSIS_VERSION) {
        page = await analyzePage(pdf, i);
        await db.put("pages", `${id}:${i}`, page);
      }
      if (R.id === id) R.data[i] = page;
      return page;
    })());
  }
  return R.pending.get(i);
}

/** Quietly prepare the rest of the book, starting where the reader is. */
async function background(session, start) {
  const n = R.manifest.pages;
  const order = [...Array(n).keys()].map(k => (start + k) % n);
  const ind = $("#prep");
  let done = 0;
  for (const i of order) {
    if (session !== R.session) return;
    try { await ensurePage(i); } catch (e) { console.warn("page", i + 1, e); }
    done++;
    ind.textContent = done < n ? `Preparing words… ${Math.round(done / n * 100)}%` : "";
    if (done % 10 === 0 || done === n) {
      R.manifest.prepared = Math.max(R.manifest.prepared || 0, done);
      db.put("books", R.id, { manifest: R.manifest });
    }
    await new Promise(r => (window.requestIdleCallback ? requestIdleCallback(r, { timeout: 200 }) : setTimeout(r, 0)));
  }
}

async function renderPage(pageEl) {
  const i = +pageEl.dataset.i;
  const want = Math.round(pageEl.clientWidth * Math.min(devicePixelRatio || 1, 2.5));
  if (R.rendered.get(i) >= want) return;
  R.rendered.set(i, want);
  const page = await R.pdf.getPage(i + 1);
  const vp = page.getViewport({ scale: want / page.getViewport({ scale: 1 }).width });
  const canvas = document.createElement("canvas");
  canvas.width = vp.width; canvas.height = vp.height;
  await page.render({ canvasContext: canvas.getContext("2d"), viewport: vp, canvas }).promise;
  pageEl.querySelector("canvas").replaceWith(canvas);
}

function buildLayer(pageEl) {
  const i = +pageEl.dataset.i, page = R.data[i];
  if (!page || pageEl.querySelector(".layer")) return;
  const layer = document.createElement("div");
  layer.className = "layer";
  const frag = document.createDocumentFragment();
  page.words.forEach(([x0, y0, x1, y1, , key], wi) => {
    const s = document.createElement("span");
    s.className = "w";
    s.dataset.wi = wi;
    s.style.cssText = `left:${x0 / 10}%;top:${y0 / 10}%;width:${(x1 - x0) / 10}%;height:${(y1 - y0) / 10}%`;
    const entry = key && page.entries[key];
    if (entry) {
      s.classList.add("hw");
      s.dataset.key = key;
      s.dataset.l = entry.difficulty;
      if (entry.difficulty >= R.level) s.classList.add("show");
    }
    frag.appendChild(s);
  });
  layer.appendChild(frag);
  pageEl.appendChild(layer);
  if (i === R.current) renderSide();
}

const entryFor = span => R.data[span.closest(".page").dataset.i]?.entries[span.dataset.key];

function applyLevel() {
  $("#level").value = R.level;
  $("#level-out").textContent = R.level + "+";
  document.querySelectorAll(".w.hw").forEach(s => s.classList.toggle("show", +s.dataset.l >= R.level));
  renderSide();
}

let scrollRaf = 0;
function onScroll() {
  cancelAnimationFrame(scrollRaf);
  scrollRaf = requestAnimationFrame(() => {
    const box = $("#pages");
    const probe = box.getBoundingClientRect().top + box.clientHeight / 3;
    let cur = 0;
    for (const el of box.children) {
      if (el.getBoundingClientRect().top <= probe) cur = +el.dataset.i; else break;
    }
    const n = R.manifest?.pages ?? 0;
    $("#page-ind").textContent = `${cur + 1} / ${n}`;
    const max = box.scrollHeight - box.clientHeight;
    $("#progress i").style.width = (max > 0 ? (box.scrollTop / max) * 100 : 100) + "%";
    if (cur !== R.current || !R.manifest.lastRead) {
      R.current = cur;
      store.set("pos:" + R.id, cur);
      renderSide();
      saveReading();
    }
  });
}
let saveTimer = 0;
function saveReading() {
  clearTimeout(saveTimer);
  const id = R.id, manifest = R.manifest, page = R.current;
  if (!id || !manifest) return;
  saveTimer = setTimeout(() => {
    Object.assign(manifest, { lastPage: page, lastRead: new Date().toISOString() });
    db.put("books", id, { manifest });
  }, 800);
}

// The toolbar slides away while you read down the page, and comes back when you scroll up or move to the top.
let lastTop = 0;
$("#pages").addEventListener("scroll", e => {
  hideCard(true);
  onScroll();
  const t = e.target.scrollTop;
  if (Math.abs(t - lastTop) > 30) { $("#reader").classList.toggle("chrome-hidden", t > lastTop && t > 120); lastTop = t; }
}, { passive: true });
$("#reader").addEventListener("mousemove", e => { if (e.clientY < 70) $("#reader").classList.remove("chrome-hidden"); });

// Underlines fade when you're not using them:
//  - after 1.2 s with the mouse on the page but away from the underlined words
//  - after 3.2 s otherwise (mouse elsewhere, or after a tap on a touch screen)
// Hovering an underlined word brings them back straight away.
let quietTimer = 0, awayTimer = 0;
const quiet = () => $("#pages").classList.add("quiet");
function wakeUnderlines() {
  $("#pages").classList.remove("quiet");
  clearTimeout(quietTimer);
  clearTimeout(awayTimer);
  awayTimer = 0;
  quietTimer = setTimeout(quiet, 3200);
}
$("#pages").addEventListener("pointermove", e => {
  if (e.pointerType !== "mouse") return;
  if (e.target.closest(".w.hw")) return wakeUnderlines();
  // away from the hard words: start the 1.2 s countdown once (moving around doesn't restart it)
  if (!awayTimer && !$("#pages").classList.contains("quiet")) awayTimer = setTimeout(() => { awayTimer = 0; quiet(); }, 1200);
});
$("#pages").addEventListener("touchstart", wakeUnderlines, { passive: true });

function renderSide() {
  if ($("#side").hidden || !R.manifest) return;
  const page = R.data[R.current];
  if (!page) { $("#side-list").innerHTML = `<li><span>Preparing this page…</span></li>`; return; }
  const seen = new Set(), items = [];
  for (const w of page.words) {
    const key = w[5], e = key && page.entries[key];
    if (e && !seen.has(key) && e.difficulty >= R.level) { seen.add(key); items.push([key, e]); }
  }
  $("#side-list").innerHTML = items.length ? items.map(([k, e]) => `
    <li data-key="${esc(k)}"><b>${esc(e.word)}</b> <i class="muted">${esc(e.pos)}</i><span>${esc(e.meaning)}</span></li>`).join("")
    : `<li><span>No words at this level on this page.</span></li>`;
}

$("#side-list").addEventListener("click", e => {
  const li = e.target.closest("li[data-key]");
  if (!li) return;
  const span = $("#pages").children[R.current].querySelector(`.w[data-key="${CSS.escape(li.dataset.key)}"]`);
  if (span) showCard(entryFor(span), span);
});

/* =========================== Hover card =========================== */

const card = $("#card");
let showTimer = 0, hideTimer = 0, activeSpan = null;
const imageCache = new Map();

function getImage(queries, match) {
  const key = "v2|" + queries.join("|");
  if (!imageCache.has(key)) {
    imageCache.set(key, (async () => {
      const cached = await db.get("images", key);
      if (cached !== undefined) return cached;
      let found = null;
      for (const q of queries) if ((found = await findImage(q, match))) break;
      db.put("images", key, found);
      return found;
    })().catch(() => { imageCache.delete(key); return null; }));
  }
  return imageCache.get(key);
}

function setImage(img) {
  card.classList.toggle("has-img", !!img);
  $(".card-bg", card).style.backgroundImage = img ? `url("${img.url}")` : "";
  const src = $(".card-src", card);
  src.hidden = !img;
  if (img) src.href = img.source;
}

function showCard(entry, span, { lookup = false } = {}) {
  if (!entry) return;
  clearTimeout(hideTimer);
  activeSpan?.classList.remove("active");
  activeSpan = span;
  span.classList.add("active");

  setImage(null);
  card.classList.toggle("lookup", lookup);
  $(".card-word", card).textContent = strip(entry.word);
  $(".card-pos", card).textContent = entry.pos || "";
  $(".card-meaning", card).textContent = entry.meaning;
  $(".card-example", card).textContent = entry.example ? `“${entry.example}”` : "";
  $(".card-more", card).innerHTML = (entry.others || []).length
    ? `<div class="label">Other meanings</div>` + entry.others.map(([p, d]) => `<div><i>${esc(p)}</i> ${esc(d)}</div>`).join("")
    : "";
  $(".card-level", card).textContent = "Difficulty " + "●".repeat(entry.difficulty) + "○".repeat(5 - entry.difficulty);
  card.hidden = false;
  place(span);

  if (entry.picturable && entry.image_query) {
    getImage(entry.image_queries?.length ? entry.image_queries : [entry.image_query], entry.image_match || []).then(img => {
      if (activeSpan === span && img) { setImage(img); place(span); }
    });
  }
}

const isPhone = matchMedia("(max-width: 760px)");
function place(span) {
  card.style.animation = "none"; void card.offsetWidth; card.style.animation = "";
  if (isPhone.matches) return; // shown as a bottom sheet by CSS
  const r = span.getBoundingClientRect();
  const cw = card.offsetWidth, ch = card.offsetHeight;
  const left = Math.min(Math.max(8, r.left + r.width / 2 - cw / 2), innerWidth - cw - 8);
  let top = r.bottom + 10;
  if (top + ch > innerHeight - 8) top = Math.max(8, r.top - ch - 10);
  card.style.left = left + "px";
  card.style.top = top + "px";
}

function hideCard(now = false) {
  clearTimeout(showTimer);
  clearTimeout(hideTimer);
  const go = () => { card.hidden = true; activeSpan?.classList.remove("active"); activeSpan = null; };
  now ? go() : (hideTimer = setTimeout(go, 220));
}

const pagesBox = $("#pages");
// Hover is for real mice only; on touch screens a tap opens the card (see "click" below).
pagesBox.addEventListener("pointerover", e => {
  if (e.pointerType !== "mouse") return;
  const span = e.target.closest(".w.hw");
  if (!span) return;
  clearTimeout(showTimer);
  if (span === activeSpan) return clearTimeout(hideTimer);
  showTimer = setTimeout(() => showCard(entryFor(span), span), 140);
});
pagesBox.addEventListener("pointerout", e => {
  if (e.pointerType === "mouse" && e.target.closest(".w.hw")) { clearTimeout(showTimer); hideCard(); }
});
pagesBox.addEventListener("click", e => { // phones and tablets: tap instead of hover
  const span = e.target.closest(".w.hw");
  if (span) showCard(entryFor(span), span);
});
// Tap anywhere else to close the card (phones have no "mouse leaves").
document.addEventListener("click", e => {
  if (!card.hidden && !card.contains(e.target) && !e.target.closest(".w.hw, #side-list li")) hideCard(true);
});
card.addEventListener("pointerenter", e => e.pointerType === "mouse" && clearTimeout(hideTimer));
card.addEventListener("pointerleave", e => e.pointerType === "mouse" && hideCard());

// Double-click any other word to look it up in the built-in dictionary.
pagesBox.addEventListener("dblclick", async e => {
  const span = e.target.closest(".w");
  if (!span || span.classList.contains("hw")) return;
  const page = R.data[span.closest(".page").dataset.i];
  const word = strip(page?.words[span.dataset.wi]?.[4] || "");
  if (!word) return;
  await loadFreq();
  const res = await lookup(word);
  if (!res) return showCard({ word, pos: "", meaning: "Not in the dictionary.", difficulty: 1 }, span, { lookup: true });
  const [[pos, def, ex, , vis], ...rest] = res.senses;
  showCard({
    word: res.lemma, pos, meaning: def[0].toUpperCase() + def.slice(1), example: ex,
    others: rest.slice(0, 2).map(s => [s[0], s[1]]), difficulty: difficulty(Math.max(zipf(word.toLowerCase()), zipf(res.lemma))),
    picturable: !!vis, image_query: vis ? res.lemma : "",
  }, span, { lookup: true });
});

document.addEventListener("keydown", e => { if (e.key === "Escape") hideCard(true); });

/* =========================== Controls & routing =========================== */

$("#level").addEventListener("input", e => { R.level = +e.target.value; store.set("level", R.level); applyLevel(); });
const zoom = d => {
  const anchor = R.current;
  R.width = Math.min(1400, Math.max(480, R.width + d));
  store.set("width", R.width);
  $("#pages").style.setProperty("--page-w", R.width + "px");
  $("#pages").children[anchor]?.scrollIntoView();
  for (const el of $("#pages").children) {
    const r = el.getBoundingClientRect();
    if (r.bottom > -1000 && r.top < innerHeight + 1000) renderPage(el);
  }
};
$("#zoom-in").addEventListener("click", () => zoom(80));
$("#zoom-out").addEventListener("click", () => zoom(-80));
$("#toggle-side").addEventListener("click", () => {
  const side = $("#side");
  side.hidden = !side.hidden;
  $("#toggle-side").classList.toggle("on", !side.hidden);
  store.set("side", !side.hidden);
  renderSide();
});
if (store.get("side", false)) { $("#side").hidden = false; $("#toggle-side").classList.add("on"); }
$("#back").addEventListener("click", () => { location.hash = "#/" + (R.manifest?.shared ? "shared" : "mine"); });

const THEMES = ["light", "sepia", "dark"];
function setTheme(t) {
  document.body.dataset.theme = t;
  $("#theme").textContent = { light: "Light", sepia: "Sepia", dark: "Dark" }[t];
  store.set("theme", t);
}
setTheme(store.get("theme", "light"));
$("#theme").addEventListener("click", () => setTheme(THEMES[(THEMES.indexOf(document.body.dataset.theme) + 1) % 3]));

function goTo(i) {
  const el = $("#pages").children[Math.max(0, Math.min(i, R.manifest.pages - 1))];
  el?.scrollIntoView({ behavior: "smooth" });
}
$("#page-ind").addEventListener("click", () => {
  const n = parseInt(prompt(`Go to page (1–${R.manifest.pages}):`, R.current + 1), 10);
  if (n) goTo(n - 1);
});
document.addEventListener("keydown", e => {
  if ($("#reader").hidden || e.target.matches("input, select, textarea") || e.metaKey || e.ctrlKey) return;
  const box = $("#pages"), step = box.clientHeight * 0.85;
  const keys = {
    ArrowDown: () => box.scrollBy({ top: 80 }), ArrowUp: () => box.scrollBy({ top: -80 }),
    PageDown: () => box.scrollBy({ top: step, behavior: "smooth" }), PageUp: () => box.scrollBy({ top: -step, behavior: "smooth" }),
    " ": () => box.scrollBy({ top: e.shiftKey ? -step : step, behavior: "smooth" }),
    ArrowRight: () => goTo(R.current + 1), ArrowLeft: () => goTo(R.current - 1),
    Home: () => goTo(0), End: () => goTo(R.manifest.pages - 1),
    "+": () => zoom(80), "=": () => zoom(80), "-": () => zoom(-80),
  };
  if (keys[e.key]) { e.preventDefault(); keys[e.key](); }
});

function route() {
  hideCard(true);
  const m = location.hash.match(/^#\/book\/([a-z0-9-]+)$/);
  if (m) {
    openBook(m[1]).catch(err => { alert("Could not open this book: " + err.message); location.hash = "#/"; });
    return;
  }
  R.session++; // stops background work for the closed book
  R.id = null;
  R.waiting.clear();
  runner(false);
  document.title = "BookGlow";
  $("#reader").hidden = true;
  const view = { "#/shared": "shared", "#/mine": "mine" }[location.hash];
  $("#home").hidden = !!view;
  $("#library").hidden = !view;
  if (view) setView(view);
  loadLibrary();
}
window.addEventListener("hashchange", route);
applyLevel();
route();
setTimeout(() => $("#intro")?.remove(), 1500); // the intro is purely decorative; gone after 1.5 s
