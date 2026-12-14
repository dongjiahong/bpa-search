#!/usr/bin/env python3
"""
Extract the author's 3-column symmetric topic catalog from PDF pages 3–12
(01_p0001-0195_如何入场、设置止损与出场.pdf) and bind every entry to its exact
section (file_name, file_page, book_page) in data/bpa.db -> data/topics.json.
"""

from __future__ import annotations

import json
import re
import sqlite3
import subprocess
import xml.etree.ElementTree as ET
from difflib import SequenceMatcher
from pathlib import Path

ROOT_DIR = Path(__file__).resolve().parent.parent
DATA_DIR = ROOT_DIR / "data"
DB_PATH = DATA_DIR / "bpa.db"
OUT_PATH = DATA_DIR / "topics.json"
MUTOOL_BIN = "/opt/homebrew/bin/mutool" if Path("/opt/homebrew/bin/mutool").exists() else "mutool"

# Category display cleanups (fix minor source typos while keeping author intent)
CATEGORY_DISPLAY_MAP = {
    "无间反转": "午间反转",
    "楔形底": "楔形底/顶",
}

# Verified explicit overrides where the summary table abbreviates or paraphrases
# the full section title in data/bpa.db.
EXPLICIT_ALIASES: dict[str, str] = {
    "STC行情概况": "STC行情",
    "STC行情→空头失望→空头趋势恢复": "STC行情→失望K线→空头趋势恢复",
    "STC行情→深度回调": "带深度回调的STC行情",
    "STC行情失败→变成了衰竭缺口": "STC行情→失败，变成了衰竭缺口",
    "区间里的STC行情": "区间里的STC行情最好是逆向操作",
    "尾盘的BTC行情": "当日结束时的BTC行情",
    "尾盘BTC行情，但启动太早": "当日结束时的BTC行情过早启动",
    "多头突破": "突破：多头突破",
    "多头突破失败": "突破：多头突破失败",
    "空头突破": "突破：空头突破",
    "空头突破失败": "突破：空头突破失败",
    "空头突破→2腿下跌": "突破：空头突破随后2腿下跌",
    "卖出高潮→深度反弹": "卖出高潮之后深度反弹",
    "卖出高潮→反转失败": "卖出高潮，但反转失败",
    "卖出高潮与向下MM": "导致向下MM的卖出高潮",
    "多头宽通道": "宽幅多头通道",
    "楔形顶：形态不佳": "形态不佳的楔形顶",
    "嵌套楔形顶": "嵌套在更大楔形顶中的楔形顶",
    "截短楔形底失败": "楔形底属于截短型，但失败了",
    "截短楔形顶": "楔形顶，但属于截短型",
    "截短楔形顶失败": "楔形顶属于截短型，但失败了",
    "回调到空头突破位置上方": "回调到空头突破位置上方，可能形成MM",
    "多头旗形": "旗形：多头",
    "空头旗形": "旗形：空头",
    "回调说明": "回调",
    "开盘跳空低开：双顶": "开盘跳空低开：上涨形成双顶熊旗",
    "开盘跳空低开：双顶失败": "开盘跳空低开：形成双顶熊旗但失败并向上反转",
    "开盘跳空低开：楔形顶→多头突破→多头趋势恢复": "开盘跳空低开：上涨到楔形顶→多头突破→多头趋势恢复",
}


def norm(s: str) -> str:
    s = s.lower().strip()
    s = s.replace("，", ",").replace("：", ":").replace("（", "(").replace("）", ")")
    s = s.replace("型", "形")
    s = re.sub(r"[\s,.:：，、()（）\[\]→\-+]+", "", s)
    return s


