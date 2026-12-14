"""Builds both guide PDFs from druck/anleitung.html: Anleitung-Tombola.pdf (colour)
and Anleitung-Tombola-Tintensparer.pdf (line-art screenshots, no fills). Needs: pip install pillow; Edge.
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
s = re.sub(r'img/([\w-]+)\.jpg', r'img-eco/\1.png', s)
s = s.replace('</style>', '''
body { color: #000; }
h1, th { border-color: #000; }
.k { background: none; border: .25mm solid #777; padding: 0 1mm; }
ol > li::before { background: none; color: #000; border: .3mm solid #000; line-height: 5mm; }
.note, .warn { background: none; border: .3mm solid #777; }
.warn { border: .6mm solid #000; }
</style>''', 1)
html = D / 'anleitung-tintensparer.html'
html.write_text(s, encoding='utf-8')
for src, pdf in ((D / 'anleitung.html', 'Anleitung-Tombola.pdf'), (html, 'Anleitung-Tombola-Tintensparer.pdf')):
    with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as t:
        subprocess.run([EDGE, '--headless', '--disable-gpu', f'--user-data-dir={t}', '--no-pdf-header-footer',
                        f'--print-to-pdf={D / pdf}', src.as_uri()], check=True, capture_output=True)
