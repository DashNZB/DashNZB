"""Offline checks for the Markdown files shipped with the binary."""

import re
import unittest
from pathlib import Path
from urllib.parse import unquote, urlsplit

ROOT = Path(__file__).resolve().parents[2]
DOCS = ("README.md", "REFERENCE.md", "CONTRIBUTING.md", "CHANGELOG.md", "SECURITY.md")


class ReleaseDocs(unittest.TestCase):
    def test_links_and_format(self):
        anchors = {}
        links = []
        for name in DOCS:
            fenced = False
            anchors[name] = set()
            lines = (ROOT / name).read_text().splitlines()
            self.assertTrue(lines and lines[0].startswith("# "), name)
            for number, line in enumerate(lines, 1):
                where = f"{name}:{number}"
                if line.startswith("```"):
                    fenced = not fenced
                    continue
                if fenced:
                    # A doubled backslash ends a shell command instead of continuing it.
                    self.assertFalse(line.endswith("\\\\"), where)
                    continue
                if heading := re.match(r"^#{1,6} (.+)", line):
                    slug = re.sub(r"[^\w -]", "", heading[1].lower()).replace(" ", "-")
                    anchors[name].add(slug)
                for url in re.findall(r"\]\(([^)]+)\)", line):
                    target = urlsplit(url)
                    if not target.scheme and not target.netloc:
                        links.append((where, unquote(target.path) or name, unquote(target.fragment)))
            self.assertFalse(fenced, f"Unclosed code fence in {name}")
        for where, path, anchor in links:
            with self.subTest(location=where, path=path, anchor=anchor):
                self.assertIn(path, (*DOCS, "LICENSE"))
                self.assertTrue((ROOT / path).is_file())
                if anchor:
                    self.assertIn(anchor, anchors.get(path, set()))
