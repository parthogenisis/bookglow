// Builds public/library/catalog.json from the shared PDFs.  Runs on every Vercel deploy.
//
//   public/library/<Author name>/<Title>.pdf      (recommended: one folder per author)
//   public/library/<Author> - <Title>.pdf         (also works)
//
// Titles and authors are cleaned up (junk like "(z-lib.org)", underscores, ALL CAPS) by public/titles.js.
import { mkdir, readdir, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fromFileName } from "../public/titles.js";

const DIR = new URL("../public/library/", import.meta.url).pathname;
await mkdir(DIR, { recursive: true });

const books = [], authors = [];
const slug = s => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 70);
async function add(file, rel, folderAuthor) {
  const { title, author } = fromFileName(file, folderAuthor);
  books.push({
    id: "shared-" + slug(`${author} ${title}`), title, author,
    file: "/library/" + rel.split("/").map(encodeURIComponent).join("/"),
    size: (await stat(join(DIR, rel))).size,
  });
}

for (const entry of (await readdir(DIR, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
  if (entry.name.startsWith(".")) continue;
  if (entry.isDirectory()) {
    authors.push(entry.name);
    for (const f of (await readdir(join(DIR, entry.name))).sort()) {
      if (f.toLowerCase().endsWith(".pdf")) await add(f, `${entry.name}/${f}`, entry.name);
    }
  } else if (entry.name.toLowerCase().endsWith(".pdf")) {
    await add(entry.name, entry.name, "");
  }
}
await writeFile(join(DIR, "catalog.json"), JSON.stringify({ authors, books }, null, 2));
console.log(`catalog: ${books.length} shared book(s), ${authors.length} author folder(s)`);
