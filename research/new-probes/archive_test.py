"""Synthetic archive validation tests. No network or filesystem extraction."""
import base64
import hashlib
from io import BytesIO
import json
from pathlib import Path
import sys
import tarfile
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parent))
from snapshots import is_source, unpack
from registry import Reject, release


def fixture(extra=(), license_bytes=None):
    meta = {"name": "fixture", "version": "1.0.0", "repository": "github:fiction/example", "license": "MIT"}
    files = [
        ("package.json", json.dumps(meta).encode()),
        ("LICENSE", license_bytes or b"Copyright fixture. Permission is hereby granted, free of charge. Without warranty."),
        ("src/a.ts", b"export function a() { return 1; }"),
        ("src/a.d.ts", b"export declare function a(): number;"),
        ("dist/a.js", b"/* skipped */"),
        ("src/b.js", b"\x00\x01"),
        *extra,
    ]
    stream = BytesIO()
    with tarfile.open(mode="w:gz", fileobj=stream) as archive:
        for name, body in files:
            item = tarfile.TarInfo("package/" + name)
            if body is None:
                item.type = tarfile.SYMTYPE
                item.linkname = "src/a.ts"
                archive.addfile(item)
            else:
                item.size = len(body)
                archive.addfile(item, BytesIO(body))
    raw = stream.getvalue()
    record = {"version": "1.0.0", "repository": "fiction/example", "license": "MIT", "gitHead": "a" * 40,
              "integrity": "sha512-" + base64.b64encode(hashlib.sha512(raw).digest()).decode()}
    return record, raw


class ArchiveTests(unittest.TestCase):
    def test_old_only_and_current_missing(self):
        version, raw = fixture()
        a, files = unpack("fixture", version, raw, None)
        self.assertEqual(set(files), {"src/a.ts", "LICENSE"})
        self.assertEqual(a["screenedOut"], {"empty-or-binary": 1})
        b, _ = unpack("fixture", version, raw, {"src/gone.ts"})
        self.assertEqual(b["missing"], {"src/gone.ts": "absent-path"})

    def test_sri_and_identity(self):
        version, raw = fixture()
        with self.assertRaisesRegex(Reject, "sri-mismatch"):
            unpack("fixture", version, raw + b"x", None)
        with self.assertRaisesRegex(Reject, "package-identity"):
            unpack("different", version, raw, None)
        with self.assertRaisesRegex(Reject, "package-repository"):
            unpack("fixture", {**version, "repository": "other/name"}, raw, None)

    def test_archive_paths(self):
        for item in [("../escape", b"x"), ("src/alias", None), ("src/a.ts", b"two"), ("src/A.ts", b"two")]:
            with self.subTest(name=item[0]):
                version, raw = fixture([item])
                with self.assertRaises(Reject):
                    unpack("fixture", version, raw, None)
        for name in (".foo.js", "foo/AUX.js", "C:/file.js", "src/../a.js", "src/a.min.js", "test/a.js", "src/a.d.ts"):
            self.assertFalse(is_source(name))

    def test_notice(self):
        for version, raw in [fixture(license_bytes=b"missing"), fixture([("LICENSE.md", b"ambiguous")])]:
            with self.assertRaises(Reject):
                unpack("fixture", version, raw, None)

    def test_no_posthoc_version_fallback(self):
        releases = {"versions": {v: {} for v in ("1.9.0", "1.10.0", "2.0.0", "3.0.0-alpha.1")},
                    "time": {"1.9.0": "2022-12-29T00:00:00Z", "1.10.0": "2022-12-28T00:00:00Z",
                             "2.0.0": "2023-01-01T00:00:00Z", "3.0.0-alpha.1": "2022-12-28T00:00:00Z"}}
        chosen = release(releases, "2023-01-01T00:00:00Z")
        self.assertEqual(chosen["version"], "1.10.0")
        self.assertIsNone(chosen["gitHead"])


if __name__ == "__main__":
    unittest.main()
