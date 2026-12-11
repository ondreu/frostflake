#!/usr/bin/env python3
"""Assemble the views review page from the approved desktop shell."""
from pathlib import Path
import re

repo = Path("/opt/data/repos/rust-pkm")
desktop = (repo / "docs/ui-first-draft/desktop.html").read_text()
shell_css = re.search(r"<style>(.*?)</style>", desktop, re.S).group(1)
sprite = re.search(r'<svg width="0" height="0".*?</defs></svg>', desktop, re.S).group(0)

new_icons = """
  <symbol fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" id="i-graph" viewBox="0 0 24 24"><circle cx="6" cy="6" r="2.4"/><circle cx="18" cy="7" r="2.4"/><circle cx="12" cy="18" r="2.4"/><path d="m8.3 7.2 7.4-.2M7.6 8.4l3.2 7.2M16.5 9.2l-3.2 6.7"/></symbol>
  <symbol fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" id="i-base" viewBox="0 0 24 24"><rect x="3" y="4.5" width="18" height="15" rx="3"/><path d="M3 9.5h18M9.5 9.5v10M15 9.5v10"/></symbol>
  <symbol fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" id="i-table" viewBox="0 0 24 24"><rect x="3" y="4.5" width="18" height="15" rx="3"/><path d="M3 9.5h18M9 9.5v10M15 9.5v10"/></symbol>
  <symbol fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" id="i-canvas" viewBox="0 0 24 24"><rect x="3" y="4" width="18" height="16" rx="3"/><rect x="6" y="7.5" width="5" height="4" rx="1"/><rect x="13" y="7.5" width="5" height="4" rx="1"/><rect x="8" y="14.5" width="8" height="3" rx="1"/><path d="M11 11.5v3M16 11.5v3"/></symbol>
  <symbol fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" id="i-filter" viewBox="0 0 24 24"><path d="M3 5h18l-7 8v6l-4 2v-8z"/></symbol>
  <symbol fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" id="i-fit" viewBox="0 0 24 24"><path d="M4 9V5a1 1 0 0 1 1-1h4M20 9V5a1 1 0 0 0-1-1h-4M4 15v4a1 1 0 0 0 1 1h4M20 15v4a1 1 0 0 1-1 1h-4"/></symbol>
  <symbol fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" id="i-board" viewBox="0 0 24 24"><rect x="3" y="4" width="5" height="16" rx="1.5"/><rect x="9.5" y="4" width="5" height="16" rx="1.5"/><rect x="16" y="4" width="5" height="16" rx="1.5"/></symbol>
  <symbol fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" id="i-sort" viewBox="0 0 24 24"><path d="M8 4v16M4 8l4-4 4 4M16 20V4M12 16l4 4 4-4"/></symbol>
  <symbol fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" id="i-group" viewBox="0 0 24 24"><rect x="3" y="3" width="18" height="18" rx="4" stroke-dasharray="3 3"/><rect x="7" y="7" width="4" height="4" rx="1"/><rect x="13" y="13" width="4" height="4" rx="1"/></symbol>
  <symbol fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" id="i-formula" viewBox="0 0 24 24"><path d="M6 20c3 0 3-16 6-16M5 9h8M14 13l4 6M18 13l-4 6"/></symbol>
  <symbol fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" id="i-select" viewBox="0 0 24 24"><path d="m5 3 6 17 2.5-6.5L20 11z"/></symbol>
  <symbol fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" id="i-hand" viewBox="0 0 24 24"><path d="M8 12V6a2 2 0 0 1 4 0v5M12 11V5a2 2 0 0 1 4 0v6M16 11V7a2 2 0 0 1 4 0v8a6 6 0 0 1-6 6h-3a8 8 0 0 1-6-3l-2-3a2 2 0 0 1 3-2l3 2"/></symbol>
  <symbol fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" id="i-connect" viewBox="0 0 24 24"><circle cx="6" cy="12" r="2.5"/><circle cx="18" cy="6" r="2.5"/><circle cx="18" cy="18" r="2.5"/><path d="m8.4 11 7.2-4M8.4 13l7.2 4"/></symbol>
  <symbol fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" id="i-external" viewBox="0 0 24 24"><path d="M14 4h6v6M20 4l-9 9M10 6H5v13h13v-5"/></symbol>
  <symbol fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" id="i-arrow-left" viewBox="0 0 24 24"><path d="M19 12H5M11 6l-6 6 6 6"/></symbol>
"""
sprite = sprite.replace("</defs>", new_icons + "</defs>", 1)

css = (repo / "sketches/views/views.css").read_text()
body = (repo / "sketches/views/body.html").read_text().replace("<!--SPRITE-->", sprite)
js = (repo / "sketches/views/app.js").read_text()
body = body.replace("</body>", f"<script>\n{js}\n</script>\n</body>")

html = f"""<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>Views — Rust PKM</title>
<style>
{shell_css}
{css}
</style>
</head>
{body}
</html>
"""
out = repo / "docs/ui-first-draft/views.html"
out.write_text(html)
print(out, out.stat().st_size, "bytes")
print("sprite placeholder left:", "<!--SPRITE-->" in html)
print("external font refs:", sorted(set(re.findall(r'url\\(([^)]+)\\)', html)))[:8])
