#!/usr/bin/env python3
"""
Lightweight local HTTP backend for BPA Chart Encyclopedia:
- Read-only full-text + optional offline EmbeddingGemma 2 vector search (data/bpa.db + vectors_text.f16)
- Separate persistent user study store (data/user_notes.db) for PDF annotations, bookmarks, and notes
- Zero-resident-memory MuPDF single-page rendering (`mutool draw`) with bounded LRU cache
"""

from __future__ import annotations

import argparse
import json
import os
import re
import select
import signal
import sqlite3
import subprocess
import sys
import threading
import time
from collections import OrderedDict
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlparse

ROOT_DIR = Path(__file__).resolve().parent.parent
DATA_DIR = ROOT_DIR / "data"
DB_PATH = DATA_DIR / "bpa.db"
USER_DB_PATH = DATA_DIR / "user_notes.db"
TOPICS_PATH = DATA_DIR / "topics.json"
VECTORS_PATH = DATA_DIR / "vectors_text.f16"
VECTORS_META_PATH = DATA_DIR / "vectors_text.meta.json"
WORKER_SCRIPT = Path(__file__).resolve().parent / "embed_worker.py"
MUTOOL_BIN = "/opt/homebrew/bin/mutool" if Path("/opt/homebrew/bin/mutool").exists() else "mutool"

MAX_IMAGE_CACHE = 24


class PageImageCache:
    def __init__(self, max_items: int = MAX_IMAGE_CACHE) -> None:
        self._max_items = max_items
        self._cache: OrderedDict[tuple[str, int, int], bytes] = OrderedDict()
        self._lock = threading.Lock()

    def get(self, key: tuple[str, int, int]) -> bytes | None:
        with self._lock:
            val = self._cache.get(key)
            if val is not None:
                self._cache.move_to_end(key)
            return val

    def put(self, key: tuple[str, int, int], data: bytes) -> None:
        with self._lock:
            self._cache[key] = data
            self._cache.move_to_end(key)
            while len(self._cache) > self._max_items:
                self._cache.popitem(last=False)


