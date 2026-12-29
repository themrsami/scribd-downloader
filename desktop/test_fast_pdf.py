"""Test fast export on synthetic HTML only; no external documents."""
import importlib.util
import tempfile
from pathlib import Path
from urllib.parse import quote

from pypdf import PdfReader
from selenium import webdriver

spec = importlib.util.spec_from_file_location(
    "downloader", Path(__file__).resolve().parents[1] / "scribd-downloader.py"
)
backend = importlib.util.module_from_spec(spec)
spec.loader.exec_module(backend)

options = webdriver.ChromeOptions()
options.add_argument("--headless=new")
options.add_argument("--no-sandbox")
options.add_argument("--disable-dev-shm-usage")
with webdriver.Chrome(options=options) as driver, tempfile.TemporaryDirectory() as tmp:
    for width, height in [(1002, 1417), (800, 1100)]:
        html = '<div class="document_scroller">' + ''.join(
            f'<div class="outer_page" style="width:{width}px;height:{height}px;'
            f'margin:8px;position:relative"><span style="position:absolute;'
            f'top:30px;left:30px">TEST PAGE {i}</span></div>'
            for i in range(1, 9)
        ) + '</div>'
        driver.get("data:text/html;charset=utf-8," + quote(html))
        backend.inject_print_styles(driver)
        path = backend.export_pdf_batch(driver, list(range(1, 9)), tmp)
        assert path, f"Fast path failed for {width}x{height}"
        reader = PdfReader(path)
        assert [p.extract_text().strip() for p in reader.pages] == [
            f"TEST PAGE {i}" for i in range(1, 9)
        ]
        driver.execute_script("document.querySelector('.outer_page').style.height='500px'")
        assert backend.export_pdf_batch(driver, [1, 2], tmp) is None
        print(f"Fast PDF test passed: 8 ordered pages, {width}x{height}, one print call.")
