from pathlib import Path
root = Path(__file__).parent
s = (root / "shell.html").read_text()
for marker, name in [("@@FROSTFLAKE_CSS@@", "reference.css"), ("@@FROSTFLAKE_IMPORTMAP@@", "mermaid-importmap.json"), ("@@FROSTFLAKE_JS@@", "reference.js")]:
    assert s.count(marker) == 1
    s = s.replace(marker, (root / name).read_text())
(root / "standalone.html").write_text(s)
