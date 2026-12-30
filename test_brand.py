import re
import unittest
from xml.etree import ElementTree

from bot import ROOT
from miniapp import STATIC


class BrandTests(unittest.TestCase):
    def test_same_mark_in_app_and_exported_vectors(self):
        html = (ROOT / STATIC["/"][0]).read_text(encoding="utf-8")
        self.assertIn("<title>RunoWallet</title>", html)
        self.assertIn("Runo<span>Wallet</span>", html)
        path = re.search(r'<path id="diamond"[^>]+>', html).group()
        expected = ElementTree.fromstring(path).attrib["d"]
        for file in (STATIC["/runo.svg"][0], "assets/PiccoSupport.svg"):
            with self.subTest(file=file):
                mark = ElementTree.parse(ROOT / file).find(".//*[@id='diamond']")
                self.assertEqual(mark.attrib["d"], expected)

    def test_no_old_display_name_in_served_ui(self):
        for file, _ in STATIC.values():
            if file.startswith("miniapp/vendor/") or not file.endswith((".html", ".js", ".css")):
                continue
            with self.subTest(file=file):
                source = (ROOT / file).read_text(encoding="utf-8")
                self.assertNotRegex(source, r"(?i)picco(?:<span>)?wallet")
