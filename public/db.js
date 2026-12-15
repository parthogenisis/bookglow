// Tiny IndexedDB wrapper. Books live in the browser, so nothing needs a server disk.
const DB_NAME = "bookglow";
let dbp;

function open() {
  dbp ??= new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 2);
    req.onupgradeneeded = () => {
      const d = req.result;
      for (const name of [...d.objectStoreNames]) d.deleteObjectStore(name); // v1 books had another format
      d.createObjectStore("books");   // id -> {manifest}
      d.createObjectStore("pdfs");    // id -> Blob of the original PDF
      d.createObjectStore("pages");   // "id:index" -> analysed page (words, hard-word entries)
      d.createObjectStore("images");  // search query -> {url, source} | null
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbp;
}

function tx(store, mode, fn) {
  return open().then(db => new Promise((resolve, reject) => {
    const t = db.transaction(store, mode);
    const req = fn(t.objectStore(store));
    t.oncomplete = () => resolve(req?.result);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error || new Error("Storage full? The browser refused to save."));
  }));
}

export const db = {
  get: (store, key) => tx(store, "readonly", s => s.get(key)),
  put: (store, key, value) => tx(store, "readwrite", s => s.put(value, key)),
  del: (store, key) => tx(store, "readwrite", s => s.delete(key)),
  all: store => tx(store, "readonly", s => s.getAll()),
  delRange: (store, lo, hi) => tx(store, "readwrite", s => s.delete(IDBKeyRange.bound(lo, hi))),
};

// Ask the browser not to evict our books when space runs low.
navigator.storage?.persist?.().catch(() => {});