class UserDataStore:
    """Persistent SQLite store for PDF annotations, bookmarks, and page study notes."""

    def __init__(self, db_path: Path) -> None:
        self.db_path = db_path
        db_path.parent.mkdir(parents=True, exist_ok=True)
        self._lock = threading.Lock()
        self._init_schema()

    def _conn(self) -> sqlite3.Connection:
        conn = sqlite3.connect(str(self.db_path))
        conn.row_factory = sqlite3.Row
        return conn

    def _init_schema(self) -> None:
        with self._lock:
            conn = self._conn()
            conn.executescript(
                """
                PRAGMA journal_mode = WAL;

                CREATE TABLE IF NOT EXISTS annotations (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    file_name TEXT NOT NULL,
                    file_page INTEGER NOT NULL,
                    book_page INTEGER NOT NULL,
                    tool TEXT NOT NULL,
                    color TEXT NOT NULL,
                    stroke_width REAL NOT NULL,
                    payload_json TEXT NOT NULL,
                    created_at TEXT NOT NULL
                );
                CREATE INDEX IF NOT EXISTS idx_ann_page ON annotations(file_name, file_page);

                CREATE TABLE IF NOT EXISTS bookmarks (
                    file_name TEXT NOT NULL,
                    file_page INTEGER NOT NULL,
                    book_page INTEGER NOT NULL,
                    section_title TEXT NOT NULL,
                    tag TEXT NOT NULL DEFAULT '重点',
                    created_at TEXT NOT NULL,
                    PRIMARY KEY (file_name, file_page)
                );

                CREATE TABLE IF NOT EXISTS page_notes (
                    file_name TEXT NOT NULL,
                    file_page INTEGER NOT NULL,
                    book_page INTEGER NOT NULL,
                    section_title TEXT NOT NULL,
                    content TEXT NOT NULL,
                    updated_at TEXT NOT NULL,
                    PRIMARY KEY (file_name, file_page)
                );

                CREATE TABLE IF NOT EXISTS user_prefs (
                    key TEXT PRIMARY KEY,
                    value TEXT NOT NULL
                );
                """
            )
            conn.commit()
            conn.close()

    def get_page_state(self, file_name: str, file_page: int) -> dict:
        conn = self._conn()
        anns = conn.execute(
            """
            SELECT id, file_name, file_page, book_page, tool, color, stroke_width, payload_json, created_at
            FROM annotations
            WHERE file_name = ? AND file_page = ?
            ORDER BY id ASC
            """,
            (file_name, file_page),
        ).fetchall()
        bm = conn.execute(
            "SELECT tag, created_at FROM bookmarks WHERE file_name = ? AND file_page = ?",
            (file_name, file_page),
        ).fetchone()
        note = conn.execute(
            "SELECT content, updated_at FROM page_notes WHERE file_name = ? AND file_page = ?",
            (file_name, file_page),
        ).fetchone()
        conn.close()

        parsed_anns = []
        for a in anns:
            parsed_anns.append(
                {
                    "id": int(a["id"]),
                    "file_name": a["file_name"],
                    "file_page": int(a["file_page"]),
                    "book_page": int(a["book_page"]),
                    "tool": a["tool"],
                    "color": a["color"],
                    "stroke_width": float(a["stroke_width"]),
                    "payload": json.loads(a["payload_json"]),
                    "created_at": a["created_at"],
                }
            )
        return {
            "annotations": parsed_anns,
            "bookmarked": bm is not None,
            "bookmark_tag": bm["tag"] if bm else None,
            "note": note["content"] if note else "",
        }

    def add_annotation(self, data: dict) -> dict:
        now = time.strftime("%Y-%m-%d %H:%M:%S")
        with self._lock:
            conn = self._conn()
            cur = conn.execute(
                """
                INSERT INTO annotations (file_name, file_page, book_page, tool, color, stroke_width, payload_json, created_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    data["file_name"],
                    int(data["file_page"]),
                    int(data.get("book_page", 0)),
                    data["tool"],
                    data.get("color", "#DC2626"),
                    float(data.get("stroke_width", 2.5)),
                    json.dumps(data.get("payload", {}), ensure_ascii=False),
                    now,
                ),
            )
            ann_id = int(cur.lastrowid)
            conn.commit()
            conn.close()
        return {
            "id": ann_id,
            "file_name": data["file_name"],
            "file_page": int(data["file_page"]),
            "book_page": int(data.get("book_page", 0)),
            "tool": data["tool"],
            "color": data.get("color", "#DC2626"),
            "stroke_width": float(data.get("stroke_width", 2.5)),
            "payload": data.get("payload", {}),
            "created_at": now,
        }

    def delete_annotation(self, ann_id: int) -> None:
        with self._lock:
            conn = self._conn()
            conn.execute("DELETE FROM annotations WHERE id = ?", (ann_id,))
            conn.commit()
            conn.close()

    def clear_page_annotations(self, file_name: str, file_page: int) -> None:
        with self._lock:
            conn = self._conn()
            conn.execute(
                "DELETE FROM annotations WHERE file_name = ? AND file_page = ?",
                (file_name, file_page),
            )
            conn.commit()
            conn.close()

    def toggle_bookmark(
        self, file_name: str, file_page: int, book_page: int, section_title: str, tag: str = "重点"
    ) -> bool:
        with self._lock:
            conn = self._conn()
            exists = conn.execute(
                "SELECT 1 FROM bookmarks WHERE file_name = ? AND file_page = ?",
                (file_name, file_page),
            ).fetchone()
            if exists:
                conn.execute(
                    "DELETE FROM bookmarks WHERE file_name = ? AND file_page = ?",
                    (file_name, file_page),
                )
                bookmarked = False
            else:
                conn.execute(
                    """
                    INSERT INTO bookmarks (file_name, file_page, book_page, section_title, tag, created_at)
                    VALUES (?, ?, ?, ?, ?, ?)
                    """,
                    (file_name, file_page, book_page, section_title, tag, time.strftime("%Y-%m-%d %H:%M:%S")),
                )
                bookmarked = True
            conn.commit()
            conn.close()
        return bookmarked

    def save_note(
        self, file_name: str, file_page: int, book_page: int, section_title: str, content: str
    ) -> None:
        now = time.strftime("%Y-%m-%d %H:%M:%S")
        with self._lock:
            conn = self._conn()
            if not content.strip():
                conn.execute(
                    "DELETE FROM page_notes WHERE file_name = ? AND file_page = ?",
                    (file_name, file_page),
                )
            else:
                conn.execute(
                    """
                    INSERT INTO page_notes (file_name, file_page, book_page, section_title, content, updated_at)
                    VALUES (?, ?, ?, ?, ?, ?)
                    ON CONFLICT(file_name, file_page) DO UPDATE SET
                        content = excluded.content,
                        section_title = excluded.section_title,
                        updated_at = excluded.updated_at
                    """,
                    (file_name, file_page, book_page, section_title, content, now),
                )
            conn.commit()
            conn.close()

    def list_bookmarks(self) -> list[dict]:
        conn = self._conn()
        rows = conn.execute(
            """
            SELECT file_name, file_page, book_page, section_title, tag, created_at
            FROM bookmarks
            ORDER BY created_at DESC
            """
        ).fetchall()
        conn.close()
        return [dict(r) for r in rows]

    def list_annotated_pages(self) -> list[dict]:
        conn = self._conn()
        rows = conn.execute(
            """
            SELECT file_name, file_page, MAX(book_page) AS book_page, COUNT(*) AS ann_count, MAX(created_at) AS last_at
            FROM annotations
            GROUP BY file_name, file_page
            ORDER BY last_at DESC
            """
        ).fetchall()
        note_rows = conn.execute(
            "SELECT file_name, file_page, book_page, section_title, content, updated_at FROM page_notes"
        ).fetchall()
        conn.close()

        merged: dict[tuple[str, int], dict] = {}
        for r in rows:
            key = (r["file_name"], int(r["file_page"]))
            merged[key] = {
                "file_name": r["file_name"],
                "file_page": int(r["file_page"]),
                "book_page": int(r["book_page"]),
                "section_title": "",
                "ann_count": int(r["ann_count"]),
                "note_preview": "",
                "updated_at": r["last_at"],
            }
        for n in note_rows:
            key = (n["file_name"], int(n["file_page"]))
            entry = merged.get(key)
            if entry is None:
                merged[key] = {
                    "file_name": n["file_name"],
                    "file_page": int(n["file_page"]),
                    "book_page": int(n["book_page"]),
                    "section_title": n["section_title"],
                    "ann_count": 0,
                    "note_preview": n["content"][:80],
                    "updated_at": n["updated_at"],
                }
            else:
                entry["section_title"] = n["section_title"]
                entry["note_preview"] = n["content"][:80]
                if n["updated_at"] > entry["updated_at"]:
                    entry["updated_at"] = n["updated_at"]

        return sorted(merged.values(), key=lambda x: x["updated_at"], reverse=True)

    def get_prefs(self) -> dict[str, str]:
        conn = self._conn()
        rows = conn.execute("SELECT key, value FROM user_prefs").fetchall()
        conn.close()
        return {r["key"]: r["value"] for r in rows}

    def set_pref(self, key: str, value: str) -> dict[str, str]:
        with self._lock:
            conn = self._conn()
            conn.execute(
                "INSERT INTO user_prefs (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
                (key, value),
            )
            conn.commit()
            rows = conn.execute("SELECT key, value FROM user_prefs").fetchall()
            conn.close()
        return {r["key"]: r["value"] for r in rows}


class OptionalVectorEngine:
    """Subprocess-isolated offline vector search with automatic idle memory release."""

    def __init__(self, idle_unload_secs: float = 300.0) -> None:
        self.available = False
        self._lock = threading.Lock()
        self._meta = None
        self._proc: subprocess.Popen[str] | None = None
        self._idle_unload_secs = float(os.environ.get("BPA_EMBED_IDLE_SECS", idle_unload_secs))
        self._last_error: str | None = None
        self.refresh_availability()

    def refresh_availability(self) -> None:
        if VECTORS_PATH.exists() and VECTORS_META_PATH.exists() and WORKER_SCRIPT.exists():
            try:
                self._meta = json.loads(VECTORS_META_PATH.read_text(encoding="utf-8"))
                self.available = True
                return
            except Exception:
                pass
        self.available = False

    def _reap_if_exited(self) -> None:
        if self._proc is not None and self._proc.poll() is not None:
            try:
                self._proc.wait(timeout=0.5)
            except Exception:
                pass
            self._proc = None

    def status(self) -> dict:
        if not self.available:
            self.refresh_availability()
        with self._lock:
            self._reap_if_exited()
            loaded = self._proc is not None
        return {
            "semantic_ready": self.available,
            "model_loaded": loaded,
            "meta": self._meta or {},
        }

    def _start_worker_locked(self) -> subprocess.Popen[str]:
        self._reap_if_exited()
        if self._proc is not None:
            return self._proc
        proc = subprocess.Popen(
            [
                sys.executable,
                str(WORKER_SCRIPT),
                "--vectors",
                str(VECTORS_PATH),
                "--meta",
                str(VECTORS_META_PATH),
                "--idle-secs",
                str(self._idle_unload_secs),
            ],
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
            text=True,
            encoding="utf-8",
            bufsize=1,
        )
        ready_line = proc.stdout.readline() if proc.stdout else ""
        if not ready_line:
            proc.kill()
            proc.wait(timeout=2)
            raise RuntimeError("Embed worker exited before becoming ready")
        ready = json.loads(ready_line)
        if not ready.get("ready"):
            proc.kill()
            proc.wait(timeout=2)
            raise RuntimeError(f"Embed worker failed to start: {ready}")
        self._proc = proc
        return proc

    def shutdown(self) -> None:
        with self._lock:
            proc = self._proc
            self._proc = None
        if proc is None:
            return
        try:
            if proc.poll() is None:
                if proc.stdin:
                    try:
                        proc.stdin.write(json.dumps({"cmd": "quit"}) + "\n")
                        proc.stdin.flush()
                        proc.stdin.close()
                    except Exception:
                        pass
                proc.wait(timeout=2.0)
        except Exception:
            try:
                proc.terminate()
                proc.wait(timeout=1.0)
            except Exception:
                try:
                    proc.kill()
                except Exception:
                    pass

    def search(self, query: str, top_k: int = 50) -> list[tuple[int, float]]:
        if not self.available:
            return []
        with self._lock:
            for attempt in range(2):
                try:
                    proc = self._start_worker_locked()
                    assert proc.stdin is not None and proc.stdout is not None
                    proc.stdin.write(json.dumps({"query": query, "top_k": int(top_k)}, ensure_ascii=False) + "\n")
                    proc.stdin.flush()
                    resp_line = proc.stdout.readline()
                    if not resp_line:
                        self._reap_if_exited()
                        if self._proc is not None:
                            self._proc.kill()
                            self._proc.wait(timeout=1)
                            self._proc = None
                        if attempt == 0:
                            continue
                        raise RuntimeError("Embed worker closed unexpectedly")
                    resp = json.loads(resp_line)
                    if not resp.get("ok"):
                        raise RuntimeError(resp.get("error", "Unknown embed worker error"))
                    self._last_error = None
                    return [(int(pid), float(score)) for pid, score in resp.get("hits", [])]
                except Exception as exc:
                    self._last_error = str(exc)
                    self._reap_if_exited()
                    if attempt == 0 and self._proc is None:
                        continue
                    return []
        return []


class SearchEngine:
    def __init__(self, db_path: Path) -> None:
        if not db_path.exists():
            raise FileNotFoundError(f"Database not found: {db_path}")
        self.db_path = db_path
        self.image_cache = PageImageCache()
        self.vector_engine = OptionalVectorEngine()
        self.user_store = UserDataStore(USER_DB_PATH)
        conn = self._conn()
        row = conn.execute("SELECT value FROM meta WHERE key = 'pdf_dir'").fetchone()
        self._cover_page_ids = self._load_cover_page_ids(conn)
        conn.close()
        env_pdf_dir = os.environ.get("BPA_PDF_DIR", "").strip()
        if env_pdf_dir and Path(env_pdf_dir).exists():
            self.pdf_dir = Path(env_pdf_dir)
        elif row and Path(row[0]).exists():
            self.pdf_dir = Path(row[0])
        else:
            self.pdf_dir = ROOT_DIR.parent

    @classmethod
    def _load_cover_page_ids(cls, conn: sqlite3.Connection) -> set[int]:
        """Identify chapter/section divider cover pages & TOC pages so search ranks real chart pages first."""
        cover_ids: set[int] = set()
        section_keys = {
            (r["file_name"], int(r["file_page"]))
            for r in conn.execute("SELECT file_name, file_page FROM sections").fetchall()
        }
        for r in conn.execute(
            "SELECT id, file_name, file_page, book_page, section_title, raw_text FROM pages"
        ):
            pid = int(r["id"])
            book_page = int(r["book_page"])
            if book_page <= 12:
                cover_ids.add(pid)
                continue
            if (r["file_name"], int(r["file_page"])) in section_keys:
                cleaned = cls._clean_page_text(r["raw_text"] or "")
                norm_text = re.sub(r"\s+", "", cleaned)
                norm_sec = re.sub(r"\s+", "", r["section_title"] or "")
                if len(norm_text) <= 40 or norm_text == norm_sec:
                    cover_ids.add(pid)
        return cover_ids

    @staticmethod
    def _clean_page_text(raw_text: str) -> str:
        """Strip recurring footer boilerplate (@喻无为 / 返回目录页提示) from extracted PDF text."""
        lines = []
        for line in (raw_text or "").splitlines():
            s = line.strip()
            if not s:
                continue
            if s.startswith("@喻无为") or "点击这里可以返回目录页" in s or "本文档免费开源" in s:
                continue
            lines.append(s)
        return "\n".join(lines)

    @classmethod
    def _extract_page_title(cls, raw_text: str, section_title: str) -> str:
        """Extract the specific chart title (first meaningful caption line) for a page."""
        cleaned = cls._clean_page_text(raw_text)
        lines = [ln.strip() for ln in cleaned.splitlines() if ln.strip()]
        if not lines:
            return section_title
        first = lines[0]
        if len(first) > 72:
            return first[:72] + "…"
        return first

    def _conn(self) -> sqlite3.Connection:
        conn = sqlite3.connect(f"file:{self.db_path}?mode=ro", uri=True)
        conn.row_factory = sqlite3.Row
        return conn

    def stats(self) -> dict:
        conn = self._conn()
        meta = dict(conn.execute("SELECT key, value FROM meta").fetchall())
        conn.close()
        return {
            "total_pages": int(meta.get("total_pages", 0)),
            "non_empty_pages": int(meta.get("non_empty_pages", 0)),
            "total_chars": int(meta.get("total_chars", 0)),
            "total_sections": int(meta.get("total_sections", 0)),
            "built_at": meta.get("built_at", ""),
            "pdf_dir": str(self.pdf_dir),
            **self.vector_engine.status(),
        }

    def list_sections(self, q: str = "", limit: int = 600) -> list[dict]:
        conn = self._conn()
        q = q.strip()
        if q:
            rows = conn.execute(
                """
                SELECT id, section_title, file_name, file_page, book_page
                FROM sections
                WHERE section_title LIKE ?
                ORDER BY book_page ASC
                LIMIT ?
                """,
                (f"%{q}%", limit),
            ).fetchall()
        else:
            rows = conn.execute(
                """
                SELECT id, section_title, file_name, file_page, book_page
                FROM sections
                ORDER BY book_page ASC
                LIMIT ?
                """,
                (limit,),
            ).fetchall()
        conn.close()
        return [dict(r) for r in rows]

    def get_topics(self) -> dict:
        if not TOPICS_PATH.exists():
            return {
                "source": "",
                "total_categories": 0,
                "total_pairs": 0,
                "total_items": 0,
                "matched_items": 0,
                "bookmarked_items": 0,
                "annotated_items": 0,
                "categories": [],
            }
        data = json.loads(TOPICS_PATH.read_text(encoding="utf-8"))
        bookmarks = self.user_store.list_bookmarks()
        annotated = self.enrich_annotated_pages()
        bm_sections = {b["section_title"] for b in bookmarks if b.get("section_title")}
        bm_pages = {(b["file_name"], int(b["file_page"])) for b in bookmarks}
        ann_sections = {a["section_title"] for a in annotated if a.get("section_title")}
        ann_pages = {(a["file_name"], int(a["file_page"])) for a in annotated}

        def enrich_item(item: dict | None) -> dict | None:
            if not item:
                return None
            sec = item.get("section_title") or ""
            key = (item.get("file_name"), int(item["file_page"])) if item.get("file_name") and item.get("file_page") else None
            return {
                **item,
                "bookmarked": (sec in bm_sections) or (key in bm_pages if key else False),
                "annotated": (sec in ann_sections) or (key in ann_pages if key else False),
            }

        enriched_cats = []
        total_bm = 0
        total_ann = 0
        for cat in data.get("categories", []):
            cat_bm = 0
            cat_ann = 0
            new_pairs = []
            for pair in cat.get("pairs", []):
                left = enrich_item(pair.get("left"))
                right = enrich_item(pair.get("right"))
                for side in (left, right):
                    if side:
                        if side["bookmarked"]:
                            cat_bm += 1
                        if side["annotated"]:
                            cat_ann += 1
                new_pairs.append({"left": left, "right": right})
            total_bm += cat_bm
            total_ann += cat_ann
            enriched_cats.append({
                **cat,
                "bookmarked_count": cat_bm,
                "annotated_count": cat_ann,
                "pairs": new_pairs,
            })
        return {
            **data,
            "bookmarked_items": total_bm,
            "annotated_items": total_ann,
            "categories": enriched_cats,
        }

    def enrich_annotated_pages(self) -> list[dict]:
        items = self.user_store.list_annotated_pages()
        if not items:
            return []
        conn = self._conn()
        for it in items:
            if not it.get("section_title"):
                row = conn.execute(
                    "SELECT section_title, book_page FROM pages WHERE file_name = ? AND file_page = ?",
                    (it["file_name"], it["file_page"]),
                ).fetchone()
                if row:
                    it["section_title"] = row["section_title"]
                    it["book_page"] = int(row["book_page"])
        conn.close()
        return items

    @classmethod
    def _make_snippet(cls, text: str, terms: list[str], max_len: int = 120, page_title: str = "") -> str:
        cleaned_lines = cls._clean_page_text(text)
        clean = re.sub(r"\s+", " ", cleaned_lines).strip()
        if not clean:
            return ""
        if page_title and clean.startswith(page_title) and len(clean) > len(page_title) + 8:
            body_only = clean[len(page_title):].lstrip(" ：:·-，,")
            if body_only:
                clean = body_only
        pos = -1
        for t in terms:
            idx = clean.lower().find(t.lower())
            if idx != -1:
                pos = idx
                break
        if pos == -1:
            return clean[:max_len] + ("..." if len(clean) > max_len else "")
        start = max(0, pos - 24)
        end = min(len(clean), start + max_len)
        prefix = "..." if start > 0 else ""
        suffix = "..." if end < len(clean) else ""
        return f"{prefix}{clean[start:end]}{suffix}"

    def _fts_search(self, conn: sqlite3.Connection, terms: list[str], limit: int) -> list[tuple[int, float]]:
        long_terms = [t for t in terms if len(t) >= 3]
        short_terms = [t for t in terms if len(t) < 3]

        if long_terms:
            fts_query = " AND ".join('"' + t.replace('"', '""') + '"' for t in long_terms)
            where_extra = ""
            params: list = [fts_query]
            for st in short_terms:
                where_extra += " AND (p.section_title LIKE ? OR p.raw_text LIKE ?)"
                like_val = f"%{st}%"
                params.extend([like_val, like_val])
            params.append(limit)
            sql = f"""
                SELECT p.id, bm25(pages_fts, 4.0, 1.0) AS rank_score
                FROM pages_fts
                JOIN pages p ON p.id = pages_fts.rowid
                WHERE pages_fts MATCH ?
                {where_extra}
                ORDER BY rank_score ASC
                LIMIT ?
            """
            rows = conn.execute(sql, params).fetchall()
            return [(int(r["id"]), float(-r["rank_score"])) for r in rows]

        clauses = []
        score_exprs = []
        select_params = []
        where_params = []
        for t in terms:
            like_val = f"%{t}%"
            clauses.append("(section_title LIKE ? OR raw_text LIKE ?)")
            where_params.extend([like_val, like_val])
            score_exprs.append("(CASE WHEN section_title LIKE ? THEN 5 ELSE 0 END)")
            select_params.append(like_val)
        sql = f"""
            SELECT id, ({' + '.join(score_exprs)}) AS title_boost
            FROM pages
            WHERE {' AND '.join(clauses)}
            ORDER BY title_boost DESC, book_page ASC
            LIMIT ?
        """
        rows = conn.execute(sql, select_params + where_params + [limit]).fetchall()
        return [(int(r["id"]), float(r["title_boost"] + 1)) for r in rows]

    def search(self, query: str, mode: str = "hybrid", limit: int = 60) -> dict:
        t0 = time.perf_counter()
        q = query.strip()
        if not q:
            return {
                "query": "",
                "mode": mode,
                "semantic_used": False,
                "elapsed_ms": 0,
                "total": 0,
                "results": [],
            }

        terms = [t for t in re.split(r"\s+", q) if t]
        candidate_k = max(limit * 3, 120)
        conn = self._conn()
        fts_hits = self._fts_search(conn, terms, limit=candidate_k)
        fts_set = {pid for pid, _ in fts_hits}

        use_semantic = mode == "hybrid" and self.vector_engine.available
        vec_hits: list[tuple[int, float]] = []
        vec_map: dict[int, float] = {}
        if use_semantic:
            vec_hits = self.vector_engine.search(q, top_k=candidate_k)
            vec_map = {pid: score for pid, score in vec_hits}

        if use_semantic and vec_hits:
            rrf: dict[int, float] = {}
            k_const = 60.0
            for rank, (pid, _) in enumerate(fts_hits, start=1):
                rrf[pid] = rrf.get(pid, 0.0) + 1.2 / (k_const + rank)
            for rank, (pid, _) in enumerate(vec_hits, start=1):
                rrf[pid] = rrf.get(pid, 0.0) + 1.0 / (k_const + rank)
            ordered_all = [pid for pid, _ in sorted(rrf.items(), key=lambda x: -x[1])]
            score_map = rrf
            actual_mode = "hybrid"
            semantic_used = True
        else:
            ordered_all = [pid for pid, _ in fts_hits]
            score_map = dict(fts_hits)
            actual_mode = "fts"
            semantic_used = False

        # Prioritize specific K-line chart pages over chapter cover / TOC pages
        chart_ids = [pid for pid in ordered_all if pid not in self._cover_page_ids]
        cover_ids = [pid for pid in ordered_all if pid in self._cover_page_ids]
        ranked_ids = (chart_ids + cover_ids)[:limit]

        results = []
        if ranked_ids:
            placeholders = ",".join("?" for _ in ranked_ids)
            rows = conn.execute(
                f"""
                SELECT id, file_name, file_page, book_page, section_title, raw_text
                FROM pages
                WHERE id IN ({placeholders})
                """,
                ranked_ids,
            ).fetchall()
            row_map = {int(r["id"]): r for r in rows}
            for pid in ranked_ids:
                r = row_map.get(pid)
                if not r:
                    continue
                in_fts = pid in fts_set
                in_vec = pid in vec_map
                if in_fts and in_vec:
                    match_type = "both"
                elif in_vec:
                    match_type = "semantic"
                else:
                    match_type = "fts"
                page_title = self._extract_page_title(r["raw_text"], r["section_title"])
                results.append(
                    {
                        "id": pid,
                        "file_name": r["file_name"],
                        "file_page": int(r["file_page"]),
                        "book_page": int(r["book_page"]),
                        "section_title": r["section_title"],
                        "page_title": page_title,
                        "is_cover": pid in self._cover_page_ids,
                        "snippet": self._make_snippet(r["raw_text"], terms, page_title=page_title),
                        "score": round(float(score_map.get(pid, 0.0)), 4),
                        "match_type": match_type,
                        "semantic_score": round(float(vec_map[pid]), 3) if in_vec else None,
                    }
                )
        conn.close()
        elapsed_ms = round((time.perf_counter() - t0) * 1000, 1)
        return {
            "query": q,
            "mode": actual_mode,
            "semantic_used": semantic_used,
            "semantic_error": getattr(self.vector_engine, "_last_error", None) if (use_semantic and not semantic_used) else None,
            "elapsed_ms": elapsed_ms,
            "total": len(results),
            "results": results,
        }

    def page_info(self, file_name: str, file_page: int) -> dict | None:
        conn = self._conn()
        row = conn.execute(
            """
            SELECT id, file_name, file_page, book_page, section_title, raw_text
            FROM pages
            WHERE file_name = ? AND file_page = ?
            """,
            (file_name, file_page),
        ).fetchone()
        if not row:
            conn.close()
            return None
        pid = int(row["id"])
        prev_row = conn.execute(
            "SELECT file_name, file_page, book_page FROM pages WHERE id = ?", (pid - 1,)
        ).fetchone()
        next_row = conn.execute(
            "SELECT file_name, file_page, book_page FROM pages WHERE id = ?", (pid + 1,)
        ).fetchone()
        conn.close()
        user_state = self.user_store.get_page_state(file_name, file_page)
        return {
            "id": pid,
            "file_name": row["file_name"],
            "file_page": int(row["file_page"]),
            "book_page": int(row["book_page"]),
            "section_title": row["section_title"],
            "raw_text": row["raw_text"],
            "prev": dict(prev_row) if prev_row else None,
            "next": dict(next_row) if next_row else None,
            **user_state,
        }

    def render_page_png(self, file_name: str, file_page: int, width: int = 1800) -> bytes:
        safe_name = Path(file_name).name
        pdf_path = self.pdf_dir / safe_name
        if not pdf_path.exists() or pdf_path.suffix.lower() != ".pdf":
            raise FileNotFoundError(f"PDF not found: {safe_name}")

        width = max(800, min(4000, int(width)))
        cache_key = (safe_name, int(file_page), width)
        cached = self.image_cache.get(cache_key)
        if cached is not None:
            return cached

        proc = subprocess.run(
            [
                MUTOOL_BIN,
                "draw",
                "-w",
                str(width),
                "-F",
                "png",
                "-o",
                "-",
                str(pdf_path),
                str(int(file_page)),
            ],
            capture_output=True,
            check=True,
            timeout=15,
        )
        png_bytes = proc.stdout
        if not png_bytes:
            raise RuntimeError("MuPDF returned empty PNG output")
        self.image_cache.put(cache_key, png_bytes)
        return png_bytes


def make_handler(engine: SearchEngine):
    class Handler(BaseHTTPRequestHandler):
        def log_message(self, format: str, *args) -> None:  # noqa: A002
            pass

        def _read_json_body(self) -> dict:
            length = int(self.headers.get("Content-Length", "0"))
            raw = self.rfile.read(length) if length > 0 else b"{}"
            return json.loads(raw.decode("utf-8"))

        def _send_json(self, payload: dict | list, status: int = HTTPStatus.OK) -> None:
            body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
            self.send_response(status)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Access-Control-Allow-Origin", "*")
            self.send_header("Access-Control-Allow-Methods", "GET, POST, DELETE, OPTIONS")
            self.send_header("Access-Control-Allow-Headers", "Content-Type")
            self.end_headers()
            self.wfile.write(body)

        def do_OPTIONS(self) -> None:
            self.send_response(HTTPStatus.NO_CONTENT)
            self.send_header("Access-Control-Allow-Origin", "*")
            self.send_header("Access-Control-Allow-Methods", "GET, POST, DELETE, OPTIONS")
            self.send_header("Access-Control-Allow-Headers", "Content-Type")
            self.end_headers()

        def do_GET(self) -> None:
            parsed = urlparse(self.path)
            qs = parse_qs(parsed.query)
            try:
                if parsed.path == "/api/stats":
                    self._send_json(engine.stats())
                elif parsed.path == "/api/search":
                    q = qs.get("q", [""])[0]
                    mode = qs.get("mode", ["hybrid"])[0]
                    limit = min(100, max(1, int(qs.get("limit", ["60"])[0])))
                    self._send_json(engine.search(q, mode=mode, limit=limit))
                elif parsed.path == "/api/sections":
                    q = qs.get("q", [""])[0]
                    limit = min(600, max(1, int(qs.get("limit", ["600"])[0])))
                    self._send_json({"sections": engine.list_sections(q, limit=limit)})
                elif parsed.path == "/api/topics":
                    self._send_json(engine.get_topics())
                elif parsed.path == "/api/prefs":
                    self._send_json({"prefs": engine.user_store.get_prefs()})
                elif parsed.path == "/api/bookmarks":
                    self._send_json({"bookmarks": engine.user_store.list_bookmarks()})
                elif parsed.path == "/api/annotated":
                    self._send_json({"pages": engine.enrich_annotated_pages()})
                elif parsed.path == "/api/page_info":
                    fname = qs.get("file", [""])[0]
                    fpage = int(qs.get("page", ["1"])[0])
                    info = engine.page_info(fname, fpage)
                    if not info:
                        self._send_json({"error": "Page not found"}, status=HTTPStatus.NOT_FOUND)
                    else:
                        self._send_json(info)
                elif parsed.path == "/api/page":
                    fname = qs.get("file", [""])[0]
                    fpage = int(qs.get("page", ["1"])[0])
                    width = int(qs.get("width", ["1800"])[0])
                    png = engine.render_page_png(fname, fpage, width=width)
                    self.send_response(HTTPStatus.OK)
                    self.send_header("Content-Type", "image/png")
                    self.send_header("Content-Length", str(len(png)))
                    self.send_header("Cache-Control", "public, max-age=3600")
                    self.send_header("Access-Control-Allow-Origin", "*")
                    self.end_headers()
                    self.wfile.write(png)
                else:
                    self._send_json({"error": "Not found"}, status=HTTPStatus.NOT_FOUND)
            except Exception as exc:
                self._send_json({"error": str(exc)}, status=HTTPStatus.INTERNAL_SERVER_ERROR)

        def do_POST(self) -> None:
            parsed = urlparse(self.path)
            try:
                body = self._read_json_body()
                if parsed.path == "/api/annotations":
                    created = engine.user_store.add_annotation(body)
                    self._send_json(created, status=HTTPStatus.CREATED)
                elif parsed.path == "/api/annotations/delete":
                    engine.user_store.delete_annotation(int(body["id"]))
                    self._send_json({"ok": True})
                elif parsed.path == "/api/annotations/clear":
                    engine.user_store.clear_page_annotations(body["file_name"], int(body["file_page"]))
                    self._send_json({"ok": True})
                elif parsed.path == "/api/bookmark":
                    bookmarked = engine.user_store.toggle_bookmark(
                        body["file_name"],
                        int(body["file_page"]),
                        int(body.get("book_page", 0)),
                        body.get("section_title", ""),
                        body.get("tag", "重点"),
                    )
                    self._send_json({"bookmarked": bookmarked})
                elif parsed.path == "/api/note":
                    engine.user_store.save_note(
                        body["file_name"],
                        int(body["file_page"]),
                        int(body.get("book_page", 0)),
                        body.get("section_title", ""),
                        body.get("content", ""),
                    )
                    self._send_json({"ok": True})
                elif parsed.path == "/api/prefs":
                    prefs = engine.user_store.set_pref(str(body["key"]), str(body["value"]))
                    self._send_json({"prefs": prefs})
                elif parsed.path == "/api/shutdown":
                    self._send_json({"ok": True})
                    threading.Thread(target=self.server.shutdown, daemon=True).start()
                else:
                    self._send_json({"error": "Not found"}, status=HTTPStatus.NOT_FOUND)
            except Exception as exc:
                self._send_json({"error": str(exc)}, status=HTTPStatus.INTERNAL_SERVER_ERROR)

    return Handler


def _start_parent_watchdog(parent_pid: int, server: ThreadingHTTPServer, on_exit=None) -> None:
    """Exit server automatically when the parent GUI process quits (Cmd+Q or crash)."""
    if parent_pid <= 1:
        return

    def _watch() -> None:
        try:
            if hasattr(select, "kqueue") and hasattr(select, "KQ_FILTER_PROC"):
                kq = select.kqueue()
                ev = select.kevent(
                    parent_pid,
                    filter=select.KQ_FILTER_PROC,
                    flags=select.KQ_EV_ADD | select.KQ_EV_ONESHOT,
                    fflags=select.KQ_NOTE_EXIT,
                )
                kq.control([ev], 1)
            else:
                while True:
                    os.kill(parent_pid, 0)
                    time.sleep(0.5)
        except (OSError, ProcessLookupError):
            pass
        finally:
            if on_exit is not None:
                try:
                    on_exit()
                except Exception:
                    pass
            try:
                server.shutdown()
            except Exception:
                pass
            os._exit(0)

    threading.Thread(target=_watch, daemon=True).start()


def main() -> None:
    parser = argparse.ArgumentParser(description="BPA Chart Encyclopedia local search & annotation server")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=8765)
    parser.add_argument("--parent-pid", type=int, default=0, help="Exit automatically when this PID exits")
    args = parser.parse_args()

    engine = SearchEngine(DB_PATH)
    server = ThreadingHTTPServer((args.host, args.port), make_handler(engine))
    signal.signal(signal.SIGTERM, lambda *_: threading.Thread(target=server.shutdown, daemon=True).start())
    if args.parent_pid > 1:
        _start_parent_watchdog(args.parent_pid, server, on_exit=engine.vector_engine.shutdown)
    print(f"BPA Server listening on http://{args.host}:{args.port} (MuPDF: {MUTOOL_BIN})", flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        engine.vector_engine.shutdown()
        server.server_close()


if __name__ == "__main__":
    main()