def load_sections(db_path: Path):
    conn = sqlite3.connect(str(db_path))
    pdf_dir_row = conn.execute("SELECT value FROM meta WHERE key = 'pdf_dir'").fetchone()
    rows = conn.execute(
        "SELECT id, section_title, file_name, file_page, book_page FROM sections ORDER BY book_page ASC"
    ).fetchall()
    conn.close()
    pdf_dir = Path(pdf_dir_row[0]) if pdf_dir_row and Path(pdf_dir_row[0]).exists() else ROOT_DIR.parent
    return pdf_dir, rows


def build_matcher(sec_rows):
    exact_map = {r[1]: r for r in sec_rows}
    norm_map = {}
    for r in sec_rows:
        n = norm(r[1])
        norm_map.setdefault(n, r)
        if "：" in r[1]:
            after = r[1].split("：", 1)[1]
            norm_map.setdefault(norm(after), r)

    def match(label: str, cat_name: str):
        if not label:
            return None, "empty", 0.0
        target = EXPLICIT_ALIASES.get(label, label)
        if target in exact_map:
            return exact_map[target], "exact" if target == label else "alias", 1.0
        nt = norm(target)
        if nt in norm_map:
            return norm_map[nt], "norm", 1.0
        with_cat = norm(cat_name + target)
        if with_cat in norm_map:
            return norm_map[with_cat], "cat_prefix", 1.0

        best = None
        best_score = 0.0
        for r in sec_rows:
            t = r[1]
            sc = SequenceMatcher(None, nt, norm(t)).ratio()
            if "：" in t:
                sc2 = SequenceMatcher(None, nt, norm(t.split("：", 1)[1])).ratio()
                sc = max(sc, sc2)
            if sc > best_score:
                best_score = sc
                best = r
        if best_score >= 0.72:
            return best, "fuzzy", best_score
        return None, "unmatched", best_score

    return match


