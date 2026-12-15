// Local static server for development: serves public/.  `npm run dev`
import http from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join, normalize } from "node:path";

const PORT = process.env.PORT || 3000;
const TYPES = { ".html": "text/html", ".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css",
  ".json": "application/json", ".png": "image/png", ".jpg": "image/jpeg", ".txt": "text/plain" };

http.createServer(async (req, res) => {
  const url = new URL(req.url, "http://x");
  const path = normalize(url.pathname === "/" ? "/index.html" : decodeURIComponent(url.pathname)).replace(/^(\.\.[/\\])+/, "");
  try {
    const data = await readFile(join("public", path));
    res.writeHead(200, { "Content-Type": TYPES[extname(path)] || "application/octet-stream" });
    res.end(data);
  } catch {
    res.writeHead(404).end("Not found");
  }
}).listen(PORT, () => console.log(`BookGlow dev server: http://localhost:${PORT}`));
