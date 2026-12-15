"""Step 4: find a small, freely licensed picture for words that can be pictured."""
from __future__ import annotations

import httpx

API = "https://commons.wikimedia.org/w/api.php"
HEADERS = {"User-Agent": "BookGlow/0.1 (personal e-reader; https://github.com/)"}


def fetch_image(query: str, client: httpx.Client) -> tuple[bytes, str, str] | None:
    """Return (jpeg/png bytes, extension, source page URL) or None."""
    r = client.get(API, params={
        "action": "query", "format": "json", "generator": "search", "gsrnamespace": 6,
        "gsrsearch": f"{query} filetype:bitmap", "gsrlimit": 6,
        "prop": "imageinfo", "iiprop": "url|mime", "iiurlwidth": 480,
    })
    r.raise_for_status()
    pages = sorted((r.json().get("query") or {}).get("pages", {}).values(), key=lambda p: p.get("index", 99))
    for p in pages:
        info = (p.get("imageinfo") or [{}])[0]
        mime, thumb = info.get("mime", ""), info.get("thumburl")
        if thumb and mime in ("image/jpeg", "image/png"):
            img = client.get(thumb)
            if img.status_code == 200 and img.content:
                return img.content, ("png" if mime == "image/png" else "jpg"), info.get("descriptionurl", "")
    return None
