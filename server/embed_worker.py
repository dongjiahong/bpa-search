#!/usr/bin/env python3
"""
Isolated offline semantic-search worker for BPA Chart Encyclopedia.

Runs SentenceTransformer (EmbeddingGemma 2) in a short-lived subprocess so that:
1. Main app.py never imports torch / transformers / numpy (~30 MB resident).
2. Model loads on CPU in reduced precision (bfloat16/float16) to cut peak RAM in half.
3. Worker exits automatically after `--idle-secs` of inactivity (or when parent closes stdin),
   returning 100% of PyTorch memory to macOS.
"""

from __future__ import annotations

import argparse
import json
import os
import select
import sys
from pathlib import Path


def _load_model(model_name: str):
    os.environ.setdefault("HF_HUB_OFFLINE", "1")
    os.environ.setdefault("TRANSFORMERS_OFFLINE", "1")
    os.environ.setdefault("TOKENIZERS_PARALLELISM", "false")
    os.environ.setdefault("OMP_NUM_THREADS", "4")

    import torch
    from sentence_transformers import SentenceTransformer

    torch.set_num_threads(min(4, os.cpu_count() or 4))

    # Prefer bfloat16 on Apple Silicon CPU (faster & numerically stable), fall back to float16 then default.
    dtype_candidates = [torch.bfloat16, torch.float16, None]
    last_exc: Exception | None = None
    for dtype in dtype_candidates:
        kwargs: dict = {
            "device": "cpu",
            "trust_remote_code": True,
            "local_files_only": True,
        }
        if dtype is not None:
            kwargs["model_kwargs"] = {"dtype": dtype}
        try:
            model = SentenceTransformer(model_name, **kwargs)
            model.eval()
            return model, str(dtype)
        except Exception as exc:
            last_exc = exc
            # Retry without local_files_only if cache lookup failed for non-dtype reasons
            if dtype is None:
                try:
                    model = SentenceTransformer(model_name, device="cpu", trust_remote_code=True)
                    model.eval()
                    return model, "default"
                except Exception as exc2:
                    last_exc = exc2
    raise RuntimeError(f"Failed to load SentenceTransformer({model_name}): {last_exc}")


def main() -> int:
    parser = argparse.ArgumentParser(description="Isolated embedding search worker")
    parser.add_argument("--vectors", required=True, help="Path to vectors_text.f16")
    parser.add_argument("--meta", required=True, help="Path to vectors_text.meta.json")
    parser.add_argument("--idle-secs", type=float, default=300.0, help="Auto-exit after N idle seconds")
    args = parser.parse_args()

    meta = json.loads(Path(args.meta).read_text(encoding="utf-8"))
    dims = int(meta["dims"])
    rows = int(meta["rows"])
    model_name = meta.get("model", "google/embeddinggemma-2")

    import numpy as np
    import torch

    raw = np.fromfile(args.vectors, dtype=np.float16)
    vectors = raw.reshape(rows, dims).astype(np.float32)
    model, loaded_dtype = _load_model(model_name)

    # Signal readiness to parent
    sys.stdout.write(json.dumps({"ready": True, "dtype": loaded_dtype, "rows": rows, "dims": dims}) + "\n")
    sys.stdout.flush()

    fd = sys.stdin.fileno()
    idle_secs = max(5.0, float(args.idle_secs))

    while True:
        readable, _, _ = select.select([fd], [], [], idle_secs)
        if not readable:
            # Idle timeout reached — exit immediately so OS reclaims 100% of PyTorch memory
            os._exit(0)
        line = sys.stdin.readline()
        if not line:
            # Parent closed stdin or exited
            os._exit(0)
        line = line.strip()
        if not line:
            continue
        try:
            req = json.loads(line)
            if req.get("cmd") == "quit":
                os._exit(0)
            query = str(req.get("query", ""))
            top_k = int(req.get("top_k", 50))
            with torch.inference_mode():
                q_vec = model.encode([query], normalize_embeddings=True, show_progress_bar=False)[0]
            q_vec = np.asarray(q_vec[:dims], dtype=np.float32)
            norm = float(np.linalg.norm(q_vec))
            if norm > 0:
                q_vec /= norm
            scores = vectors @ q_vec
            k = min(max(1, top_k), len(scores))
            idx = np.argpartition(-scores, k - 1)[:k]
            idx = idx[np.argsort(-scores[idx])]
            hits = [[int(i), float(scores[i])] for i in idx]
            resp = {"ok": True, "hits": hits}
        except Exception as exc:
            resp = {"ok": False, "error": str(exc)}
        sys.stdout.write(json.dumps(resp) + "\n")
        sys.stdout.flush()

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
