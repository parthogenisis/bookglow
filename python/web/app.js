"use strict";

const $ = (s, el = document) => el.querySelector(s);
const api = (p, opts) => fetch(p, opts).then(async r => {
  if (!r.ok) throw new Error((await r.json().catch(() => ({}))).detail || r.statusText);
  return r.json();
});
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const store = {
  get: (k, d) => { try { return JSON.parse(localStorage.getItem("bookglow:" + k)) ?? d; } catch { return d; } },
  set: (k, v) => localStorage.setItem("bookglow:" + k, JSON.stringify(v)),
};

/* =========================== Library =========================== */

let pollTimer = null;

async function loadLibrary() {
  const { books, jobs } = await api("/api/books");
  renderJobs(jobs);
  const shelf = $("#shelf");
  shelf.innerHTML = books.map(b => `
    <div class="book" data-id="${esc(b.id)}">
      <div class="cover"><img loading="lazy" src="/api/books/${esc(b.id)}/file/pages/0001.jpg" alt=""></div>
      <h3>${esc(b.title)}</h3>
      <div class="meta">${b.author ? esc(b.author) + " · " : ""}${b.pages} pages · ${b.glossary_entries} words explained</div>
      <div class="actions">
        <a href="/api/books/${esc(b.id)}/download" data-act="download">Download .rbook</a>
        <a href="#" data-act="delete">Delete</a>
      </div>
    </div>`).join("");
  $("#empty").hidden = books.length > 0 || jobs.length > 0;

  clearTimeout(pollTimer);
  if (jobs.some(j => j.status === "working")) pollTimer = setTimeout(loadLibrary, 1200);
}

function renderJobs(jobs) {
  $("#jobs").innerHTML = jobs.map(j => `
    <div class="job ${j.status === "error" ? "error" : ""}">
      <div class="job-top">
        <span><b>${esc(j.title)}</b></span>
        <span class="muted">${j.status === "error" ? "Failed: " + esc(j.error)
          : j.status === "done" ? "Ready" : `${esc(j.stage)} ${esc(j.detail)}`}</span>
      </div>
      ${j.status === "error" ? "" : `<div class="bar-track"><div class="bar-fill" style="width:${j.percent}%"></div></div>`}
    </div>`).join("");
}

async function uploadFile(file) {
  if (!file) return;
  const fd = new FormData();
  fd.append("file", file);
  try {
    await api("/api/books", { method: "POST", body: fd });
  } catch (e) {
    alert(e.message);
  }
  loadLibrary();
}

$("#file").addEventListener("change", e => { uploadFile(e.target.files[0]); e.target.value = ""; });
const drop = $("#drop");
["dragenter", "dragover"].forEach(t => drop.addEventListener(t, e => { e.preventDefault(); drop.classList.add("over"); }));
["dragleave", "drop"].forEach(t => drop.addEventListener(t, e => { e.preventDefault(); drop.classList.remove("over"); }));
drop.addEventListener("drop", e => uploadFile(e.dataTransfer.files[0]));

$("#shelf").addEventListener("click", async e => {
  const book = e.target.closest(".book");
  if (!book) return;
  const act = e.target.dataset.act;
  if (act === "download") return;
  e.preventDefault();
  if (act === "delete") {
    if (confirm("Delete this book from your library?")) {
      await api(`/api/books/${book.dataset.id}`, { method: "DELETE" });
      loadLibrary();
    }
    return;
  }
  location.hash = "#/book/" + book.dataset.id;
});

api("/api/status").then(s => {
  const names = { wordnet: "the offline dictionary (no LLM found, see README)", ollama: "Ollama", gemini: "Gemini", openai: "an OpenAI-compatible API" };
  $("#backend-note").textContent = `New books are explained by ${names[s.backend] || s.backend}${s.model && s.backend !== "wordnet" ? " · " + s.model : ""}.`;
}).catch(() => {});

/* =========================== Reader =========================== */

const R = {
  id: null, pages: [], glossary: {}, current: 0,
  level: store.get("level", 3),
  width: store.get("width", 760),
  observer: null,
};

