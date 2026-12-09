#!/usr/bin/env python3
"""Create a reproducible, allowlisted Cloud Build context; never upload the repo."""

import argparse
import gzip
import hashlib
import io
from pathlib import Path
import tarfile


ROOT = Path(__file__).resolve().parents[1]
# Deliberately explicit: review this list when adding runtime modules/migrations.
FILES = (
    "Dockerfile", "package.json", "package-lock.json", "tsconfig.json",
    "cloudbuild.yaml",
    "src/anthropic.ts", "src/app.ts", "src/auth.ts", "src/billing.ts", "src/config.ts",
    "src/database.ts", "src/errors.ts", "src/gemini.ts", "src/main.ts",
    "src/migrate.ts", "src/plans.ts", "src/store.ts", "src/types.ts",
    "migrations/001_initial.sql", "migrations/002_credit_entitlements.sql",
    "migrations/003_beta_launch.sql", "migrations/004_usage_tracking.sql",
)
IGNORE = b"*\n!Dockerfile\n!package.json\n!package-lock.json\n!tsconfig.json\n!src\n!src/**\n!migrations\n!migrations/**\n"


def release_bytes(root: Path) -> bytes:
    """Reject linked inputs and freeze archive order, permissions and timestamps."""
    entries = {".dockerignore": IGNORE}
    for name in FILES:
        source = root / name
        if any(path.is_symlink() for path in [source, *source.parents] if path != root.parent):
            raise ValueError(f"Refusing symlink in release input: {name}")
        if not source.is_file():
            raise ValueError(f"Missing release input: {name}")
        entries[name] = source.read_bytes()
    # Catch a new production module/migration rather than silently omit it.
    for directory, suffix in (("src", ".ts"), ("migrations", ".sql")):
        actual = {p.relative_to(root).as_posix() for p in (root / directory).rglob(f"*{suffix}")}
        unknown = actual - set(FILES)
        if unknown:
            raise ValueError(f"Review new release inputs before packaging: {', '.join(sorted(unknown))}")
    output = io.BytesIO()
    with gzip.GzipFile(fileobj=output, mode="wb", filename="", mtime=0) as compressed:
        with tarfile.open(fileobj=compressed, mode="w", format=tarfile.USTAR_FORMAT) as archive:
            for name, contents in sorted(entries.items()):
                item = tarfile.TarInfo(name)
                item.size = len(contents)
                item.mode = 0o644
                archive.addfile(item, io.BytesIO(contents))
    return output.getvalue()


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output", type=Path, help="New .tar.gz path outside the source tree")
    args = parser.parse_args()
    destination = args.output.expanduser().absolute()
    if ROOT == destination or ROOT in destination.parents:
        parser.error("write the archive outside service/")
    contents = release_bytes(ROOT)
    # Exclusive create avoids accidentally overwriting a prior reviewed release.
    with destination.open("xb") as handle:
        handle.write(contents)
    print(f"{hashlib.sha256(contents).hexdigest()}  {destination}")
    print(f"{len(FILES) + 1} allowlisted files; {len(contents)} bytes")


if __name__ == "__main__":
    main()
