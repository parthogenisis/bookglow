import { db } from "./db.js";
import { convertPdf, fromRbook, toRbook, pdfjs } from "./convert.js";

const $ = (s, el = document) => el.querySelector(s);
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const store = {
  get: (k, d) => { try { return JSON.parse(localStorage.getItem("bookglow:" + k)) ?? d; } catch { return d; } },
  set: (k, v) => localStorage.setItem("bookglow:" + k, JSON.stringify(v)),
};

/* =========================== Server status =========================== */

let server = { backend: null, password: false };
const serverReady = fetch("/api/explain").then(r => r.json()).then(s => { server = s; }).catch(() => {}).then(() => {
  const note = $("#backend-note"), setup = $("#setup");
  if (server.backend) {
    note.textContent = `Hard words are explained by ${server.backend === "gemini" ? "Google Gemini" : "your LLM"} (${server.model}). Keep this tab open while a book converts.`;
  } else {
    setup.hidden = false;
    setup.innerHTML = `<b>One setup step left:</b> no model is configured. In Vercel, open your project → <b>Settings → Environment Variables</b>,
      add <code>GEMINI_API_KEY</code> (free key from aistudio.google.com/apikey), then <b>Redeploy</b>.
      You can still import <code>.rbook</code> files and read.`;
  }
});

function password() {
  if (!server.password) return null;
  let p = store.get("password", null);
  if (!p) {
    p = prompt("This BookGlow is password-protected. Enter the app password:");
    if (p) store.set("password", p);
  }
  return p;
}

/* =========================== Library =========================== */

const jobs = new Map(); // id -> {title, stage, percent, detail, status, error, warn}
const WEIGHTS = { "Reading pages": [0, 10], "Explaining hard words": [10, 90], "Finding pictures": [90, 100] };

async function loadLibrary() {
  const books = (await db.all("books")).sort((a, b) => b.manifest.created.localeCompare(a.manifest.created));
  renderJobs();
  $("#shelf").innerHTML = books.map(({ manifest: b }) => `
    <div class="book" data-id="${esc(b.id)}">
      <div class="cover">${b.cover ? `<img src="${b.cover}" alt="">` : `<div class="ph">${esc(b.title)}</div>`}</div>
      <h3>${esc(b.title)}</h3>
      <div class="meta">${b.author ? esc(b.author) + " · " : ""}${b.pages} pages · ${b.glossary_entries} words explained</div>
      <div class="actions">
        <a href="#" data-act="download">Download .rbook</a>
        <a href="#" data-act="delete">Delete</a>
      </div>
    </div>`).join("");
  $("#empty").hidden = books.length > 0 || jobs.size > 0;
}

function renderJobs() {
  $("#jobs").innerHTML = [...jobs.values()].map(j => `
    <div class="job ${j.status === "error" ? "error" : ""}">
      <div class="job-top">
        <span><b>${esc(j.title)}</b></span>
        <span class="muted">${j.status === "error" ? "Failed: " + esc(j.error)
          : j.status === "done" ? "Ready" : `${esc(j.stage)} ${esc(j.detail)}`}</span>
      </div>
      ${j.status === "error" ? "" : `<div class="bar-track"><div class="bar-fill" style="width:${j.percent}%"></div></div>`}
      ${j.warn ? `<div class="warn">${esc(j.warn)}</div>` : ""}
    </div>`).join("");
}

async function addFile(file) {
  if (!file) return;
  try {
    if (/\.rbook$/i.test(file.name)) {
      const book = await fromRbook(file);
      await saveBook(book);
      return loadLibrary();
    }
    if (!/\.pdf$/i.test(file.name) && file.type !== "application/pdf") throw new Error("Please choose a PDF or .rbook file.");
  } catch (e) {
    return alert(e.message);
  }
  await serverReady;
  if (!server.backend) return alert("No model is configured yet. See the setup note on the page.");

  const key = crypto.randomUUID();
  const job = { title: file.name.replace(/\.pdf$/i, ""), stage: "Starting", percent: 0, detail: "", status: "working" };
  jobs.set(key, job);
  loadLibrary();
  window.addEventListener("beforeunload", warnLeave);
  try {
    const book = await convertPdf(file, {
      password: password(),
      progress(stage, done, total) {
        const [lo, hi] = WEIGHTS[stage] || [0, 100];
        Object.assign(job, { stage, detail: `${done} / ${total}`, percent: Math.round(lo + (hi - lo) * done / Math.max(total, 1)), warn: "" });
        renderJobs();
      },
      onWait(msg) { job.warn = msg; renderJobs(); },
    });
    await saveBook(book);
    Object.assign(job, { status: "done", percent: 100,
      warn: book.manifest.failed_chunks ? `${book.manifest.failed_chunks} part(s) of the book could not be explained.` : "" });
    setTimeout(() => { jobs.delete(key); loadLibrary(); }, 4000);
  } catch (e) {
    console.error(e);
    if (/password/i.test(e.message)) store.set("password", null);
    Object.assign(job, { status: "error", error: e.message });
  } finally {
    if (![...jobs.values()].some(j => j.status === "working")) window.removeEventListener("beforeunload", warnLeave);
    loadLibrary();
  }
}
function warnLeave(e) { e.preventDefault(); e.returnValue = ""; }

