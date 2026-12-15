// Builds public/library/catalog.json from the PDFs in public/library/.  Runs on every Vercel deploy.
// Name files "Author - Title.pdf" (e.g. "Fyodor Dostoevsky - Notes from Underground.pdf").
import { mkdir, readdir, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";

const DIR = new URL("../public/library/", import.meta.url).pathname;
await mkdir(DIR, { recursive: true });
const files = (await readdir(DIR)).filter(f => f.toLowerCase().endsWith(".pdf")).sort();
const books = [];
for (const file of files) {
  const name = file.replace(/\.pdf$/i, "");
  const [author, ...rest] = name.split(" - ");
  const title = rest.length ? rest.join(" - ") : author;
  const id = "shared-" + name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 70);
  books.push({ id, title: title.trim(), author: rest.length ? author.trim() : "", file: `/library/${encodeURIComponent(file)}`,
               size: (await stat(join(DIR, file))).size });
}
await writeFile(join(DIR, "catalog.json"), JSON.stringify({ books }, null, 2));
console.log(`catalog: ${books.length} shared book(s)`);
