"""Builds the ink-saving guide: druck/anleitung.html -> druck/Anleitung-Tombola-Tintensparer.pdf
Line-art screenshots, no cover, no fills. Needs: pip install pillow; Edge.
"""
import re, subprocess, tempfile
from pathlib import Path
from PIL import Image

D = Path(__file__).resolve().parent.parent / 'druck'
IMG = D / 'img-eco'
EDGE = r'C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe'


# img-eco/ holds line-art screenshots of the app (white surfaces, outlines only); store them as small grey PNGs
for f in IMG.glob('*.png'):
    Image.open(f).convert('L').quantize(16).save(f, optimize=True)

s = (D / 'anleitung.html').read_text(encoding='utf-8')
toc = re.search(r'<nav class="toc">.*?</nav>', s, re.S).group(0)
toc = re.sub(r'<b>(\d+)</b>', lambda m: f'<b>{int(m[1]) - 1}</b>', toc)
s = re.sub(r'<section class="page cover">.*?</section>', '', s, count=1, flags=re.S)
s = s.replace('<h1>Überblick und Anmeldung</h1>', '<h1>Anleitung Schul-Tombola</h1>' + toc + '<h2>Überblick</h2>', 1)
s = s.replace('<img src="img/login.jpg" alt="Anmeldeseite">', '')
s = re.sub(r'img/([\w-]+)\.jpg', r'img-eco/\1.png', s)
s = s.replace('</style>', '''
body { color: #000; }
h1, th { border-color: #000; }
.k { background: none; border: .25mm solid #777; padding: 0 1mm; }
ol > li::before { background: none; color: #000; border: .3mm solid #000; line-height: 5mm; }
.note, .warn { background: none; border: .3mm solid #777; }
.warn { border: .6mm solid #000; }
.toc { margin-bottom: 5mm; } .toc a { padding: 1.2mm 0; border-color: #999; font-size: 10.4pt; } .toc b { color: #000; }
#start .two { display: block; } #start h2 { margin-top: 5mm; }
</style>''', 1)
html = D / 'anleitung-tintensparer.html'
html.write_text(s, encoding='utf-8')
with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as t:
    subprocess.run([EDGE, '--headless', '--disable-gpu', f'--user-data-dir={t}', '--no-pdf-header-footer',
                    f'--print-to-pdf={D / "Anleitung-Tombola-Tintensparer.pdf"}', html.as_uri()], check=True, capture_output=True)