async function saveBook({ manifest, pages, glossary, pdf }) {
  await db.put("pdfs", manifest.id, pdf);
  await db.put("books", manifest.id, { manifest, pages, glossary });
}

$("#file").addEventListener("change", e => { [...e.target.files].forEach(addFile); e.target.value = ""; });
$("#file").multiple = true;
const drop = $("#drop");
["dragenter", "dragover"].forEach(t => drop.addEventListener(t, e => { e.preventDefault(); drop.classList.add("over"); }));
["dragleave", "drop"].forEach(t => drop.addEventListener(t, e => { e.preventDefault(); drop.classList.remove("over"); }));
drop.addEventListener("drop", e => [...e.dataTransfer.files].forEach(addFile));

$("#shelf").addEventListener("click", async e => {
  const el = e.target.closest(".book");
  if (!el) return;
  e.preventDefault();
  const id = el.dataset.id, act = e.target.dataset.act;
  if (act === "delete") {
    if (confirm("Delete this book from this browser?")) {
      await db.del("books", id);
      await db.del("pdfs", id);
      loadLibrary();
    }
  } else if (act === "download") {
    const [book, pdf] = await Promise.all([db.get("books", id), db.get("pdfs", id)]);
    const a = document.createElement("a");
    a.href = URL.createObjectURL(await toRbook(book, pdf));
    a.download = `${id}.rbook`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  } else {
    location.hash = "#/book/" + id;
  }
});

/* =========================== Reader =========================== */

const R = {
  id: null, pdf: null, pages: [], glossary: {}, current: 0,
  level: store.get("level", 3),
  width: store.get("width", 760),
  observer: null, rendered: new Map(),
};

async function openBook(id) {
  const [book, blob] = await Promise.all([db.get("books", id), db.get("pdfs", id)]);
  if (!book || !blob) throw new Error("This book is not in this browser.");
  await R.task?.destroy();
  Object.assign(R, { id, pages: book.pages.pages, glossary: book.glossary, rendered: new Map() });
  R.task = pdfjs.getDocument({ data: new Uint8Array(await blob.arrayBuffer()) });
  R.pdf = await R.task.promise;

  $("#library").hidden = true;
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
      if (en.isIntersecting) { buildLayer(en.target); renderPage(en.target); }
    }
  }, { root: box, rootMargin: "1000px 0px" });

  R.pages.forEach((p, i) => {
    const el = document.createElement("div");
    el.className = "page";
    el.dataset.i = i;
    el.style.aspectRatio = `${p.w} / ${p.h}`;
    el.innerHTML = `<canvas></canvas><div class="num">${i + 1}</div>`;
    box.appendChild(el);
    R.observer.observe(el);
  });

  const saved = store.get("pos:" + id, 0);
  requestAnimationFrame(() => { box.children[saved]?.scrollIntoView(); onScroll(); });
}

async function renderPage(pageEl, force = false) {
  const i = +pageEl.dataset.i;
  const cssW = pageEl.clientWidth;
  const want = Math.round(cssW * Math.min(devicePixelRatio || 1, 2.5));
  if (!force && R.rendered.get(i) >= want) return;
  R.rendered.set(i, want);
  const page = await R.pdf.getPage(i + 1);
  const vp = page.getViewport({ scale: want / page.getViewport({ scale: 1 }).width });
  const canvas = document.createElement("canvas");
  canvas.width = vp.width; canvas.height = vp.height;
  await page.render({ canvasContext: canvas.getContext("2d"), viewport: vp, canvas }).promise;
  pageEl.querySelector("canvas").replaceWith(canvas);
}

function buildLayer(pageEl) {
  if (pageEl.querySelector(".layer")) return;
  const page = R.pages[pageEl.dataset.i];
  const layer = document.createElement("div");
  layer.className = "layer";
  const frag = document.createDocumentFragment();
  page.words.forEach(([x0, y0, x1, y1, , sense], wi) => {
    const s = document.createElement("span");
    s.className = "w";
    s.dataset.wi = wi;
    s.style.cssText = `left:${x0 / 10}%;top:${y0 / 10}%;width:${(x1 - x0) / 10}%;height:${(y1 - y0) / 10}%`;
    const entry = sense && R.glossary[sense];
    if (entry) {
      s.classList.add("hw");
      s.dataset.sense = sense;
      s.dataset.l = entry.difficulty;
      if (entry.difficulty >= R.level) s.classList.add("show");
    }
    frag.appendChild(s);
  });
  layer.appendChild(frag);
  pageEl.appendChild(layer);
}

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
    $("#page-ind").textContent = `${cur + 1} / ${R.pages.length}`;
    if (cur !== R.current || !$("#side-list").childElementCount) {
      R.current = cur;
      store.set("pos:" + R.id, cur);
      renderSide();
    }
  });
}
$("#pages").addEventListener("scroll", () => { hideCard(true); onScroll(); }, { passive: true });

