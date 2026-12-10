#!/usr/bin/env python3
"""Bound TRIP storage on the Orange Pi, including yolo_output JSON results."""

from __future__ import annotations

import argparse
import time
from pathlib import Path


IMAGE_SUFFIXES = {".jpg", ".jpeg", ".png", ".bmp", ".tif", ".tiff", ".webp"}
RESULT_TEXT_SUFFIXES = {".json", ".txt"}


def remove(path: Path, stats: dict[str, int]) -> None:
    try:
        stats["bytes"] += path.stat().st_size
        path.unlink()
        stats["files"] += 1
    except OSError as exc:
        print(f"[WARN] cannot remove {path}: {exc}", flush=True)


def clean_root(
    root: Path,
    suffixes: set[str],
    keep_hours: float,
    max_per_folder: int,
    max_total: int,
    stats: dict[str, int],
) -> None:
    if not root.is_dir():
        return
    cutoff = time.time() - keep_hours * 3600
    files = [p for p in root.rglob("*") if p.is_file() and p.suffix.lower() in suffixes]
    for path in files:
        try:
            if path.stat().st_mtime < cutoff:
                remove(path, stats)
        except OSError:
            pass

    remaining = [p for p in files if p.is_file()]
    by_parent: dict[Path, list[Path]] = {}
    for path in remaining:
        by_parent.setdefault(path.parent, []).append(path)
    for paths in by_parent.values():
        paths.sort(key=lambda p: p.stat().st_mtime, reverse=True)
        for path in paths[max_per_folder:]:
            remove(path, stats)

    remaining = sorted((p for p in remaining if p.is_file()), key=lambda p: p.stat().st_mtime, reverse=True)
    for path in remaining[max_total:]:
        remove(path, stats)


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--root", default=str(Path(__file__).resolve().parent))
    args = parser.parse_args()
    root = Path(args.root).resolve()
    stats = {"files": 0, "bytes": 0}
    # Work PC keeps source screenshots for 30 minutes (and at most 500 per
    # camera). Keep the remote copy longer so its cleanup cannot cause the
    # next upload to resurrect an older local image.
    clean_root(root / "screenshot", IMAGE_SUFFIXES, 1.0, 1000, 5000, stats)
    clean_root(root / "output", IMAGE_SUFFIXES, 0.5, 500, 2000, stats)
    # Annotated pictures are bulky; keep decision JSON and text much longer so
    # a slow ToT/SUMO round trip does not lose its source and audit trail.
    clean_root(root / "yolo_output", IMAGE_SUFFIXES, 0.5, 500, 2000, stats)
    clean_root(root / "yolo_output", RESULT_TEXT_SUFFIXES, 24, 1000, 4000, stats)
    print(f"[cleanup] removed_files={stats['files']} freed_mb={stats['bytes'] / 1048576:.1f}", flush=True)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
