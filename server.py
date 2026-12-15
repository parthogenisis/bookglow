"""BookGlow web app: upload PDFs, convert them to .rbook in the background, read them in the browser.

    python server.py            # then open http://127.0.0.1:8000
"""
from __future__ import annotations

import io
import json
import mimetypes
import os
import re
import threading
import time
import traceback
import uuid
import zipfile
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

from fastapi import FastAPI, File, HTTPException, UploadFile
from fastapi.responses import FileResponse, JSONResponse, Response
from fastapi.staticfiles import StaticFiles

from bookglow.candidates import ensure_wordnet
from bookglow.convert import convert
from bookglow.llm import get_backend, lookup

ROOT = Path(__file__).parent
LIBRARY = Path(os.environ.get("BOOKGLOW_LIBRARY", ROOT / "library"))
UPLOADS = LIBRARY / ".uploads"
LIBRARY.mkdir(exist_ok=True)
UPLOADS.mkdir(exist_ok=True)

app = FastAPI(title="BookGlow")
pool = ThreadPoolExecutor(max_workers=1)  # one book at a time: friendly to free-tier rate limits
jobs: dict[str, dict] = {}
jobs_lock = threading.Lock()
WEIGHTS = {"Reading pages": (0, 15), "Explaining hard words": (15, 75), "Finding pictures": (75, 97),
           "Packaging": (97, 100)}


def _book_path(book_id: str) -> Path:
    if not re.fullmatch(r"[a-z0-9-]{1,80}", book_id):
        raise HTTPException(404, "No such book")
    p = LIBRARY / f"{book_id}.rbook"
    if not p.exists():
        raise HTTPException(404, "No such book")
    return p


def _new_id(name: str) -> str:
    slug = re.sub(r"[^a-z0-9]+", "-", Path(name).stem.lower()).strip("-")[:50] or "book"
    return f"{slug}-{uuid.uuid4().hex[:6]}"


def _run_job(job_id: str, pdf: Path, images: bool):
    job = jobs[job_id]

    def progress(stage, done, total):
        lo, hi = WEIGHTS.get(stage, (0, 100))
        with jobs_lock:
            job.update(stage=stage, percent=round(lo + (hi - lo) * done / max(total, 1)),
                       detail=f"{done} / {total}")

    try:
        backend = get_backend()
        job["backend"] = f"{backend.name} {backend.model}".strip()
        convert(pdf, LIBRARY / f"{job_id}.rbook", backend, images=images, book_id=job_id, progress=progress)
        job.update(status="done", percent=100)
    except Exception as e:  # report any failure to the UI instead of dying silently
        traceback.print_exc()
        job.update(status="error", error=str(e))
    finally:
        pdf.unlink(missing_ok=True)
        job["finished"] = time.time()


@app.get("/api/books")
def list_books():
    books = []
    for p in sorted(LIBRARY.glob("*.rbook"), key=lambda p: p.stat().st_mtime, reverse=True):
        try:
            with zipfile.ZipFile(p) as z:
                m = json.loads(z.read("manifest.json"))
        except (zipfile.BadZipFile, KeyError, json.JSONDecodeError):
            continue
        m["id"] = p.stem
        books.append(m)
    with jobs_lock:
        active = [dict(j) for j in jobs.values()
                  if j["status"] in ("queued", "working") or time.time() - j.get("finished", 0) < 30]
    return {"books": books, "jobs": active}


@app.post("/api/books")
async def upload(file: UploadFile = File(...), images: bool = True):
    name = file.filename or "book"
    data = await file.read()
    book_id = _new_id(name)
    if name.lower().endswith(".rbook"):  # importing an already converted book
        try:
            with zipfile.ZipFile(io.BytesIO(data)) as z:
                json.loads(z.read("manifest.json"))
        except Exception:
            raise HTTPException(400, "That .rbook file is damaged.")
        (LIBRARY / f"{book_id}.rbook").write_bytes(data)
        return {"id": book_id, "status": "done"}
    if not data.startswith(b"%PDF"):
        raise HTTPException(400, "Please upload a PDF or .rbook file.")
    pdf = UPLOADS / f"{book_id}.pdf"
    pdf.write_bytes(data)
    with jobs_lock:
        jobs[book_id] = {"id": book_id, "title": Path(name).stem, "status": "working", "stage": "Queued",
                         "percent": 0, "detail": "", "error": None}
    pool.submit(_run_job, book_id, pdf, images)
    return jobs[book_id]


@app.delete("/api/books/{book_id}")
def delete_book(book_id: str):
    _book_path(book_id).unlink()
    return {"ok": True}


@app.get("/api/books/{book_id}/download")
def download(book_id: str):
    p = _book_path(book_id)
    return FileResponse(p, filename=f"{book_id}.rbook", media_type="application/zip")


@app.get("/api/books/{book_id}/file/{path:path}")
def book_file(book_id: str, path: str):
    p = _book_path(book_id)
    with zipfile.ZipFile(p) as z:
        try:
            data = z.read(path)
        except KeyError:
            raise HTTPException(404, "Not in this book")
    mime = mimetypes.guess_type(path)[0] or "application/octet-stream"
    return Response(data, media_type=mime, headers={"Cache-Control": "private, max-age=86400"})


@app.get("/api/define")
def define(word: str):
    entry = lookup(word.strip()[:60]) if word.strip() else None
    return entry or JSONResponse({"error": "not found"}, status_code=404)


@app.get("/api/status")
def status():
    b = get_backend()
    return {"backend": b.name, "model": b.model}


@app.get("/")
def index():
    return FileResponse(ROOT / "web" / "index.html")


app.mount("/static", StaticFiles(directory=ROOT / "web"), name="static")


if __name__ == "__main__":
    import uvicorn
    ensure_wordnet()
    host = os.environ.get("HOST", "127.0.0.1")
    port = int(os.environ.get("PORT", 8000))
    print(f"BookGlow running at http://{host}:{port}  (glossary backend: {get_backend().name})")
    uvicorn.run(app, host=host, port=port)