function renderSide() {
  if ($("#side").hidden || !R.pages.length) return;
  const seen = new Set(), items = [];
  for (const w of R.pages[R.current].words) {
    const key = w[5], e = key && R.glossary[key];
    if (e && !seen.has(key) && e.difficulty >= R.level) { seen.add(key); items.push([key, e]); }
  }
  $("#side-list").innerHTML = items.length ? items.map(([k, e]) => `
    <li data-sense="${esc(k)}">
      ${e.image ? `<img class="thumb" src="${esc(e.image)}" alt="" loading="lazy">` : ""}
      <b>${esc(e.word.replace(/^[^\p{L}]+|[^\p{L}]+$/gu, ""))}</b> <i class="muted">${esc(e.pos)}</i>
      <span>${esc(e.meaning)}</span>
    </li>`).join("") : `<li><span>No words at this level on this page.</span></li>`;
}

$("#side-list").addEventListener("click", e => {
  const li = e.target.closest("li[data-sense]");
  if (!li) return;
  const pageEl = $("#pages").children[R.current];
  buildLayer(pageEl);
  const span = pageEl.querySelector(`.w[data-sense="${CSS.escape(li.dataset.sense)}"]`);
  if (span) showCard(R.glossary[li.dataset.sense], span);
});

/* =========================== Hover card =========================== */

const card = $("#card");
let showTimer = 0, hideTimer = 0, activeSpan = null;

function showCard(entry, span, { lookup = false } = {}) {
  clearTimeout(hideTimer);
  activeSpan?.classList.remove("active");
  activeSpan = span;
  span.classList.add("active");

  card.classList.toggle("has-img", !!entry.image);
  card.classList.toggle("lookup", lookup);
  $(".card-bg", card).style.backgroundImage = entry.image ? `url("${entry.image}")` : "";
  $(".card-word", card).textContent = (lookup ? entry.lemma : entry.word).replace(/^[^\p{L}]+|[^\p{L}]+$/gu, "");
  $(".card-pos", card).textContent = entry.pos || "";
  $(".card-meaning", card).textContent = entry.meaning;
  $(".card-level", card).textContent = lookup ? "" : "Difficulty " + "●".repeat(entry.difficulty) + "○".repeat(5 - entry.difficulty);
  const src = $(".card-src", card);
  src.hidden = !entry.image_source;
  if (entry.image_source) src.href = entry.image_source;

  card.hidden = false;
  card.style.animation = "none"; void card.offsetWidth; card.style.animation = "";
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
pagesBox.addEventListener("mouseover", e => {
  const span = e.target.closest(".w.hw");
  if (!span) return;
  clearTimeout(showTimer);
  if (span === activeSpan) return clearTimeout(hideTimer);
  showTimer = setTimeout(() => showCard(R.glossary[span.dataset.sense], span), 140);
});
pagesBox.addEventListener("mouseout", e => {
  if (e.target.closest(".w.hw")) { clearTimeout(showTimer); hideCard(); }
});
// Phones and tablets have no hover: tap a word instead.
pagesBox.addEventListener("click", e => {
  const span = e.target.closest(".w.hw");
  if (span) showCard(R.glossary[span.dataset.sense], span);
});
card.addEventListener("mouseenter", () => clearTimeout(hideTimer));
card.addEventListener("mouseleave", () => hideCard());

// Double-click any other word for a quick lookup in a free online dictionary.
pagesBox.addEventListener("dblclick", async e => {
  const span = e.target.closest(".w");
  if (!span || span.classList.contains("hw")) return;
  const raw = R.pages[span.closest(".page").dataset.i].words[span.dataset.wi][4];
  const word = (raw.match(/[\p{L}][\p{L}'’-]*[\p{L}]|[\p{L}]/u) || [""])[0];
  if (!word) return;
  let entry = { word, lemma: word, pos: "", meaning: "No dictionary entry found.", difficulty: 1 };
  try {
    const r = await fetch("https://api.dictionaryapi.dev/api/v2/entries/en/" + encodeURIComponent(word.toLowerCase()));
    if (r.ok) {
      const m = (await r.json())[0]?.meanings?.[0];
      if (m) entry = { ...entry, lemma: word.toLowerCase(), pos: m.partOfSpeech, meaning: m.definitions?.[0]?.definition || entry.meaning };
    }
  } catch { /* offline */ }
  showCard(entry, span, { lookup: true });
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
  // sharpen pages that are on screen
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
$("#back").addEventListener("click", () => { location.hash = ""; });

function route() {
  hideCard(true);
  const m = location.hash.match(/^#\/book\/([a-z0-9-]+)$/);
  if (m) {
    openBook(m[1]).catch(err => { alert("Could not open this book: " + err.message); location.hash = ""; });
  } else {
    document.title = "BookGlow";
    $("#reader").hidden = true;
    $("#library").hidden = false;
    loadLibrary();
  }
}
window.addEventListener("hashchange", route);
applyLevel();
route();
