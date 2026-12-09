"""Verify archive boundaries without touching real credentials or cloud resources."""

import io
from pathlib import Path
import tarfile
import tempfile
import unittest

from package_release import FILES, release_bytes


class ReleasePackageTests(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        self.root = Path(self.directory.name).resolve()
        for name in FILES:
            target = self.root / name
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_text("fixture\n")

    def test_deterministic_and_excludes_unlisted_files(self):
        for name in (".env", ".env.production", "node_modules/key", "test/fixture.ts", "draft.fdx", "src/secret.txt"):
            target = self.root / name
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_text("DO-NOT-PACKAGE")
        first = release_bytes(self.root)
        self.assertEqual(first, release_bytes(self.root))
        with tarfile.open(fileobj=io.BytesIO(first), mode="r:gz") as archive:
            self.assertEqual(set(archive.getnames()), set(FILES) | {".dockerignore"})
            for member in archive.getmembers():
                self.assertTrue(member.isfile())
                self.assertEqual(member.mtime, 0)
                self.assertNotIn(b"DO-NOT-PACKAGE", archive.extractfile(member).read())

    def test_rejects_symlinked_source(self):
        source = self.root / "src/main.ts"
        source.unlink()
        source.symlink_to(self.root / "package.json")
        with self.assertRaisesRegex(ValueError, "symlink"):
            release_bytes(self.root)

    def test_rejects_unreviewed_runtime_module(self):
        (self.root / "src/new.ts").write_text("new module")
        with self.assertRaisesRegex(ValueError, "new release inputs"):
            release_bytes(self.root)

    def test_rejects_missing_migration(self):
        (self.root / "migrations/001_initial.sql").unlink()
        with self.assertRaisesRegex(ValueError, "Missing release input"):
            release_bytes(self.root)


if __name__ == "__main__":
    unittest.main()
