#!/usr/bin/env python3
"""
Build the offline SQLite FTS5 database (data/bpa.db) from all 44 BPA PDFs
and 全书小节索引.csv.
"""

from __future__ import annotations

import csv
import json
import os
import sqlite3
import subprocess
import sys
import time
from collections import defaultdict
from pathlib import Path

ROOT_DIR = Path(__file__).resolve().parent.parent
PDF_DIR = ROOT_DIR.parent
DATA_DIR = ROOT_DIR / "data"
SWIFT_SCRIPT = ROOT_DIR / "ingest" / "extract_pdf.swift"
JSONL_PATH = DATA_DIR / "pages_raw.jsonl"
DB_PATH = DATA_DIR / "bpa.db"
SECTIONS_CSV = PDF_DIR / "全书小节索引.csv"


def load_sections(csv_path: Path) -> tuple[list[dict], dict[str, list[dict]]]:
    sections: list[dict] = []
    by_file: dict[str, list[dict]] = defaultdict(list)
    with csv_path.open("r", encoding="utf-8-sig", newline="") as f:
        reader = csv.DictReader(f)
        for row in reader:
            title = (row.get("小节标题") or "").strip()
            file_name = (row.get("所在文件") or "").strip()
            file_page = int((row.get("文件内页码") or "1").strip())
            book_page = int((row.get("原书页码") or "1").strip())
            item = {
                "section_title": title,
                "file_name": file_name,
                "file_page": file_page,
                "book_page": book_page,
            }
            sections.append(item)
            by_file[file_name].append(item)
    for fname in by_file:
        by_file[fname].sort(key=lambda x: x["file_page"])
    return sections, by_file


def extract_pdfs_with_swift() -> None:
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    t0 = time.time()
    print(f"[1/2] Extracting text layer from PDFs in {PDF_DIR} ...")
    subprocess.run(
        ["swift", str(SWIFT_SCRIPT), str(PDF_DIR), str(JSONL_PATH)],
        check=True,
    )
    print(f"[1/2] Extraction finished in {time.time() - t0:.1f}s")


def resolve_section_and_book_page(
    file_name: str,
    file_page: int,
    file_sections: list[dict],
    file_start_book_page: int,
) -> tuple[str, int]:
    section_title = "目录与前言"
    for sec in file_sections:
        if sec["file_page"] <= file_page:
            section_title = sec["section_title"]
        else:
            break
    book_page = file_start_book_page + file_page - 1
    return section_title, book_page


def parse_start_book_page(file_name: str) -> int:
    # e.g. 02_p0196-0394_xxx.pdf -> 196
    import re
    m = re.search(r"_p(\d+)-(\d+)_", file_name)
    return int(m.group(1)) if m else 1


def build_sqlite(sections: list[dict], by_file: dict[str, list[dict]]) -> None:
    t0 = time.time()
    print(f"[2/2] Building SQLite FTS5 database at {DB_PATH} ...")
    if DB_PATH.exists():
        DB_PATH.unlink()

    conn = sqlite3.connect(str(DB_PATH))
    cur = conn.cursor()
    cur.executescript(
        """
        PRAGMA journal_mode = WAL;
        PRAGMA synchronous = NORMAL;

        CREATE TABLE meta (
            key TEXT PRIMARY KEY,
            value TEXT NOT NULL
        );

        CREATE TABLE sections (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            section_title TEXT NOT NULL,
            file_name TEXT NOT NULL,
            file_page INTEGER NOT NULL,
            book_page INTEGER NOT NULL
        );

        CREATE TABLE pages (
            id INTEGER PRIMARY KEY,
            file_name TEXT NOT NULL,
            file_page INTEGER NOT NULL,
            book_page INTEGER NOT NULL,
            section_title TEXT NOT NULL,
            raw_text TEXT NOT NULL,
            char_count INTEGER NOT NULL
        );

        CREATE INDEX idx_pages_file_page ON pages(file_name, file_page);
        CREATE INDEX idx_pages_book_page ON pages(book_page);
        CREATE INDEX idx_pages_section ON pages(section_title);

        CREATE VIRTUAL TABLE pages_fts USING fts5(
            section_title,
            raw_text,
            content='pages',
            content_rowid='id',
            tokenize='trigram'
        );
        """
    )

    cur.executemany(
        "INSERT INTO sections (section_title, file_name, file_page, book_page) VALUES (?, ?, ?, ?)",
        [
            (s["section_title"], s["file_name"], s["file_page"], s["book_page"])
            for s in sections
        ],
    )

    page_rows = []
    non_empty = 0
    total_chars = 0
    with JSONL_PATH.open("r", encoding="utf-8") as f:
        for idx, line in enumerate(f):
            rec = json.loads(line)
            fname = rec["file_name"]
            fpage = int(rec["file_page"])
            text = rec["text"]
            start_bp = parse_start_book_page(fname)
            sec_title, book_page = resolve_section_and_book_page(
                fname, fpage, by_file.get(fname, []), start_bp
            )
            clen = len(text)
            if clen > 0:
                non_empty += 1
                total_chars += clen
            page_rows.append((idx, fname, fpage, book_page, sec_title, text, clen))

    cur.executemany(
        """
        INSERT INTO pages (id, file_name, file_page, book_page, section_title, raw_text, char_count)
        VALUES (?, ?, ?, ?, ?, ?, ?)
        """,
        page_rows,
    )

    # Populate FTS5 index from external content table
    cur.execute("INSERT INTO pages_fts(pages_fts) VALUES('rebuild')")
    cur.execute("INSERT INTO pages_fts(pages_fts) VALUES('optimize')")

    meta_items = [
        ("pdf_dir", str(PDF_DIR)),
        ("total_pages", str(len(page_rows))),
        ("non_empty_pages", str(non_empty)),
        ("total_chars", str(total_chars)),
        ("total_sections", str(len(sections))),
        ("built_at", time.strftime("%Y-%m-%d %H:%M:%S")),
    ]
    cur.executemany("INSERT INTO meta (key, value) VALUES (?, ?)", meta_items)
    conn.commit()
    conn.execute("VACUUM")
    conn.close()

    # Remove intermediate raw JSONL to save space
    if JSONL_PATH.exists():
        JSONL_PATH.unlink()

    size_mb = DB_PATH.stat().st_size / (1024 * 1024)
    print(
        f"[2/2] Done in {time.time() - t0:.1f}s | pages={len(page_rows)} "
        f"(non_empty={non_empty}) | chars={total_chars:,} | sections={len(sections)} | "
        f"db_size={size_mb:.2f} MB"
    )


def main() -> None:
    if not SECTIONS_CSV.exists():
        sys.exit(f"Missing sections CSV: {SECTIONS_CSV}")
    sections, by_file = load_sections(SECTIONS_CSV)
    extract_pdfs_with_swift()
    build_sqlite(sections, by_file)


if __name__ == "__main__":
    main()
