#!/usr/bin/env python3
"""Build sitemap.xml from the site's own pages.

Lists every top-level .html page that has a canonical link and no noindex tag.
lastmod is the date of the last git commit that changed that page.

Run from the repo root after changing a page, then commit sitemap.xml:
    python3 tools/sitemap/build_sitemap.py
"""
import pathlib, re, subprocess, sys
from xml.sax.saxutils import escape

ROOT = pathlib.Path(__file__).resolve().parents[2]
CANON = re.compile(r'<link rel="canonical" href="([^"]+)"')
NOINDEX = re.compile(r'<meta name="robots" content="[^"]*noindex', re.I)

def last_changed(path):
    out = subprocess.run(["git", "log", "-1", "--format=%cs", "--", path.name],
                         cwd=ROOT, capture_output=True, text=True).stdout.strip()
    return out or None

def main():
    rows = []
    for page in sorted(ROOT.glob("*.html")):
        html = page.read_text(encoding="utf-8")
        canon = CANON.search(html)
        if not canon or NOINDEX.search(html):
            continue
        rows.append((canon.group(1), last_changed(page)))
    rows.sort(key=lambda r: (r[0] != "https://magiccitynights.com/", r[0]))
    lines = ['<?xml version="1.0" encoding="UTF-8"?>',
             '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">']
    for url, mod in rows:
        lines.append("  <url>")
        lines.append(f"    <loc>{escape(url)}</loc>")
        if mod:
            lines.append(f"    <lastmod>{mod}</lastmod>")
        lines.append("  </url>")
    lines.append("</urlset>")
    (ROOT / "sitemap.xml").write_text("\n".join(lines) + "\n", encoding="utf-8")
    print(f"sitemap.xml: {len(rows)} pages", file=sys.stderr)

if __name__ == "__main__":
    main()
