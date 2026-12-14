#!/usr/bin/env python3
"""
Offline vector index builder using EmbeddingGemma 2 (270M text-only module).
Reads all pages from data/bpa.db and writes:
  - data/vectors_text.f16       (float16 matrix, rows x dims, ~4.4 MB for 8659 x 256)
  - data/vectors_text.meta.json (model name, dims, rows, build timestamp)

Usage:
  python3 ingest/build_vectors.py --model google/embeddinggemma-2 --dims 256 --batch-size 32
"""

from __future__ import annotations

import argparse
import json
import sqlite3
import sys
import time
from pathlib import Path

ROOT_DIR = Path(__file__).resolve().parent.parent
DATA_DIR = ROOT_DIR / "data"
DB_PATH = DATA_DIR / "bpa.db"
VECTORS_PATH = DATA_DIR / "vectors_text.f16"
META_PATH = DATA_DIR / "vectors_text.meta.json"


def main() -> None:
    parser = argparse.ArgumentParser(description="Build offline EmbeddingGemma 2 vector index")
    parser.add_argument("--model", default="google/embeddinggemma-2", help="HuggingFace model ID or local path")
    parser.add_argument("--dims", type=int, default=256, choices=[128, 256, 512, 768], help="Matryoshka output dims")
    parser.add_argument("--batch-size", type=int, default=32, help="Encoding batch size (32 is safe for 8GB RAM)")
    args = parser.parse_args()

    if not DB_PATH.exists():
        sys.exit(f"Database not found: {DB_PATH}. Run ingest/build_db.py first.")

    try:
        import numpy as np
        from sentence_transformers import SentenceTransformer
    except ImportError:
        sys.exit(
            "Missing dependencies. Install in a Python 3.12/3.13 venv:\n"
            "  pip install sentence-transformers torch numpy\n"
            "Then re-run: python3 ingest/build_vectors.py"
        )

    conn = sqlite3.connect(f"file:{DB_PATH}?mode=ro", uri=True)
    rows = conn.execute(
        "SELECT id, section_title, raw_text FROM pages ORDER BY id ASC"
    ).fetchall()
    conn.close()

    texts = [
        f"小节：{sec}\n图注：{txt[:1500]}" if txt else f"小节：{sec}"
        for _, sec, txt in rows
    ]
    total = len(texts)
    print(f"Loaded {total} pages from {DB_PATH}")
    print(f"Loading model: {args.model} (text-only, target dims={args.dims}) ...")

    t0 = time.time()
    model = SentenceTransformer(args.model, trust_remote_code=True)
    print(f"Model loaded in {time.time() - t0:.1f}s. Encoding {total} pages ...")

    t1 = time.time()
    all_vecs = np.empty((total, args.dims), dtype=np.float16)
    for start in range(0, total, args.batch_size):
        end = min(total, start + args.batch_size)
        batch = texts[start:end]
        emb = model.encode(batch, normalize_embeddings=True, show_progress_bar=False)
        emb = np.asarray(emb[:, : args.dims], dtype=np.float32)
        norms = np.linalg.norm(emb, axis=1, keepdims=True)
        norms = np.where(norms > 0, norms, 1.0)
        emb = emb / norms
        all_vecs[start:end] = emb.astype(np.float16)
        if end % 512 < args.batch_size or end == total:
            elapsed = time.time() - t1
            rate = end / max(elapsed, 0.01)
            eta = (total - end) / max(rate, 0.01)
            print(f"  {end}/{total} ({end * 100 / total:.1f}%) | {rate:.1f} pages/s | ETA {eta:.0f}s")

    all_vecs.tofile(str(VECTORS_PATH))
    meta = {
        "model": args.model,
        "dims": args.dims,
        "rows": total,
        "dtype": "float16",
        "built_at": time.strftime("%Y-%m-%d %H:%M:%S"),
    }
    META_PATH.write_text(json.dumps(meta, ensure_ascii=False, indent=2), encoding="utf-8")
    size_mb = VECTORS_PATH.stat().st_size / (1024 * 1024)
    print(f"Done in {time.time() - t1:.1f}s | saved {VECTORS_PATH} ({size_mb:.2f} MB)")


if __name__ == "__main__":
    main()