async function openBook(id) {
  R.id = id;
  $("#library").hidden = true;
  $("#reader").hidden = false;
  const base = `/api/books/${id}/file/`;
  const [manifest, pages, glossary] = await Promise.all([
    api(base + "manifest.json"), api(base + "pages.json"), api(base + "glossary.json"),
  ]);
  R.pages = pages.pages;
  R.glossary = glossary;
  document.title = manifest.title + " · BookGlow";
  $("#book-title").textContent = manifest.title + (manifest.author ? " — " + manifest.author : "");

  const box = $("#pages");
  box.innerHTML = "";
  box.style.setProperty("--page-w", R.width + "px");
  R.observer?.disconnect();
  R.observer = new IntersectionObserver(entries => {
    for (const en of entries) if (en.isIntersecting) buildLayer(en.target);
  }, { root: box, rootMargin: "1200px 0px" });

  R.pages.forEach((p, i) => {
    const el = document.createElement("div");
    el.className = "page";
    el.dataset.i = i;
    el.style.aspectRatio = `${p.w} / ${p.h}`;
    el.innerHTML = `<img loading="lazy" src="${base}${p.img}" alt="Page ${i + 1}"><div class="num">${i + 1}</div>`;
    box.appendChild(el);
    R.observer.observe(el);
  });

  const saved = store.get("pos:" + id, 0);
  requestAnimationFrame(() => {
    box.children[saved]?.scrollIntoView();
    onScroll();
  });
}

function buildLayer(pageEl) {
  if (pageEl.querySelector(".layer")) return;
  const page = R.pages[pageEl.dataset.i];
  const layer = document.createElement("div");
  layer.className = "layer";
  const frag = document.createDocumentFragment();
  page.words.forEach(([x0, y0, x1, y1, text, sense], wi) => {
    const s = document.createElement("span");
    s.className = "w";
    s.dataset.wi = wi;
    const padY = (y1 - y0) * 0.12;
    s.style.cssText = `left:${x0 / 10}%;top:${(y0 - padY) / 10}%;width:${(x1 - x0) / 10}%;height:${(y1 - y0 + padY * 2) / 10}%`;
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

/* ----- which page are we on ----- */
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

/* ----- side panel: hard words on the current page ----- */
function renderSide() {
  if ($("#side").hidden || !R.pages.length) return;
  const seen = new Set();
  const items = [];
  for (const w of R.pages[R.current].words) {
    const key = w[5];
    if (key && !seen.has(key) && R.glossary[key] && R.glossary[key].difficulty >= R.level) {
      seen.add(key);
      items.push([key, R.glossary[key]]);
    }
  }
  const base = `/api/books/${R.id}/file/`;
  $("#side-list").innerHTML = items.length ? items.map(([k, e]) => `
    <li data-sense="${esc(k)}">
      ${e.image ? `<img class="thumb" src="${base}${esc(e.image)}" alt="">` : ""}
      <b>${esc(e.word)}</b> <i class="muted">${esc(e.pos)}</i>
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

  const img = entry.image ? `/api/books/${R.id}/file/${entry.image}` : null;
  card.classList.toggle("has-img", !!img);
  card.classList.toggle("lookup", lookup);
  $(".card-bg", card).style.backgroundImage = img ? `url("${img}")` : "";
  $(".card-word", card).textContent = lookup ? entry.lemma : entry.word.replace(/^[^\p{L}]+|[^\p{L}]+$/gu, "");
  $(".card-pos", card).textContent = entry.pos || "";
  $(".card-meaning", card).textContent = entry.meaning;
  $(".card-level", card).textContent = "Difficulty " + "●".repeat(entry.difficulty) + "○".repeat(5 - entry.difficulty);
  const src = $(".card-src", card);
  src.hidden = !entry.image_source;
  if (entry.image_source) src.href = entry.image_source;

  card.hidden = false;
  card.style.animation = "none"; void card.offsetWidth; card.style.animation = "";
  const r = span.getBoundingClientRect();
  const cw = card.offsetWidth, ch = card.offsetHeight;
  let left = Math.min(Math.max(8, r.left + r.width / 2 - cw / 2), innerWidth - cw - 8);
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
card.addEventListener("mouseenter", () => clearTimeout(hideTimer));
card.addEventListener("mouseleave", () => hideCard());

// Double-click any other word for a quick dictionary lookup.
pagesBox.addEventListener("dblclick", async e => {
  const span = e.target.closest(".w");
  if (!span || span.classList.contains("hw")) return;
  const page = R.pages[span.closest(".page").dataset.i];
  const raw = page.words[span.dataset.wi][4];
  const word = (raw.match(/[\p{L}][\p{L}'’-]*[\p{L}]|[\p{L}]/u) || [""])[0];
  if (!word) return;
  try {
    const entry = await api("/api/define?word=" + encodeURIComponent(word));
    showCard(entry, span, { lookup: true });
  } catch {
    showCard({ word, lemma: word, pos: "", meaning: "No dictionary entry found.", difficulty: 1 }, span, { lookup: true });
  }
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