def extract_topics():
    pdf_dir, sec_rows = load_sections(DB_PATH)
    first_pdf = next(pdf_dir.glob("01_*.pdf"))
    stext_xml = subprocess.check_output(
        [MUTOOL_BIN, "draw", "-F", "stext", "-o", "-", str(first_pdf), "3-12"],
        stderr=subprocess.DEVNULL,
    )
    trace_xml = subprocess.check_output(
        [MUTOOL_BIN, "draw", "-F", "trace", "-o", "-", str(first_pdf), "3-12"],
        stderr=subprocess.DEVNULL,
    )

    stext_pages = ET.fromstring(stext_xml).findall("page")
    trace_pages = ET.fromstring(trace_xml).findall("page")

    raw_categories = []
    for idx, (sp, tp) in enumerate(zip(stext_pages, trace_pages), start=3):
        cat_rects = []
        for el in tp.iter():
            if el.tag == "fill_path":
                tr = [float(v) for v in el.attrib.get("transform", "1 0 0 1 0 0").split()]
                a, b, c, d, e, f = tr
                pts = []
                for ch in el:
                    if ch.tag in ("moveto", "lineto"):
                        px, py = float(ch.attrib["x"]), float(ch.attrib["y"])
                        pts.append((a * px + c * py + e, b * px + d * py + f))
                if pts:
                    xs = [p[0] for p in pts]
                    ys = [p[1] for p in pts]
                    x0, x1, y0, y1 = min(xs), max(xs), min(ys), max(ys)
                    if 80 <= x0 <= 95 and 260 <= x1 <= 280 and y1 - y0 >= 20 and y0 >= 165:
                        cat_rects.append((y0, y1))
        cat_rects.sort()

        cat_labels, left_cells, right_cells = [], [], []
        for block in sp.findall("block"):
            for line in block.findall("line"):
                x0, y0, x1, y1 = [float(v) for v in line.attrib["bbox"].split()]
                yc = (y0 + y1) / 2.0
                if yc < 165 or yc > 1020:
                    continue
                text = "".join(
                    ch.attrib.get("c", "") for font in line.findall("font") for ch in font.findall("char")
                ).strip()
                if not text:
                    continue
                if x0 < 275:
                    cat_labels.append((yc, text))
                elif x0 < 950:
                    left_cells.append((yc, text))
                else:
                    right_cells.append((yc, text))

        rows = []
        used_r = set()
        for ly, lt in sorted(left_cells):
            best_r = None
            best_d = 14.0
            for ri, (ry, rt) in enumerate(right_cells):
                if ri in used_r:
                    continue
                d = abs(ly - ry)
                if d < best_d:
                    best_d = d
                    best_r = ri
            if best_r is not None:
                used_r.add(best_r)
                rows.append((ly, lt, right_cells[best_r][1]))
            else:
                rows.append((ly, lt, ""))
        for ri, (ry, rt) in enumerate(right_cells):
            if ri not in used_r:
                rows.append((ry, "", rt))
        rows.sort(key=lambda r: r[0])

        for y_top, y_bot in cat_rects:
            seg_cats = [t for yc, t in cat_labels if y_top - 3 <= yc <= y_bot + 3]
            seg_rows = [(lt, rt) for yc, lt, rt in rows if y_top - 3 <= yc <= y_bot + 3]
            if not seg_rows:
                continue
            cat_name = "".join(seg_cats).strip()
            cat_name = CATEGORY_DISPLAY_MAP.get(cat_name, cat_name)
            if raw_categories and raw_categories[-1]["name"] == cat_name:
                raw_categories[-1]["pairs"].extend(seg_rows)
                if idx not in raw_categories[-1]["source_pages"]:
                    raw_categories[-1]["source_pages"].append(idx)
            else:
                raw_categories.append(
                    {"name": cat_name, "source_pages": [idx], "pairs": seg_rows}
                )

    match = build_matcher(sec_rows)
    topics_out = []
    fuzzy_log = []
    unmatched_log = []
    total_items = 0
    matched_items = 0

    def to_item(label: str, cat_name: str):
        nonlocal total_items, matched_items
        if not label:
            return None
        total_items += 1
        sec, kind, sc = match(label, cat_name)
        if sec is None:
            unmatched_log.append((cat_name, label, sc))
            return {
                "label": label,
                "file_name": None,
                "file_page": None,
                "book_page": None,
                "section_title": None,
            }
        matched_items += 1
        if kind == "fuzzy":
            fuzzy_log.append((cat_name, label, sec[1], sec[4], sc))
        return {
            "label": label,
            "file_name": sec[2],
            "file_page": int(sec[3]),
            "book_page": int(sec[4]),
            "section_title": sec[1],
        }

    for cid, cat in enumerate(raw_categories, start=1):
        pairs = []
        for lt, rt in cat["pairs"]:
            pairs.append(
                {
                    "left": to_item(lt, cat["name"]),
                    "right": to_item(rt, cat["name"]),
                }
            )
        topics_out.append(
            {
                "id": f"topic-{cid:02d}",
                "name": cat["name"],
                "source_pages": cat["source_pages"],
                "pair_count": len(pairs),
                "pairs": pairs,
            }
        )

    payload = {
        "source": "PDF 第 3–12 页作者分类目录",
        "total_categories": len(topics_out),
        "total_pairs": sum(t["pair_count"] for t in topics_out),
        "total_items": total_items,
        "matched_items": matched_items,
        "categories": topics_out,
    }
    OUT_PATH.write_text(json.dumps(payload, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(f"Wrote {OUT_PATH}: {len(topics_out)} categories, {payload['total_pairs']} pairs, {matched_items}/{total_items} matched")
    if fuzzy_log:
        print(f"Fuzzy matches ({len(fuzzy_log)}):")
        for m in fuzzy_log:
            print(f"  [{m[0]}] {m[1]} -> {m[2]} (P.{m[3]}, {m[4]:.2f})")
    if unmatched_log:
        print(f"Unmatched ({len(unmatched_log)}):")
        for m in unmatched_log:
            print(f"  [{m[0]}] {m[1]} (best={m[2]:.2f})")


if __name__ == "__main__":
    extract_topics()
