#!/usr/bin/env python3
"""Convert a square PNG into a standard macOS .icns file (PNG chunks via sips)."""

from __future__ import annotations

import struct
import subprocess
import sys
import tempfile
from pathlib import Path

CHUNKS_SPEC = [
    (b"icp4", 16),
    (b"icp5", 32),
    (b"icp6", 64),
    (b"ic07", 128),
    (b"ic08", 256),
    (b"ic09", 512),
    (b"ic10", 1024),
    (b"ic11", 32),
    (b"ic12", 64),
    (b"ic13", 256),
    (b"ic14", 512),
]


def main() -> None:
    if len(sys.argv) != 3:
        sys.exit("Usage: make_icns.py <input.png> <output.icns>")
    src = Path(sys.argv[1])
    out = Path(sys.argv[2])
    if not src.exists():
        sys.exit(f"Icon not found: {src}")

    png_cache: dict[int, bytes] = {}
    with tempfile.TemporaryDirectory() as td:
        for size in sorted({s for _, s in CHUNKS_SPEC}):
            tmp_png = Path(td) / f"icon_{size}.png"
            subprocess.run(
                ["sips", "-s", "format", "png", "-z", str(size), str(size), str(src), "--out", str(tmp_png)],
                check=True,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
            )
            png_cache[size] = tmp_png.read_bytes()

    body = b"".join(
        struct.pack(">4sI", tag, len(png_cache[sz]) + 8) + png_cache[sz]
        for tag, sz in CHUNKS_SPEC
    )
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_bytes(struct.pack(">4sI", b"icns", len(body) + 8) + body)


if __name__ == "__main__":
    main()
