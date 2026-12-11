#!/usr/bin/env python3
from pathlib import Path
here = Path(__file__).parent
template = (here / 'template.html').read_text()
styles = (here / 'styles.css').read_text()
js = (here / 'app.js').read_text()
sprite = (here / 'sprite.html').read_text()
html = template.replace('<!--SPRITE-->', sprite)
html = html.replace('<link rel="stylesheet" href="styles.css">', '<style>\n' + styles + '\n</style>')
html = html.replace('<script src="app.js"></script>', '<script>\n' + js + '\n</script>')
out = here / 'index.html'
out.write_text(html)
print(out, len(html), 'bytes', 'sprite:', '<!--SPRITE-->' not in html)
