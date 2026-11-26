import io
import subprocess
import sys
import tempfile
import unittest
from hashlib import sha256
from pathlib import Path

import reader
from io_utils import atomic_write_json
from post_open_gate import verified_manifest_download
from pypdf import PdfWriter
from pypdf.generic import DecodedStreamObject, DictionaryObject, NameObject


class LocalReaderTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.run = Path(temporary.name).resolve()
        writer = PdfWriter()
        for number in range(1, 4):
            page = writer.add_blank_page(612, 792)
            font = DictionaryObject(
                {
                    NameObject("/Type"): NameObject("/Font"),
                    NameObject("/Subtype"): NameObject("/Type1"),
                    NameObject("/BaseFont"): NameObject("/Helvetica"),
                }
            )
            page[NameObject("/Resources")] = DictionaryObject(
                {NameObject("/Font"): DictionaryObject({NameObject("/F1"): font})}
            )
            stream = DecodedStreamObject()
            stream.set_data(f"BT /F1 12 Tf 10 10 Td (Evidence page {number}) Tj ET".encode())
            page[NameObject("/Contents")] = stream
        output = io.BytesIO()
        writer.write(output)
        payload = output.getvalue()
        (self.run / "paper.pdf").write_bytes(payload)
        self.entry = {
            "paper_id": "paper",
            "status": "downloaded",
            "storage": "run",
            "ref": None,
            "revision": None,
            "file_path": "paper.pdf",
            "verified_exists": True,
        }
        atomic_write_json(self.run / "downloads/manifest.json", {"papers": [self.entry]})

    def test_extracts_all_local_pages_without_bridge(self):
        result = reader.extract(self.run)
        entry = result["papers"][0]
        self.assertEqual(entry["page_count"], 3)
        self.assertEqual(entry["unavailable_pages"], [])
        text = (self.run / entry["text_path"]).read_text()
        for number in range(1, 4):
            self.assertIn(f"Evidence page {number}", text)
        self.assertEqual(entry["file_path"], "paper.pdf")

    def test_invalid_manifest_fails_before_writing_reading_artifacts(self):
        for manifest, expected in (
            ({}, "download manifest papers must be an array"),
            ({"papers": [self.entry, None]}, "papers[1] must be a JSON object"),
            ({"papers": [{"status": "downloaded"}]}, "papers[0].paper_id"),
        ):
            with self.subTest(manifest=manifest):
                atomic_write_json(self.run / reader.MANIFEST_FILE, manifest)
                result = subprocess.run(
                    [sys.executable, reader.__file__, "--run-dir", str(self.run)],
                    capture_output=True,
                    text=True,
                    check=False,
                )
                self.assertEqual(result.returncode, 2, result.stderr)
                self.assertIn(expected, result.stderr)
                self.assertNotIn("Traceback", result.stderr)
                self.assertEqual(result.stdout, "")
                self.assertFalse((self.run / reader.TEXT_DIRECTORY).exists())

    def test_managed_ref_is_verified_without_a_local_pdf_copy(self):
        entry = dict(
            self.entry,
            storage="managed",
            ref="paper:paper",
            revision="sha256:" + sha256((self.run / "paper.pdf").read_bytes()).hexdigest(),
            file_path=None,
        )
        self.assertTrue(verified_manifest_download(entry, self.run))
        self.assertFalse(verified_manifest_download(dict(entry, file_path="paper.pdf"), self.run))
        atomic_write_json(self.run / "downloads/manifest.json", {"papers": [entry]})
        self.assertEqual(reader.extract(self.run)["papers"], [])

    def test_oversized_pdf_is_rejected_before_extraction(self):
        with (self.run / "paper.pdf").open("r+b") as handle:
            handle.truncate(30 * 1024 * 1024 + 1)
        with self.assertRaises(ValueError):
            reader.extract(self.run)
        self.assertFalse((self.run / reader.TEXT_DIRECTORY).exists())

    def test_ref_only_and_escaped_paths_are_not_readable(self):
        for value in (None, "../paper.pdf", str(self.run / "paper.pdf")):
            with self.subTest(path=value):
                self.assertFalse(
                    verified_manifest_download(dict(self.entry, file_path=value), self.run)
                )

    def test_blank_pages_are_reported_not_claimed_read(self):
        writer = PdfWriter()
        writer.add_blank_page(612, 792)
        with (self.run / "paper.pdf").open("wb") as handle:
            writer.write(handle)
        self.entry.update(storage="run", revision=None)
        atomic_write_json(self.run / "downloads/manifest.json", {"papers": [self.entry]})
        entry = reader.extract(self.run)["papers"][0]
        self.assertEqual(entry["unavailable_pages"], [1])
        self.assertEqual(entry["text_pages"], 0)


if __name__ == "__main__":
    unittest.main()
