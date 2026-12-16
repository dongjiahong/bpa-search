import {
  Canvas,
  Clipboard,
  colorScheme,
  effect,
  Image,
  keymap,
  List,
  mount,
  Overlay,
  Path2D,
  Scroll,
  setColorScheme,
  signal,
  Text,
  View,
  windowSize,
} from "nsh";
import type { CanvasRenderingContext2D, InputRef, ScrollRef } from "nsh";
import { Input } from "nsh/base";
import { Menu, titleBar, Window } from "nsh/desktop";

const API_BASE = "http://localhost:8765";

type ToolKind = "view" | "pen" | "highlighter" | "rect" | "arrow" | "line" | "text";
type LeftTab = "search" | "sections" | "bookmarks" | "annotated";
type InspectorTab = "note" | "annotations" | "text";
type ThemePref = "light" | "dark" | "system";

interface SearchResult {
  id: number;
  file_name: string;
  file_page: number;
  book_page: number;
  section_title: string;
  page_title?: string;
  is_cover?: boolean;
  snippet: string;
  score: number;
  match_type?: "both" | "semantic" | "fts";
  semantic_score?: number | null;
}

interface SectionItem {
  id: number;
  section_title: string;
  file_name: string;
  file_page: number;
  book_page: number;
}

interface BookmarkItem {
  file_name: string;
  file_page: number;
  book_page: number;
  section_title: string;
  tag: string;
  created_at: string;
}

interface AnnotatedPageItem {
  file_name: string;
  file_page: number;
  book_page: number;
  section_title: string;
  ann_count: number;
  note_preview: string;
  updated_at: string;
}

interface AnnotationPayload {
  points?: [number, number][];
  x1?: number;
  y1?: number;
  x2?: number;
  y2?: number;
  x?: number;
  y?: number;
  text?: string;
  font_size?: number;
}

interface AnnotationItem {
  id: number;
  file_name: string;
  file_page: number;
  book_page: number;
  tool: ToolKind;
  color: string;
  stroke_width: number;
  payload: AnnotationPayload;
  created_at: string;
}

interface PageInfo {
  id: number;
  file_name: string;
  file_page: number;
  book_page: number;
  section_title: string;
  raw_text: string;
  prev: { file_name: string; file_page: number; book_page: number } | null;
  next: { file_name: string; file_page: number; book_page: number } | null;
  annotations: AnnotationItem[];
  bookmarked: boolean;
  bookmark_tag: string | null;
  note: string;
}

interface StatsInfo {
  total_pages: number;
  total_sections: number;
  semantic_ready: boolean;
}

interface TopicEntry {
  label: string;
  file_name: string | null;
  file_page: number | null;
  book_page: number | null;
  section_title: string | null;
  bookmarked?: boolean;
  annotated?: boolean;
}

interface TopicPair {
  left: TopicEntry | null;
  right: TopicEntry | null;
}

interface TopicCategory {
  id: string;
  name: string;
  source_pages: number[];
  pair_count: number;
  bookmarked_count: number;
  annotated_count: number;
  pairs: TopicPair[];
}

interface TopicsPayload {
  source: string;
  total_categories: number;
  total_pairs: number;
  total_items: number;
  matched_items: number;
  bookmarked_items: number;
  annotated_items: number;
  categories: TopicCategory[];
}

// ============================================================================
// Crisp Monochrome Vector Icon System (Lucide 24x24 paths via native Path2D)
// ============================================================================

type IconName =
  | "sidebar"
  | "inspector"
  | "search"
  | "bookmark"
  | "bookOpen"
  | "sun"
  | "moon"
  | "monitor"
  | "cursor"
  | "pen"
  | "highlighter"
  | "rect"
  | "arrow"
  | "line"
  | "type"
  | "minus"
  | "plus"
  | "undo"
  | "chevronLeft"
  | "chevronRight"
  | "copy"
  | "check"
  | "trash"
  | "x";

const ICON_PATHS: Record<IconName, string[]> = {
  sidebar: [
    "M5 3h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2z",
    "M9 3v18",
  ],
  inspector: [
    "M5 3h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2z",
    "M15 3v18",
  ],
  search: [
    "M11 19a8 8 0 1 0 0-16 8 8 0 0 0 0 16z",
    "M21 21l-4.35-4.35",
  ],
  bookmark: [
    "M19 21l-7-5-7 5V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z",
  ],
  bookOpen: [
    "M2 3h6a4 4 0 0 1 4 4v14a3 3 0 0 0-3-3H2z",
    "M22 3h-6a4 4 0 0 0-4 4v14a3 3 0 0 1 3-3h7z",
  ],
  sun: [
    "M12 16a4 4 0 1 0 0-8 4 4 0 0 0 0 8z",
    "M12 2v2",
    "M12 20v2",
    "M4.93 4.93l1.41 1.41",
    "M17.66 17.66l1.41 1.41",
    "M2 12h2",
    "M20 12h2",
    "M6.34 17.66l-1.41 1.41",
    "M19.07 4.93l-1.41 1.41",
  ],
  moon: [
    "M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z",
  ],
  monitor: [
    "M4 3h16a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2z",
    "M8 21h8",
    "M12 17v4",
  ],
  cursor: [
    "M4 4l7.07 17 2.51-7.39L21 11.07z",
  ],
  pen: [
    "M17 3a2.85 2.85 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z",
  ],
  highlighter: [
    "M9 11l-6 6v3h9l3-3",
    "M22 12l-4.6 4.6a2 2 0 0 1-2.8 0l-5.2-5.2a2 2 0 0 1 0-2.8L14 4",
  ],
  rect: [
    "M4 5h16a1 1 0 0 1 1 1v12a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1z",
  ],
  arrow: [
    "M5 19L19 5",
    "M10 5h9v9",
  ],
  line: [
    "M4 19L20 5",
    "M4 19a1.5 1.5 0 1 0 0.01 0",
    "M20 5a1.5 1.5 0 1 0 0.01 0",
  ],
  type: [
    "M4 7V4h16v3",
    "M9 20h6",
    "M12 4v16",
  ],
  minus: [
    "M5 12h14",
  ],
  plus: [
    "M12 5v14",
    "M5 12h14",
  ],
  undo: [
    "M3 7v6h6",
    "M21 17a9 9 0 0 0-9-9 9 9 0 0 0-6 2.3L3 13",
  ],
  chevronLeft: [
    "M15 18l-6-6 6-6",
  ],
  chevronRight: [
    "M9 18l6-6-6-6",
  ],
  copy: [
    "M9 9h10a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H9a2 2 0 0 1-2-2v-8a2 2 0 0 1 2-2z",
    "M5 15H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2v1",
  ],
  check: [
    "M20 6L9 17l-5-5",
  ],
  trash: [
    "M3 6h18",
    "M8 6V4a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1v2",
    "M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6",
  ],
  x: [
    "M18 6L6 18",
    "M6 6l12 12",
  ],
};

function VectorIcon(props: {
  name: IconName;
  size?: number;
  color?: string;
  filled?: boolean;
  strokeWidth?: number;
}) {
  const sz = props.size ?? 15;
  return (
    <Canvas
      style={{ width: sz, height: sz }}
      draw={(cx, s) => {
        const isDark = colorScheme() === "dark";
        const stroke = props.color ?? (isDark ? "#E4E4E7" : "#3F3F46");
        const scale = Math.min(s.width, s.height) / 24;
        cx.save();
        cx.scale(scale, scale);
        cx.strokeStyle = stroke;
        cx.fillStyle = stroke;
        cx.lineWidth = (props.strokeWidth ?? 1.75) / scale * (sz / 24);
        cx.lineWidth = props.strokeWidth ?? 1.8;
        cx.lineCap = "round";
        cx.lineJoin = "round";
        const paths = ICON_PATHS[props.name];
        for (let i = 0; i < paths.length; i++) {
          const p = new Path2D(paths[i]);
          if (props.filled) {
            cx.fill(p);
          }
          cx.stroke(p);
        }
        cx.restore();
      }}
    />
  );
}

function MatchBadge(props: {
  matchType?: "both" | "semantic" | "fts";
  semanticScore?: number | null;
}) {
  const t = props.matchType;
  if (!t) return null;
  if (t === "both") {
    return (
      <View class="px-1.5 py-[1px] rounded bg-[#2563EB]/[0.10] dark:bg-[#2563EB]/[0.22]">
        <Text class="text-[10px] font-medium text-[#2563EB] dark:text-[#93C5FD]">
          双命中
        </Text>
      </View>
    );
  }
  if (t === "semantic") {
    const pct =
      props.semanticScore != null ? Math.round(props.semanticScore * 100) : null;
    return (
      <View class="px-1.5 py-[1px] rounded bg-[#2563EB]/[0.08] dark:bg-[#2563EB]/[0.18]">
        <Text
          class="text-[10px] font-medium text-[#2563EB] dark:text-[#93C5FD]"
          style={{ fontVariant: ["tabular-nums"] }}
        >
          {pct !== null ? `语义 ${pct}%` : "语义"}
        </Text>
      </View>
    );
  }
  return (
    <View class="px-1.5 py-[1px] rounded bg-black/[0.05] dark:bg-white/[0.08]">
      <Text class="text-[10px] text-[#71717A] dark:text-[#A1A1AA]">字面</Text>
    </View>
  );
}

const TOOLS: { id: ToolKind; label: string; icon: IconName; keyHint: string }[] = [
  { id: "view", label: "浏览", icon: "cursor", keyHint: "1" },
  { id: "pen", label: "画笔", icon: "pen", keyHint: "2" },
  { id: "highlighter", label: "高亮", icon: "highlighter", keyHint: "3" },
  { id: "rect", label: "框选", icon: "rect", keyHint: "4" },
  { id: "arrow", label: "箭头", icon: "arrow", keyHint: "5" },
  { id: "line", label: "趋势线", icon: "line", keyHint: "6" },
  { id: "text", label: "文字", icon: "type", keyHint: "7" },
];

const ZOOM_STEPS = [1, 1.25, 1.5, 2, 2.5, 3, 4];

const INK_COLORS = [
  { hex: "#DC2626", name: "朱红" },
  { hex: "#2563EB", name: "钴蓝" },
  { hex: "#16A34A", name: "翠绿" },
  { hex: "#D97706", name: "琥珀" },
];

const TOOL_LABELS: Record<ToolKind, string> = {
  view: "浏览",
  pen: "画笔",
  highlighter: "高亮",
  rect: "矩形框",
  arrow: "箭头",
  line: "趋势线",
  text: "文字",
};

const QUICK_TERMS = ["楔形底", "扩张三角形", "MTR", "H2 牛旗", "双底牛旗", "衰竭缺口"];

function buildPageUrl(fileName: string, filePage: number, width = 1800): string {
  return `${API_BASE}/api/page?file=${encodeURIComponent(fileName)}&page=${filePage}&width=${width}`;
}

function drawAnnotation(
  cx: CanvasRenderingContext2D,
  ann: { tool: ToolKind; color: string; stroke_width: number; payload: AnnotationPayload },
  w: number,
  h: number
) {
  cx.save();
  cx.strokeStyle = ann.color;
  cx.fillStyle = ann.color;
  cx.lineCap = "round";
  cx.lineJoin = "round";

  if (ann.tool === "highlighter") {
    cx.globalAlpha = 0.28;
    cx.lineWidth = Math.max(12, ann.stroke_width * 5);
  } else {
    cx.globalAlpha = 0.92;
    cx.lineWidth = ann.stroke_width;
  }

  const p = ann.payload;
  if ((ann.tool === "pen" || ann.tool === "highlighter") && p.points && p.points.length > 0) {
    cx.beginPath();
    cx.moveTo(p.points[0][0] * w, p.points[0][1] * h);
    for (let i = 1; i < p.points.length; i++) {
      cx.lineTo(p.points[i][0] * w, p.points[i][1] * h);
    }
    cx.stroke();
  } else if (
    ann.tool === "rect" &&
    p.x1 !== undefined &&
    p.y1 !== undefined &&
    p.x2 !== undefined &&
    p.y2 !== undefined
  ) {
    const rx = Math.min(p.x1, p.x2) * w;
    const ry = Math.min(p.y1, p.y2) * h;
    const rw = Math.abs(p.x2 - p.x1) * w;
    const rh = Math.abs(p.y2 - p.y1) * h;
    cx.globalAlpha = 0.08;
    cx.fillRect(rx, ry, rw, rh);
    cx.globalAlpha = 0.92;
    cx.strokeRect(rx, ry, rw, rh);
  } else if (
    ann.tool === "line" &&
    p.x1 !== undefined &&
    p.y1 !== undefined &&
    p.x2 !== undefined &&
    p.y2 !== undefined
  ) {
    cx.beginPath();
    cx.moveTo(p.x1 * w, p.y1 * h);
    cx.lineTo(p.x2 * w, p.y2 * h);
    cx.stroke();
  } else if (
    ann.tool === "arrow" &&
    p.x1 !== undefined &&
    p.y1 !== undefined &&
    p.x2 !== undefined &&
    p.y2 !== undefined
  ) {
    const x1 = p.x1 * w;
    const y1 = p.y1 * h;
    const x2 = p.x2 * w;
    const y2 = p.y2 * h;
    cx.beginPath();
    cx.moveTo(x1, y1);
    cx.lineTo(x2, y2);
    cx.stroke();

    const angle = Math.atan2(y2 - y1, x2 - x1);
    const headLen = 12;
    cx.beginPath();
    cx.moveTo(x2, y2);
    cx.lineTo(
      x2 - headLen * Math.cos(angle - Math.PI / 6),
      y2 - headLen * Math.sin(angle - Math.PI / 6)
    );
    cx.lineTo(
      x2 - headLen * Math.cos(angle + Math.PI / 6),
      y2 - headLen * Math.sin(angle + Math.PI / 6)
    );
    cx.closePath();
    cx.fill();
  } else if (
    ann.tool === "text" &&
    p.x !== undefined &&
    p.y !== undefined &&
    p.text
  ) {
    const baseSize = p.font_size || 14;
    const scaleFactor = Math.max(0.85, Math.min(1.35, w / 900));
    const fontSize = Math.max(12, Math.round(baseSize * scaleFactor));
    const lineHeight = Math.round(fontSize * 1.38);
    cx.font = `600 ${fontSize}px -apple-system, "PingFang SC", "Helvetica Neue", sans-serif`;
    cx.textAlign = "left";
    cx.textBaseline = "top";

    const lines = p.text.split("\n");
    let maxLineW = 0;
    for (let i = 0; i < lines.length; i++) {
      const mw = cx.measureText(lines[i]).width;
      if (mw > maxLineW) maxLineW = mw;
    }
    const padX = 8;
    const padY = 5;
    const boxW = maxLineW + padX * 2;
    const boxH = lines.length * lineHeight + padY * 2;
    const drawX = Math.max(6, Math.min(w - boxW - 6, p.x * w));
    const drawY = Math.max(6, Math.min(h - boxH - 6, p.y * h));
    const r = 6;

    cx.globalAlpha = 0.94;
    cx.fillStyle = "#FFFFFF";
    cx.beginPath();
    cx.moveTo(drawX + r, drawY);
    cx.lineTo(drawX + boxW - r, drawY);
    cx.quadraticCurveTo(drawX + boxW, drawY, drawX + boxW, drawY + r);
    cx.lineTo(drawX + boxW, drawY + boxH - r);
    cx.quadraticCurveTo(drawX + boxW, drawY + boxH, drawX + boxW - r, drawY + boxH);
    cx.lineTo(drawX + r, drawY + boxH);
    cx.quadraticCurveTo(drawX, drawY + boxH, drawX, drawY + boxH - r);
    cx.lineTo(drawX, drawY + r);
    cx.quadraticCurveTo(drawX, drawY, drawX + r, drawY);
    cx.closePath();
    cx.fill();
    cx.lineWidth = 1.25;
    cx.strokeStyle = ann.color;
    cx.stroke();

    cx.globalAlpha = 1;
    cx.fillStyle = ann.color;
    for (let i = 0; i < lines.length; i++) {
      cx.fillText(lines[i], drawX + padX, drawY + padY + i * lineHeight);
    }
  }
  cx.restore();
}

function MainWorkspace() {
  // Layout visibility
  const showSidebar = signal(true);
  const showInspector = signal(false);
  const leftTab = signal<LeftTab>("search");
  const inspectorTab = signal<InspectorTab>("note");

  // Command Search Palette (⌘K)
  const paletteOpen = signal(false);
  const paletteQuery = signal("");
  const paletteResults = signal<SearchResult[]>([]);
  const paletteLoading = signal(false);
  const paletteIndex = signal(0);
  const paletteSemanticUsed = signal(false);
  const paletteElapsedMs = signal(0);

  // Sidebar search & catalog state
  const query = signal("");
  const sectionFilter = signal("");
  const mode = signal<"fts" | "hybrid">("fts");
  const stats = signal<StatsInfo | null>(null);
  const results = signal<SearchResult[]>([]);
  const sections = signal<SectionItem[]>([]);
  const bookmarks = signal<BookmarkItem[]>([]);
  const annotatedPages = signal<AnnotatedPageItem[]>([]);
  const loading = signal(false);
  const elapsedMs = signal(0);
  const lastSemanticUsed = signal(false);
  const errorMsg = signal<string | null>(null);

  // Active page state
  const selectedFile = signal<string | null>(null);
  const selectedPage = signal<number>(1);
  const pageInfo = signal<PageInfo | null>(null);
  const annotations = signal<AnnotationItem[]>([]);
  const bookmarked = signal(false);
  const noteDraft = signal("");
  const noteDirty = signal(false);
  const noteSavedHint = signal<string | null>(null);
  const copiedHint = signal(false);

  // Annotation toolbar, zoom & inline text state
  const activeTool = signal<ToolKind>("view");
  const activeColor = signal<string>(INK_COLORS[0].hex);
  const zoomScale = signal<number>(1);
  const canvasSize = signal<{ width: number; height: number }>({ width: 1, height: 1 });
  const draftAnn = signal<{
    tool: ToolKind;
    color: string;
    stroke_width: number;
    payload: AnnotationPayload;
  } | null>(null);
  const pendingTextPos = signal<{ x: number; y: number } | null>(null);
  const pendingTextValue = signal("");

  // Theme preference & Wide-Screen Topic Guide (⌘G)
  const themePref = signal<ThemePref>("system");
  const topicsOpen = signal(false);
  const topicsData = signal<TopicsPayload | null>(null);
  const selectedTopicId = signal<string>("topic-01");
  const topicFilter = signal("");

  let paletteInputRef: InputRef | null = null;
  let topicInputRef: InputRef | null = null;
  let textInputRef: InputRef | null = null;
  let scrollRef: ScrollRef | null = null;
  let searchTimer: ReturnType<typeof setTimeout> | null = null;
  let paletteTimer: ReturnType<typeof setTimeout> | null = null;

  function applyTheme(next: ThemePref, persist = true) {
    themePref.set(next);
    setColorScheme(next);
    if (persist) {
      fetch(`${API_BASE}/api/prefs`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ key: "theme", value: next }),
      }).catch(() => {
        // ignore
      });
    }
  }

  function cycleTheme() {
    const cur = themePref();
    const next: ThemePref = cur === "system" ? "light" : cur === "light" ? "dark" : "system";
    applyTheme(next, true);
  }

  function themeIconName(): IconName {
    const t = themePref();
    if (t === "light") return "sun";
    if (t === "dark") return "moon";
    return "monitor";
  }

  function themeTooltipText(): string {
    const t = themePref();
    if (t === "light") return "外观：浅色模式（点击切换深色）";
    if (t === "dark") return "外观：深色模式（点击跟随系统）";
    return "外观：跟随系统（点击切换浅色）";
  }

  async function loadTopics() {
    try {
      const res = await fetch(`${API_BASE}/api/topics`);
      if (res.ok) {
        const data = (await res.json()) as TopicsPayload;
        topicsData.set(data);
        if (data.categories.length > 0) {
          const cur = selectedTopicId();
          if (!data.categories.some((c) => c.id === cur)) {
            selectedTopicId.set(data.categories[0].id);
          }
        }
      }
    } catch {
      // ignore
    }
  }

  function openTopics() {
    const opening = !topicsOpen();
    topicsOpen.set(opening);
    if (opening) {
      paletteOpen.set(false);
      loadTopics();
      setTimeout(() => {
        topicInputRef?.focus();
      }, 20);
    }
  }

  function selectTopicEntry(entry: TopicEntry) {
    if (!entry.file_name || !entry.file_page) return;
    topicsOpen.set(false);
    openPage(entry.file_name, entry.file_page);
  }

  async function refreshUserLists() {
    try {
      const [bRes, aRes] = await Promise.all([
        fetch(`${API_BASE}/api/bookmarks`),
        fetch(`${API_BASE}/api/annotated`),
      ]);
      if (bRes.ok) {
        const bData = (await bRes.json()) as { bookmarks: BookmarkItem[] };
        bookmarks.set(bData.bookmarks || []);
      }
      if (aRes.ok) {
        const aData = (await aRes.json()) as { pages: AnnotatedPageItem[] };
        annotatedPages.set(aData.pages || []);
      }
    } catch {
      // ignore
    }
  }

  async function loadInitial() {
    try {
      const [sRes, secRes, prefRes, topicRes] = await Promise.all([
        fetch(`${API_BASE}/api/stats`),
        fetch(`${API_BASE}/api/sections?limit=600`),
        fetch(`${API_BASE}/api/prefs`),
        fetch(`${API_BASE}/api/topics`),
      ]);
      if (prefRes.ok) {
        const pData = (await prefRes.json()) as { prefs?: Record<string, string> };
        const savedTheme = pData.prefs?.theme;
        if (savedTheme === "light" || savedTheme === "dark" || savedTheme === "system") {
          applyTheme(savedTheme, false);
        }
      }
      if (topicRes.ok) {
        const tData = (await topicRes.json()) as TopicsPayload;
        topicsData.set(tData);
        if (tData.categories.length > 0) {
          selectedTopicId.set(tData.categories[0].id);
        }
      }
      if (sRes.ok) {
        const sData = (await sRes.json()) as StatsInfo;
        stats.set(sData);
        if (sData.semantic_ready) {
          mode.set("hybrid");
        }
      }
      if (secRes.ok) {
        const secData = (await secRes.json()) as { sections: SectionItem[] };
        sections.set(secData.sections || []);
        if (secData.sections && secData.sections.length > 0 && !selectedFile()) {
          const first = secData.sections[0];
          openPage(first.file_name, first.file_page);
        }
      }
      await refreshUserLists();
      errorMsg.set(null);
    } catch {
      errorMsg.set("未连接到本地检索服务");
    }
  }

  async function runSearch(q: string, searchMode: "fts" | "hybrid", autoOpen = false) {
    const trimmed = q.trim();
    if (!trimmed) {
      results.set([]);
      elapsedMs.set(0);
      lastSemanticUsed.set(false);
      return;
    }
    loading.set(true);
    try {
      const res = await fetch(
        `${API_BASE}/api/search?q=${encodeURIComponent(trimmed)}&mode=${searchMode}&limit=60`
      );
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = (await res.json()) as {
        results: SearchResult[];
        elapsed_ms: number;
        semantic_used?: boolean;
      };
      results.set(data.results || []);
      elapsedMs.set(data.elapsed_ms || 0);
      lastSemanticUsed.set(Boolean(data.semantic_used));
      errorMsg.set(null);
      if (autoOpen && data.results && data.results.length > 0) {
        openPage(data.results[0].file_name, data.results[0].file_page);
      }
    } catch {
      errorMsg.set("检索请求失败");
    } finally {
      loading.set(false);
    }
  }

  async function runPaletteSearch(q: string, searchMode: "fts" | "hybrid") {
    const trimmed = q.trim();
    if (!trimmed) {
      paletteResults.set([]);
      paletteIndex.set(0);
      paletteSemanticUsed.set(false);
      paletteElapsedMs.set(0);
      return;
    }
    paletteLoading.set(true);
    try {
      const res = await fetch(
        `${API_BASE}/api/search?q=${encodeURIComponent(trimmed)}&mode=${searchMode}&limit=16`
      );
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = (await res.json()) as {
        results: SearchResult[];
        elapsed_ms?: number;
        semantic_used?: boolean;
      };
      paletteResults.set(data.results || []);
      paletteSemanticUsed.set(Boolean(data.semantic_used));
      paletteElapsedMs.set(data.elapsed_ms || 0);
      paletteIndex.set(0);
    } catch {
      paletteResults.set([]);
      paletteSemanticUsed.set(false);
    } finally {
      paletteLoading.set(false);
    }
  }

  function applyZoom(nextScale: number, animated = true) {
    const clamped = Math.max(1, Math.min(4, Math.round(nextScale * 100) / 100));
    zoomScale.set(clamped);
    scrollRef?.zoomTo({ scale: clamped, animated });
  }

  function zoomIn() {
    const cur = zoomScale();
    const next = ZOOM_STEPS.find((s) => s > cur + 0.01) ?? 4;
    applyZoom(next, true);
  }

  function zoomOut() {
    const cur = zoomScale();
    let prev = 1;
    for (let i = ZOOM_STEPS.length - 1; i >= 0; i--) {
      if (ZOOM_STEPS[i] < cur - 0.01) {
        prev = ZOOM_STEPS[i];
        break;
      }
    }
    applyZoom(prev, true);
  }

  function resetZoom() {
    applyZoom(1, true);
  }

  function cancelTextAnnotation() {
    pendingTextPos.set(null);
    pendingTextValue.set("");
  }

  function commitTextAnnotation() {
    const pos = pendingTextPos();
    const text = pendingTextValue().trim();
    pendingTextPos.set(null);
    pendingTextValue.set("");
    if (!pos || !text) return;
    saveDraftAnnotation({
      tool: "text",
      color: activeColor(),
      stroke_width: 14,
      payload: { x: pos.x, y: pos.y, text, font_size: 14 },
    });
  }

  async function openPage(fileName: string, filePage: number) {
    selectedFile.set(fileName);
    selectedPage.set(filePage);
    draftAnn.set(null);
    cancelTextAnnotation();
    if (zoomScale() !== 1) {
      applyZoom(1, false);
    }
    noteSavedHint.set(null);
    noteDirty.set(false);
    try {
      const res = await fetch(
        `${API_BASE}/api/page_info?file=${encodeURIComponent(fileName)}&page=${filePage}`
      );
      if (res.ok) {
        const info = (await res.json()) as PageInfo;
        pageInfo.set(info);
        annotations.set(info.annotations || []);
        bookmarked.set(Boolean(info.bookmarked));
        noteDraft.set(info.note || "");
      }
    } catch {
      // Keep chart image preview working
    }
  }

  function goPrevPage() {
    const prev = pageInfo()?.prev;
    if (prev) openPage(prev.file_name, prev.file_page);
  }

  function goNextPage() {
    const next = pageInfo()?.next;
    if (next) openPage(next.file_name, next.file_page);
  }

  function openPalette() {
    const opening = !paletteOpen();
    paletteOpen.set(opening);
    if (opening) {
      if (query().trim() && !paletteQuery().trim()) {
        paletteQuery.set(query());
        runPaletteSearch(query(), mode());
      }
      setTimeout(() => {
        paletteInputRef?.focus();
      }, 20);
    }
  }

  function selectPaletteResult(item: SearchResult) {
    paletteOpen.set(false);
    query.set(paletteQuery());
    results.set(paletteResults());
    lastSemanticUsed.set(paletteSemanticUsed());
    elapsedMs.set(paletteElapsedMs());
    openPage(item.file_name, item.file_page);
  }

  async function saveDraftAnnotation(draft: {
    tool: ToolKind;
    color: string;
    stroke_width: number;
    payload: AnnotationPayload;
  }) {
    const info = pageInfo();
    const f = selectedFile();
    if (!f) return;
    try {
      const res = await fetch(`${API_BASE}/api/annotations`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          file_name: f,
          file_page: selectedPage(),
          book_page: info?.book_page || 0,
          tool: draft.tool,
          color: draft.color,
          stroke_width: draft.stroke_width,
          payload: draft.payload,
        }),
      });
      if (res.ok) {
        const created = (await res.json()) as AnnotationItem;
        annotations.update((list) => [...list, created]);
        refreshUserLists();
      }
    } catch {
      // ignore
    }
  }

  async function deleteAnnotationById(id: number) {
    annotations.update((list) => list.filter((a) => a.id !== id));
    try {
      await fetch(`${API_BASE}/api/annotations/delete`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id }),
      });
      refreshUserLists();
    } catch {
      // ignore
    }
  }

  function undoLastAnnotation() {
    const list = annotations();
    if (list.length === 0) return;
    const last = list[list.length - 1];
    deleteAnnotationById(last.id);
  }

  async function clearPageAnnotations() {
    const f = selectedFile();
    if (!f || annotations().length === 0) return;
    annotations.set([]);
    try {
      await fetch(`${API_BASE}/api/annotations/clear`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ file_name: f, file_page: selectedPage() }),
      });
      refreshUserLists();
    } catch {
      // ignore
    }
  }

  async function toggleBookmark() {
    const f = selectedFile();
    const info = pageInfo();
    if (!f || !info) return;
    try {
      const res = await fetch(`${API_BASE}/api/bookmark`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          file_name: f,
          file_page: info.file_page,
          book_page: info.book_page,
          section_title: info.section_title,
          tag: "重点",
        }),
      });
      if (res.ok) {
        const data = (await res.json()) as { bookmarked: boolean };
        bookmarked.set(data.bookmarked);
        refreshUserLists();
      }
    } catch {
      // ignore
    }
  }

  async function saveNote() {
    const f = selectedFile();
    const info = pageInfo();
    if (!f || !info) return;
    try {
      const res = await fetch(`${API_BASE}/api/note`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          file_name: f,
          file_page: info.file_page,
          book_page: info.book_page,
          section_title: info.section_title,
          content: noteDraft(),
        }),
      });
      if (res.ok) {
        noteDirty.set(false);
        noteSavedHint.set("已保存");
        refreshUserLists();
        setTimeout(() => noteSavedHint.set(null), 1600);
      }
    } catch {
      noteSavedHint.set("保存失败");
    }
  }

  async function copyRawText() {
    const raw = pageInfo()?.raw_text;
    if (!raw) return;
    try {
      await Clipboard.writeText(raw);
      copiedHint.set(true);
      setTimeout(() => copiedHint.set(false), 1500);
    } catch {
      // ignore
    }
  }

  function scheduleSearch(val: string) {
    query.set(val);
    if (leftTab() !== "search") leftTab.set("search");
    if (searchTimer) clearTimeout(searchTimer);
    searchTimer = setTimeout(() => {
      runSearch(val, mode(), false);
    }, 180);
  }

  function schedulePaletteSearch(val: string) {
    paletteQuery.set(val);
    if (paletteTimer) clearTimeout(paletteTimer);
    paletteTimer = setTimeout(() => {
      runPaletteSearch(val, mode());
    }, 140);
  }

  function getFilteredSections(): SectionItem[] {
    const q = sectionFilter().trim().toLowerCase();
    const all = sections();
    if (!q) return all;
    return all.filter((s) => s.section_title.toLowerCase().includes(q));
  }

  function toggleSearchMode() {
    const s = stats();
    if (!s?.semantic_ready) return;
    const next = mode() === "hybrid" ? "fts" : "hybrid";
    mode.set(next);
    if (query().trim()) runSearch(query(), next, false);
    if (paletteOpen() && paletteQuery().trim()) runPaletteSearch(paletteQuery(), next);
  }

  // ============================================================================
  // Native macOS Menu Bar + Bulletproof Global & Context Keyboard Shortcuts
  // ============================================================================

  effect(() => {
    const sidebarVisible = showSidebar();
    const inspectorVisible = showInspector();
    const isBookmarked = bookmarked();
    const currentTheme = themePref();
    const hasPrev = Boolean(pageInfo()?.prev);
    const hasNext = Boolean(pageInfo()?.next);

    Menu.setApplicationMenu([
      {
        label: "BPA 图表百科",
        submenu: [
          { role: "about", label: "关于 BPA 图表百科" },
          { type: "separator" },
          { role: "hide", label: "隐藏 BPA 图表百科" },
          { role: "hideOthers", label: "隐藏其他" },
          { role: "showAll", label: "全部显示" },
          { type: "separator" },
          { role: "quit", label: "退出 BPA 图表百科" },
        ],
      },
      {
        label: "编辑",
        submenu: [
          {
            label: "撤销画布标注",
            shortcut: "mod+z",
            when: "notEditing",
            disabled: annotations().length === 0,
            onSelect: () => undoLastAnnotation(),
          },
          { type: "separator" },
          { role: "cut", label: "剪切" },
          { role: "copy", label: "复制" },
          { role: "paste", label: "粘贴" },
          { role: "selectAll", label: "全选" },
        ],
      },
      {
        label: "导航",
        submenu: [
          {
            label: "快速检索…",
            shortcut: "mod+k",
            when: "always",
            onSelect: () => openPalette(),
          },
          {
            label: "专题导览…",
            shortcut: "mod+g",
            when: "always",
            onSelect: () => openTopics(),
          },
          { type: "separator" },
          {
            label: "上一页",
            shortcut: "mod+[",
            when: "always",
            disabled: !hasPrev,
            onSelect: () => goPrevPage(),
          },
          {
            label: "下一页",
            shortcut: "mod+]",
            when: "always",
            disabled: !hasNext,
            onSelect: () => goNextPage(),
          },
          { type: "separator" },
          {
            label: isBookmarked ? "取消收藏当前页" : "收藏当前页",
            shortcut: "mod+b",
            when: "always",
            onSelect: () => toggleBookmark(),
          },
          {
            label: "保存本页笔记",
            shortcut: "mod+s",
            when: "always",
            onSelect: () => saveNote(),
          },
        ],
      },
      {
        label: "视图",
        submenu: [
          {
            label: sidebarVisible ? "隐藏侧边栏" : "显示侧边栏",
            shortcut: "mod+\\",
            when: "always",
            onSelect: () => showSidebar.update((v) => !v),
          },
          {
            label: inspectorVisible ? "隐藏页面检视" : "显示页面检视",
            shortcut: "mod+i",
            when: "always",
            onSelect: () => showInspector.update((v) => !v),
          },
          { type: "separator" },
          {
            label: "放大图页",
            shortcut: "mod+=",
            when: "always",
            onSelect: () => zoomIn(),
          },
          {
            label: "缩小图页",
            shortcut: "mod+-",
            when: "always",
            onSelect: () => zoomOut(),
          },
          {
            label: "实际大小 (100%)",
            shortcut: "mod+0",
            when: "always",
            onSelect: () => resetZoom(),
          },
          { type: "separator" },
          {
            label: "外观",
            submenu: [
              {
                label: currentTheme === "light" ? "✓ 浅色模式" : "浅色模式",
                onSelect: () => applyTheme("light"),
              },
              {
                label: currentTheme === "dark" ? "✓ 深色模式" : "深色模式",
                onSelect: () => applyTheme("dark"),
              },
              {
                label: currentTheme === "system" ? "✓ 跟随系统" : "跟随系统",
                onSelect: () => applyTheme("system"),
              },
            ],
          },
          { type: "separator" },
          { role: "toggleFullScreen", label: "进入全屏" },
        ],
      },
      {
        label: "窗口",
        submenu: [
          { role: "minimize", label: "最小化" },
          { role: "zoom", label: "缩放" },
          { type: "separator" },
          { role: "close", label: "关闭窗口" },
        ],
      },
    ]);
  });

  // Always-active global shortcuts (work even inside text inputs)
  keymap.bind(
    {
      "mod+k": () => openPalette(),
      "mod+g": () => openTopics(),
      "mod+b": () => toggleBookmark(),
      "mod+s": () => saveNote(),
      "mod+\\": () => showSidebar.update((v) => !v),
      "mod+i": () => showInspector.update((v) => !v),
      "mod+=": () => zoomIn(),
      "mod+-": () => zoomOut(),
      "mod+0": () => resetZoom(),
      escape: () => {
        if (pendingTextPos()) {
          cancelTextAnnotation();
        } else if (topicsOpen()) {
          topicsOpen.set(false);
        } else if (paletteOpen()) {
          paletteOpen.set(false);
        } else {
          activeTool.set("view");
          draftAnn.set(null);
        }
      },
    },
    { when: "always", overFocused: true }
  );

  // Page turning with modifier (always active, supports key repeat)
  keymap.bind(
    {
      "mod+[": () => goPrevPage(),
      "mod+]": () => goNextPage(),
    },
    { when: "always", repeat: true, overFocused: true }
  );

  // Palette navigation only while ⌘K overlay is open (so ↑↓ work normally inside note inputs)
  effect(() => {
    if (!paletteOpen()) return;
    return keymap.bind(
      {
        down: () => {
          const list = paletteResults();
          if (list.length > 0) {
            paletteIndex.update((i) => (i + 1) % list.length);
          }
        },
        up: () => {
          const list = paletteResults();
          if (list.length > 0) {
            paletteIndex.update((i) => (i - 1 + list.length) % list.length);
          }
        },
      },
      { when: "always", repeat: true, overFocused: true }
    );
  });

  // Direct page turning when NOT editing text
  keymap.bind(
    {
      left: () => {
        if (!paletteOpen() && !topicsOpen()) goPrevPage();
      },
      right: () => {
        if (!paletteOpen() && !topicsOpen()) goNextPage();
      },
      up: () => {
        if (!paletteOpen() && !topicsOpen()) goPrevPage();
      },
      down: () => {
        if (!paletteOpen() && !topicsOpen()) goNextPage();
      },
      pageup: () => {
        if (!paletteOpen() && !topicsOpen()) goPrevPage();
      },
      pagedown: () => {
        if (!paletteOpen() && !topicsOpen()) goNextPage();
      },
      k: () => {
        if (!paletteOpen() && !topicsOpen()) goPrevPage();
      },
      j: () => {
        if (!paletteOpen() && !topicsOpen()) goNextPage();
      },
      "[": () => {
        if (!paletteOpen() && !topicsOpen()) goPrevPage();
      },
      "]": () => {
        if (!paletteOpen() && !topicsOpen()) goNextPage();
      },
      "shift+space": () => {
        if (!paletteOpen() && !topicsOpen()) goPrevPage();
      },
      space: () => {
        if (!paletteOpen() && !topicsOpen()) goNextPage();
      },
    },
    { when: "notEditing", repeat: true, overFocused: "pointer" }
  );

  // Quick tool switch 1-7 & Undo when not editing
  keymap.bind(
    {
      "1": () => {
        cancelTextAnnotation();
        activeTool.set("view");
      },
      "2": () => {
        cancelTextAnnotation();
        activeTool.set("pen");
      },
      "3": () => {
        cancelTextAnnotation();
        activeTool.set("highlighter");
      },
      "4": () => {
        cancelTextAnnotation();
        activeTool.set("rect");
      },
      "5": () => {
        cancelTextAnnotation();
        activeTool.set("arrow");
      },
      "6": () => {
        cancelTextAnnotation();
        activeTool.set("line");
      },
      "7": () => activeTool.set("text"),
      "mod+z": () => undoLastAnnotation(),
    },
    { when: "notEditing" }
  );

  effect(() => {
    loadInitial();
  });

  // Responsive guard: auto-hide inspector if window becomes narrow (< 1080px)
  effect(() => {
    const ws = windowSize();
    if (ws.width > 0 && ws.width < 1080 && showSidebar() && showInspector()) {
      showInspector.set(false);
    }
  });

  return (
    <View class="flex-1 flex-row overflow-hidden bg-[#F3F3F5] dark:bg-[#0A0A0C]">
      {/* ================= LEFT SIDEBAR ================= */}
      {() =>
        showSidebar() ? (
          <View class="w-[272px] shrink-0 flex-col overflow-hidden border-r border-black/[0.08] dark:border-white/[0.08] bg-[#F8F8F9] dark:bg-[#111113]">
            {/* Colinear Unified Top Bar (h-12) with macOS Traffic Light Clearance */}
            <View
              class="h-12 pr-3 flex-row items-center justify-between border-b border-black/[0.08] dark:border-white/[0.08]"
              style={{ paddingLeft: Math.max(14, titleBar().left + 8) }}
              desktop={{ windowDrag: true }}
            >
              <Text
                class="text-[13px] font-semibold tracking-tight text-[#09090B] dark:text-[#FAFAFA]"
                style={{ numberOfLines: 1 }}
              >
                BPA 图表百科
              </Text>
              <View
                role="button"
                tooltip={<Text class="text-[11px]">收起侧边栏 (⌘\)</Text>}
                onPress={() => showSidebar.set(false)}
                class="w-7 h-7 rounded-md items-center justify-center hover:bg-black/[0.05] dark:hover:bg-white/[0.08] active:scale-[0.96]"
              >
                <VectorIcon name="sidebar" size={15} />
              </View>
            </View>

            {/* 4-Tab Segmented Control (Concentric Radius: rounded-lg p-0.5 -> rounded-[6px]) */}
            <View class="px-3 pt-3 pb-2">
              <View class="flex-row p-0.5 rounded-lg bg-black/[0.05] dark:bg-white/[0.06]">
                {(
                  [
                    { id: "search", label: "检索" },
                    { id: "sections", label: "目录" },
                    { id: "bookmarks", label: "收藏" },
                    { id: "annotated", label: "标注" },
                  ] as { id: LeftTab; label: string }[]
                ).map((tab) => (
                  <View
                    role="button"
                    onPress={() => {
                      leftTab.set(tab.id);
                      if (tab.id === "bookmarks" || tab.id === "annotated") {
                        refreshUserLists();
                      }
                    }}
                    class={
                      leftTab() === tab.id
                        ? "flex-1 h-7 rounded-[6px] items-center justify-center bg-white dark:bg-[#27272A]"
                        : "flex-1 h-7 rounded-[6px] items-center justify-center hover:bg-black/[0.03] dark:hover:bg-white/[0.04]"
                    }
                    style={
                      leftTab() === tab.id
                        ? { boxShadow: "0 1px 2px rgba(0,0,0,0.06)" }
                        : undefined
                    }
                  >
                    <Text
                      class={
                        leftTab() === tab.id
                          ? "text-[12px] font-medium text-[#09090B] dark:text-[#FAFAFA]"
                          : "text-[12px] text-[#71717A] dark:text-[#A1A1AA]"
                      }
                    >
                      {tab.label}
                    </Text>
                  </View>
                ))}
              </View>
            </View>

            {/* Tab Search / Filter Input */}
            {() =>
              leftTab() === "search" ? (
                <View class="px-3 pb-2.5 gap-2">
                  <View class="flex-row items-center h-8 px-2.5 gap-2 rounded-lg bg-white dark:bg-[#18181B] border border-black/[0.08] dark:border-white/[0.08]">
                    <VectorIcon name="search" size={13} color="#71717A" />
                    <Input
                      class="flex-1 min-w-0 h-8 text-[12px] text-[#09090B] dark:text-[#FAFAFA] bg-transparent"
                      placeholder="搜索形态、术语…"
                      value={query()}
                      submitBehavior="submit"
                      onChange={(e) => scheduleSearch(e.value)}
                      onSubmit={(e) => runSearch(e.text, mode(), true)}
                    />
                    {() =>
                      query().length > 0 ? (
                        <View
                          role="button"
                          onPress={() => {
                            query.set("");
                            results.set([]);
                            elapsedMs.set(0);
                            lastSemanticUsed.set(false);
                          }}
                          class="w-4 h-4 rounded-full items-center justify-center hover:bg-black/[0.08] dark:hover:bg-white/[0.12]"
                        >
                          <VectorIcon name="x" size={11} color="#71717A" />
                        </View>
                      ) : (
                        <View
                          role="button"
                          onPress={() => openPalette()}
                          class="px-1.5 py-0.5 rounded bg-black/[0.05] dark:bg-white/[0.08]"
                        >
                          <Text class="text-[10px] font-medium text-[#71717A] dark:text-[#A1A1AA]">
                            ⌘K
                          </Text>
                        </View>
                      )
                    }
                  </View>

                  {() =>
                    query().trim().length === 0 ? (
                      <View class="flex-row items-center gap-1.5 flex-wrap">
                        {QUICK_TERMS.slice(0, 4).map((term) => (
                          <View
                            role="button"
                            onPress={() => {
                              query.set(term);
                              runSearch(term, mode(), true);
                            }}
                            class="px-2 py-0.5 rounded-md bg-black/[0.04] dark:bg-white/[0.06] hover:bg-black/[0.08] dark:hover:bg-white/[0.1]"
                          >
                            <Text class="text-[11px] text-[#52525B] dark:text-[#A1A1AA]">
                              {term}
                            </Text>
                          </View>
                        ))}
                      </View>
                    ) : (
                      <View class="flex-row items-center justify-between px-0.5">
                        <Text
                          class="text-[11px] text-[#71717A] dark:text-[#A1A1AA]"
                          style={{ fontVariant: ["tabular-nums"] }}
                        >
                          {() => {
                            if (errorMsg()) return errorMsg()!;
                            if (loading()) return "检索中…";
                            return `${results().length} 条命中 · ${lastSemanticUsed() ? "混合语义" : "纯字面"} · ${elapsedMs()} ms`;
                          }}
                        </Text>
                      </View>
                    )
                  }
                </View>
              ) : leftTab() === "sections" ? (
                <View class="px-3 pb-2.5">
                  <View class="flex-row items-center h-8 px-2.5 gap-2 rounded-lg bg-white dark:bg-[#18181B] border border-black/[0.08] dark:border-white/[0.08]">
                    <VectorIcon name="search" size={13} color="#71717A" />
                    <Input
                      class="flex-1 min-w-0 h-8 text-[12px] text-[#09090B] dark:text-[#FAFAFA] bg-transparent"
                      placeholder="筛选 585 个小节…"
                      value={sectionFilter()}
                      onChange={(e) => sectionFilter.set(e.value)}
                    />
                  </View>
                </View>
              ) : null
            }

            {/* Scrollable List Body */}
            {() => {
              const tab = leftTab();
              if (tab === "search") {
                return (
                  <List
                    class="flex-1"
                    contentClass="px-2 pb-2"
                    each={results()}
                    keyExtractor={(item) => String(item.id)}
                    empty={
                      <View class="px-5 py-12 items-center justify-center gap-1.5">
                        <Text class="text-[12px] font-medium text-[#52525B] dark:text-[#A1A1AA]">
                          {query().trim() ? "未找到匹配图注" : "输入关键词或按 ⌘K 检索"}
                        </Text>
                        <Text class="text-[11px] text-[#71717A] text-center leading-relaxed">
                          {query().trim()
                            ? "尝试缩短关键词或切换语义模式"
                            : "支持形态术语与白话语义检索"}
                        </Text>
                      </View>
                    }
                  >
                    {(item) => {
                      const isActive = () =>
                        selectedFile() === item().file_name &&
                        selectedPage() === item().file_page;
                      return (
                        <View
                          role="button"
                          onPress={() => openPage(item().file_name, item().file_page)}
                          class={
                            isActive()
                              ? "px-2.5 py-2.5 mb-0.5 rounded-lg bg-[#2563EB]/[0.10] dark:bg-[#2563EB]/[0.20]"
                              : "px-2.5 py-2.5 mb-0.5 rounded-lg hover:bg-black/[0.04] dark:hover:bg-white/[0.05]"
                          }
                        >
                          <View class="flex-row items-center justify-between gap-2">
                            <Text
                              class={
                                isActive()
                                  ? "flex-1 min-w-0 text-[12px] font-medium text-[#1D4ED8] dark:text-[#93C5FD]"
                                  : "flex-1 min-w-0 text-[12px] font-medium text-[#09090B] dark:text-[#FAFAFA]"
                              }
                              style={{ numberOfLines: 1 }}
                            >
                              {item().page_title || item().section_title}
                            </Text>
                            <View class="flex-row items-center gap-1.5 shrink-0">
                              <MatchBadge
                                matchType={item().match_type}
                                semanticScore={item().semantic_score}
                              />
                              <Text
                                class="text-[11px] text-[#71717A] dark:text-[#A1A1AA]"
                                style={{ fontVariant: ["tabular-nums"] }}
                              >
                                {`P.${item().book_page}`}
                              </Text>
                            </View>
                          </View>
                          <Text
                            class="mt-1 text-[11px] leading-relaxed text-[#71717A] dark:text-[#A1A1AA]"
                            style={{ numberOfLines: 2 }}
                          >
                            {item().page_title && item().page_title !== item().section_title
                              ? `${item().section_title}${item().snippet ? ` · ${item().snippet}` : ""}`
                              : item().snippet}
                          </Text>
                        </View>
                      );
                    }}
                  </List>
                );
              }
              if (tab === "sections") {
                return (
                  <List
                    class="flex-1"
                    contentClass="px-2 pb-2"
                    each={getFilteredSections()}
                    keyExtractor={(item) => String(item.id)}
                  >
                    {(item) => {
                      const isActive = () =>
                        selectedFile() === item().file_name &&
                        selectedPage() === item().file_page;
                      return (
                        <View
                          role="button"
                          onPress={() => openPage(item().file_name, item().file_page)}
                          class={
                            isActive()
                              ? "px-2.5 py-2 mb-0.5 rounded-lg bg-[#2563EB]/[0.10] dark:bg-[#2563EB]/[0.20]"
                              : "px-2.5 py-2 mb-0.5 rounded-lg hover:bg-black/[0.04] dark:hover:bg-white/[0.05]"
                          }
                        >
                          <View class="flex-row items-center justify-between gap-2">
                            <Text
                              class={
                                isActive()
                                  ? "flex-1 min-w-0 text-[12px] font-medium text-[#1D4ED8] dark:text-[#93C5FD]"
                                  : "flex-1 min-w-0 text-[12px] text-[#09090B] dark:text-[#FAFAFA]"
                              }
                              style={{ numberOfLines: 1 }}
                            >
                              {item().section_title}
                            </Text>
                            <Text
                              class="text-[11px] text-[#71717A] dark:text-[#A1A1AA] shrink-0"
                              style={{ fontVariant: ["tabular-nums"] }}
                            >
                              {`P.${item().book_page}`}
                            </Text>
                          </View>
                        </View>
                      );
                    }}
                  </List>
                );
              }
              if (tab === "bookmarks") {
                return (
                  <List
                    class="flex-1"
                    contentClass="px-2 pb-2"
                    each={bookmarks()}
                    keyExtractor={(item) => `${item.file_name}:${item.file_page}`}
                    empty={
                      <View class="px-5 py-12 items-center justify-center gap-1">
                        <Text class="text-[12px] font-medium text-[#52525B] dark:text-[#A1A1AA]">
                          暂无收藏页
                        </Text>
                        <Text class="text-[11px] text-[#71717A]">按 ⌘B 收藏当前图页</Text>
                      </View>
                    }
                  >
                    {(item) => {
                      const isActive = () =>
                        selectedFile() === item().file_name &&
                        selectedPage() === item().file_page;
                      return (
                        <View
                          role="button"
                          onPress={() => openPage(item().file_name, item().file_page)}
                          class={
                            isActive()
                              ? "px-2.5 py-2.5 mb-0.5 rounded-lg bg-[#2563EB]/[0.10] dark:bg-[#2563EB]/[0.20]"
                              : "px-2.5 py-2.5 mb-0.5 rounded-lg hover:bg-black/[0.04] dark:hover:bg-white/[0.05]"
                          }
                        >
                          <View class="flex-row items-center justify-between gap-2">
                            <Text
                              class="flex-1 min-w-0 text-[12px] font-medium text-[#09090B] dark:text-[#FAFAFA]"
                              style={{ numberOfLines: 1 }}
                            >
                              {item().section_title}
                            </Text>
                            <Text
                              class="text-[11px] text-[#71717A] shrink-0"
                              style={{ fontVariant: ["tabular-nums"] }}
                            >
                              {`P.${item().book_page}`}
                            </Text>
                          </View>
                          <Text class="mt-0.5 text-[11px] text-[#71717A]">{item().created_at}</Text>
                        </View>
                      );
                    }}
                  </List>
                );
              }
              return (
                <List
                  class="flex-1"
                  contentClass="px-2 pb-2"
                  each={annotatedPages()}
                  keyExtractor={(item) => `${item.file_name}:${item.file_page}`}
                  empty={
                    <View class="px-5 py-12 items-center justify-center gap-1">
                      <Text class="text-[12px] font-medium text-[#52525B] dark:text-[#A1A1AA]">
                        暂无标注或笔记
                      </Text>
                      <Text class="text-[11px] text-[#71717A]">
                        使用底部工具栏画笔标注或按 ⌘I 写笔记
                      </Text>
                    </View>
                  }
                >
                  {(item) => {
                    const isActive = () =>
                      selectedFile() === item().file_name &&
                      selectedPage() === item().file_page;
                    return (
                      <View
                        role="button"
                        onPress={() => openPage(item().file_name, item().file_page)}
                        class={
                          isActive()
                            ? "px-2.5 py-2.5 mb-0.5 rounded-lg bg-[#2563EB]/[0.10] dark:bg-[#2563EB]/[0.20]"
                            : "px-2.5 py-2.5 mb-0.5 rounded-lg hover:bg-black/[0.04] dark:hover:bg-white/[0.05]"
                        }
                      >
                        <View class="flex-row items-center justify-between gap-2">
                          <Text
                            class="flex-1 min-w-0 text-[12px] font-medium text-[#09090B] dark:text-[#FAFAFA]"
                            style={{ numberOfLines: 1 }}
                          >
                            {item().section_title || item().file_name}
                          </Text>
                          <Text
                            class="text-[11px] text-[#71717A] shrink-0"
                            style={{ fontVariant: ["tabular-nums"] }}
                          >
                            {`P.${item().book_page}`}
                          </Text>
                        </View>
                        <Text class="mt-1 text-[11px] text-[#71717A]" style={{ numberOfLines: 1 }}>
                          {`${item().ann_count} 条标注${item().note_preview ? " · " + item().note_preview : ""}`}
                        </Text>
                      </View>
                    );
                  }}
                </List>
              );
            }}

            {/* Quiet Sidebar Footer Status Strip */}
            <View class="h-9 px-3.5 flex-row items-center justify-between border-t border-black/[0.06] dark:border-white/[0.06]">
              <Text
                class="text-[11px] text-[#71717A] dark:text-[#A1A1AA]"
                style={{ fontVariant: ["tabular-nums"] }}
              >
                {() => {
                  const s = stats();
                  return s ? `${s.total_pages.toLocaleString()} 页 · ${s.total_sections} 节` : "连接中…";
                }}
              </Text>
              <View
                role="button"
                tooltip={<Text class="text-[11px]">切换混合语义 / 纯全文检索</Text>}
                onPress={() => toggleSearchMode()}
                class={
                  stats()?.semantic_ready && mode() === "hybrid"
                    ? "px-2 py-0.5 rounded-md bg-[#2563EB]/[0.10] dark:bg-[#2563EB]/[0.22]"
                    : "px-2 py-0.5 rounded-md bg-black/[0.05] dark:bg-white/[0.08]"
                }
              >
                <Text
                  class={
                    stats()?.semantic_ready && mode() === "hybrid"
                      ? "text-[10px] font-medium text-[#2563EB] dark:text-[#93C5FD]"
                      : "text-[10px] text-[#71717A] dark:text-[#A1A1AA]"
                  }
                >
                  {() =>
                    stats()?.semantic_ready
                      ? mode() === "hybrid"
                        ? "混合语义"
                        : "纯全文"
                      : "FTS5"
                  }
                </Text>
              </View>
            </View>
          </View>
        ) : null
      }

      {/* ================= CENTER CHART STAGE ================= */}
      <View class="flex-1 min-w-0 flex-col overflow-hidden bg-[#F3F3F5] dark:bg-[#0A0A0C]">
        {/* Colinear Airy Top Bar (h-12) — Zero Overflow, Draggable Titlebar */}
        <View
          class="h-12 pr-3 flex-row items-center justify-between gap-3 border-b border-black/[0.08] dark:border-white/[0.08] bg-white dark:bg-[#141417]"
          style={{ paddingLeft: showSidebar() ? 14 : Math.max(14, titleBar().left + 8) }}
          desktop={{ windowDrag: true }}
        >
          {/* Left: Expand sidebar (when collapsed) + Current Section Breadcrumb */}
          <View class="flex-1 min-w-0 flex-row items-center gap-2.5">
            {() =>
              !showSidebar() ? (
                <View
                  role="button"
                  tooltip={<Text class="text-[11px]">展开侧边栏 (⌘\)</Text>}
                  onPress={() => showSidebar.set(true)}
                  class="w-7 h-7 shrink-0 rounded-md items-center justify-center hover:bg-black/[0.05] dark:hover:bg-white/[0.08] active:scale-[0.96]"
                >
                  <VectorIcon name="sidebar" size={15} />
                </View>
              ) : null
            }
            <Text
              class="flex-1 min-w-0 text-[13px] font-medium tracking-tight text-[#09090B] dark:text-[#FAFAFA]"
              style={{ numberOfLines: 1 }}
            >
              {() => pageInfo()?.section_title || "未选择图页"}
            </Text>
            {() => {
              const info = pageInfo();
              if (!info) return null;
              return (
                <View class="px-2 py-0.5 shrink-0 rounded-md bg-black/[0.04] dark:bg-white/[0.07]">
                  <Text
                    class="text-[11px] text-[#71717A] dark:text-[#A1A1AA]"
                    style={{ fontVariant: ["tabular-nums"] }}
                  >
                    {`P.${info.book_page}`}
                  </Text>
                </View>
              );
            }}
          </View>

          {/* Right: Clean Actions (Topics Guide, Quick Search, Theme, Bookmark, Inspector) */}
          <View class="flex-row items-center gap-1 shrink-0">
            <View
              role="button"
              tooltip={<Text class="text-[11px]">专题导览 (⌘G)</Text>}
              onPress={() => openTopics()}
              class={
                topicsOpen()
                  ? "h-7 px-2 rounded-md flex-row items-center gap-1.5 bg-[#2563EB]/[0.12] dark:bg-[#2563EB]/[0.25] active:scale-[0.97]"
                  : "h-7 px-2 rounded-md flex-row items-center gap-1.5 hover:bg-black/[0.05] dark:hover:bg-white/[0.08] active:scale-[0.97]"
              }
            >
              <VectorIcon
                name="bookOpen"
                size={14}
                color={topicsOpen() ? "#2563EB" : undefined}
              />
              <Text
                class={
                  topicsOpen()
                    ? "text-[11px] font-medium text-[#2563EB] dark:text-[#93C5FD]"
                    : "text-[11px] text-[#52525B] dark:text-[#A1A1AA]"
                }
              >
                专题
              </Text>
            </View>

            <View
              role="button"
              tooltip={<Text class="text-[11px]">快速检索 (⌘K)</Text>}
              onPress={() => openPalette()}
              class="h-7 px-2 rounded-md flex-row items-center gap-1.5 hover:bg-black/[0.05] dark:hover:bg-white/[0.08] active:scale-[0.97]"
            >
              <VectorIcon name="search" size={14} />
              <Text class="text-[11px] text-[#71717A] dark:text-[#A1A1AA]">⌘K</Text>
            </View>

            <View
              role="button"
              tooltip={<Text class="text-[11px]">{themeTooltipText()}</Text>}
              onPress={() => cycleTheme()}
              class="w-7 h-7 rounded-md items-center justify-center hover:bg-black/[0.05] dark:hover:bg-white/[0.08] active:scale-[0.96]"
            >
              <VectorIcon name={themeIconName()} size={15} />
            </View>

            <View
              role="button"
              tooltip={<Text class="text-[11px]">{bookmarked() ? "取消收藏 (⌘B)" : "收藏本页 (⌘B)"}</Text>}
              onPress={() => toggleBookmark()}
              class={
                bookmarked()
                  ? "w-7 h-7 rounded-md items-center justify-center bg-[#2563EB]/[0.12] dark:bg-[#2563EB]/[0.25] active:scale-[0.96]"
                  : "w-7 h-7 rounded-md items-center justify-center hover:bg-black/[0.05] dark:hover:bg-white/[0.08] active:scale-[0.96]"
              }
            >
              <VectorIcon
                name="bookmark"
                size={15}
                filled={bookmarked()}
                color={bookmarked() ? "#2563EB" : undefined}
              />
            </View>

            <View
              role="button"
              tooltip={<Text class="text-[11px]">{showInspector() ? "隐藏检视面板 (⌘I)" : "显示检视面板 (⌘I)"}</Text>}
              onPress={() => showInspector.update((v) => !v)}
              class={
                showInspector()
                  ? "w-7 h-7 rounded-md items-center justify-center bg-black/[0.08] dark:bg-white/[0.12] active:scale-[0.96]"
                  : "w-7 h-7 rounded-md items-center justify-center hover:bg-black/[0.05] dark:hover:bg-white/[0.08] active:scale-[0.96]"
              }
            >
              <VectorIcon name="inspector" size={15} />
            </View>
          </View>
        </View>

        {/* Chart Viewport + Floating Studio Dock */}
        <View class="flex-1 min-w-0 relative overflow-hidden">
          <Scroll
            ref={(r) => {
              scrollRef = r;
            }}
            class="flex-1"
            minimumZoomScale={1}
            maximumZoomScale={4}
            zoomable
            centerContent
            scrollable={activeTool() === "view"}
            onScroll={(e) => {
              if (
                typeof e.zoomScale === "number" &&
                Math.abs(e.zoomScale - zoomScale()) > 0.01
              ) {
                zoomScale.set(Math.round(e.zoomScale * 100) / 100);
              }
            }}
          >
            <View class="flex-1 px-6 pt-5 pb-20 items-center justify-center">
              {() => {
                const f = selectedFile();
                const p = selectedPage();
                if (!f) {
                  return (
                    <View class="items-center gap-2">
                      <Text class="text-[13px] font-medium text-[#52525B] dark:text-[#A1A1AA]">
                        按 ⌘K 检索 K 线形态，或从左侧目录选择图页
                      </Text>
                    </View>
                  );
                }
                return (
                  <View
                    class="w-full h-full relative rounded-xl overflow-hidden bg-white border border-black/[0.08] dark:border-white/[0.10]"
                    style={{
                      boxShadow: "0 2px 12px rgba(0,0,0,0.05), 0 1px 2px rgba(0,0,0,0.04)",
                    }}
                    onLayout={(e) => {
                      if (e.bounds.size.width > 0 && e.bounds.size.height > 0) {
                        canvasSize.set({ width: e.bounds.size.width, height: e.bounds.size.height });
                      }
                    }}
                  >
                    <Image
                      src={buildPageUrl(f, p, zoomScale() > 1.25 ? 3200 : 1800)}
                      class="w-full h-full object-contain"
                    />
                    <Canvas
                      class="absolute inset-0 w-full h-full"
                      style={{
                        cursor:
                          activeTool() === "view"
                            ? "default"
                            : activeTool() === "text"
                              ? "text"
                              : "crosshair",
                      }}
                      draw={(cx, size) => {
                        const list = annotations();
                        for (let i = 0; i < list.length; i++) {
                          drawAnnotation(cx, list[i], size.width, size.height);
                        }
                        const d = draftAnn();
                        if (d) {
                          drawAnnotation(cx, d, size.width, size.height);
                        }
                      }}
                      onTouchStart={(e) => {
                        const tool = activeTool();
                        if (tool === "view") return;
                        e.stopPropagation();
                        const sz = canvasSize();
                        const nx = Math.max(0, Math.min(1, e.locationX / sz.width));
                        const ny = Math.max(0, Math.min(1, e.locationY / sz.height));
                        if (tool === "text") {
                          if (pendingTextPos() && pendingTextValue().trim()) {
                            commitTextAnnotation();
                          }
                          pendingTextPos.set({ x: nx, y: ny });
                          pendingTextValue.set("");
                          setTimeout(() => {
                            textInputRef?.focus();
                          }, 20);
                          return;
                        }
                        if (tool === "pen" || tool === "highlighter") {
                          draftAnn.set({
                            tool,
                            color: activeColor(),
                            stroke_width: tool === "highlighter" ? 3 : 2.5,
                            payload: { points: [[nx, ny]] },
                          });
                        } else {
                          draftAnn.set({
                            tool,
                            color: activeColor(),
                            stroke_width: 2.5,
                            payload: { x1: nx, y1: ny, x2: nx, y2: ny },
                          });
                        }
                      }}
                      onTouchMove={(e) => {
                        const d = draftAnn();
                        if (!d) return;
                        e.stopPropagation();
                        const sz = canvasSize();
                        const nx = Math.max(0, Math.min(1, e.locationX / sz.width));
                        const ny = Math.max(0, Math.min(1, e.locationY / sz.height));
                        if ((d.tool === "pen" || d.tool === "highlighter") && d.payload.points) {
                          draftAnn.set({
                            ...d,
                            payload: { points: [...d.payload.points, [nx, ny]] },
                          });
                        } else {
                          draftAnn.set({
                            ...d,
                            payload: { ...d.payload, x2: nx, y2: ny },
                          });
                        }
                      }}
                      onTouchEnd={(e) => {
                        const d = draftAnn();
                        if (!d) return;
                        e.stopPropagation();
                        draftAnn.set(null);
                        saveDraftAnnotation(d);
                      }}
                    />
                    {() => {
                      const pos = pendingTextPos();
                      if (!pos) return null;
                      const sz = canvasSize();
                      const editorW = 224;
                      const left = Math.max(
                        8,
                        Math.min(Math.max(8, sz.width - editorW - 8), pos.x * sz.width)
                      );
                      const top = Math.max(
                        8,
                        Math.min(Math.max(8, sz.height - 44), pos.y * sz.height)
                      );
                      return (
                        <View
                          class="absolute flex-row items-center gap-1 px-2 py-1 rounded-lg bg-white dark:bg-[#18181B] border-[1.5px]"
                          style={{
                            left,
                            top,
                            width: editorW,
                            borderColor: activeColor(),
                            boxShadow: "0 6px 20px rgba(0,0,0,0.16)",
                          }}
                        >
                          <Input
                            ref={(r) => {
                              textInputRef = r;
                            }}
                            autoFocus
                            class="flex-1 min-w-0 h-7 text-[12px] text-[#09090B] dark:text-[#FAFAFA] bg-transparent"
                            placeholder="输入文字标注，回车确认…"
                            value={pendingTextValue()}
                            submitBehavior="submit"
                            onChange={(e) => pendingTextValue.set(e.value)}
                            onSubmit={() => commitTextAnnotation()}
                          />
                          <View
                            role="button"
                            tooltip={<Text class="text-[11px]">确认 (↵)</Text>}
                            onPress={() => commitTextAnnotation()}
                            class="w-6 h-6 shrink-0 rounded-md items-center justify-center bg-[#09090B] dark:bg-[#FAFAFA] active:scale-[0.94]"
                          >
                            <VectorIcon
                              name="check"
                              size={12}
                              color={colorScheme() === "dark" ? "#09090B" : "#FFFFFF"}
                            />
                          </View>
                          <View
                            role="button"
                            tooltip={<Text class="text-[11px]">取消 (ESC)</Text>}
                            onPress={() => cancelTextAnnotation()}
                            class="w-6 h-6 shrink-0 rounded-md items-center justify-center hover:bg-black/[0.06] dark:hover:bg-white/[0.08] active:scale-[0.94]"
                          >
                            <VectorIcon name="x" size={12} color="#71717A" />
                          </View>
                        </View>
                      );
                    }}
                  </View>
                );
              }}
            </View>
          </Scroll>

          {/* Floating Bottom Studio Dock (Page Navigation + Zoom + Annotation Tools) */}
          <View
            class="absolute bottom-4 left-0 right-0 items-center justify-center"
            style={{ pointerEvents: "box-none" }}
          >
            <View
              class="flex-row items-center gap-1.5 px-2 h-11 rounded-full bg-white/95 dark:bg-[#18181B]/95 border border-black/[0.09] dark:border-white/[0.10]"
              style={{
                backdropFilter: "blur(16px)",
                boxShadow: "0 4px 20px rgba(0,0,0,0.08), 0 1px 3px rgba(0,0,0,0.06)",
              }}
            >
              {/* Page Flipping Controls */}
              <View class="flex-row items-center gap-0.5">
                <View
                  role="button"
                  disabled={!pageInfo()?.prev}
                  tooltip={<Text class="text-[11px]">上一页 (← / ↑ / K)</Text>}
                  onPress={() => goPrevPage()}
                  class="w-7 h-7 rounded-full items-center justify-center hover:bg-black/[0.06] dark:hover:bg-white/[0.08] disabled:opacity-30 active:scale-[0.94]"
                >
                  <VectorIcon name="chevronLeft" size={15} />
                </View>

                <Text
                  class="px-1.5 text-[12px] font-medium text-[#09090B] dark:text-[#FAFAFA]"
                  style={{ fontVariant: ["tabular-nums"] }}
                >
                  {() => {
                    const info = pageInfo();
                    return info ? `P.${info.book_page}` : "—";
                  }}
                </Text>

                <View
                  role="button"
                  disabled={!pageInfo()?.next}
                  tooltip={<Text class="text-[11px]">下一页 (→ / ↓ / J)</Text>}
                  onPress={() => goNextPage()}
                  class="w-7 h-7 rounded-full items-center justify-center hover:bg-black/[0.06] dark:hover:bg-white/[0.08] disabled:opacity-30 active:scale-[0.94]"
                >
                  <VectorIcon name="chevronRight" size={15} />
                </View>
              </View>

              {/* Hairline Divider */}
              <View class="w-[1px] h-5 bg-black/[0.08] dark:bg-white/[0.10]" />

              {/* Zoom Controls */}
              <View class="flex-row items-center gap-0.5">
                <View
                  role="button"
                  disabled={zoomScale() <= 1.01}
                  tooltip={<Text class="text-[11px]">缩小 (⌘-)</Text>}
                  onPress={() => zoomOut()}
                  class="w-7 h-7 rounded-full items-center justify-center hover:bg-black/[0.06] dark:hover:bg-white/[0.08] disabled:opacity-30 active:scale-[0.94]"
                >
                  <VectorIcon name="minus" size={13} />
                </View>

                <View
                  role="button"
                  tooltip={<Text class="text-[11px]">重置缩放 100% (⌘0)</Text>}
                  onPress={() => resetZoom()}
                  class="h-7 px-1.5 rounded-full items-center justify-center hover:bg-black/[0.06] dark:hover:bg-white/[0.08] active:scale-[0.95]"
                >
                  <Text
                    class="text-[11px] font-medium text-[#52525B] dark:text-[#D4D4D8]"
                    style={{ fontVariant: ["tabular-nums"] }}
                  >
                    {() => `${Math.round(zoomScale() * 100)}%`}
                  </Text>
                </View>

                <View
                  role="button"
                  disabled={zoomScale() >= 3.99}
                  tooltip={<Text class="text-[11px]">放大看清 K 线 (⌘+)</Text>}
                  onPress={() => zoomIn()}
                  class="w-7 h-7 rounded-full items-center justify-center hover:bg-black/[0.06] dark:hover:bg-white/[0.08] disabled:opacity-30 active:scale-[0.94]"
                >
                  <VectorIcon name="plus" size={13} />
                </View>
              </View>

              {/* Hairline Divider */}
              <View class="w-[1px] h-5 bg-black/[0.08] dark:bg-white/[0.10]" />

              {/* Vector Annotation Tools */}
              <View class="flex-row items-center gap-0.5">
                {TOOLS.map((t) => {
                  const active = () => activeTool() === t.id;
                  return (
                    <View
                      role="button"
                      tooltip={<Text class="text-[11px]">{`${t.label} (${t.keyHint})`}</Text>}
                      onPress={() => {
                        if (t.id !== "text") cancelTextAnnotation();
                        activeTool.set(t.id);
                      }}
                      class={
                        active()
                          ? "w-8 h-8 rounded-full items-center justify-center bg-[#09090B] dark:bg-[#FAFAFA] active:scale-[0.95]"
                          : "w-8 h-8 rounded-full items-center justify-center hover:bg-black/[0.06] dark:hover:bg-white/[0.08] active:scale-[0.95]"
                      }
                    >
                      <VectorIcon
                        name={t.icon}
                        size={15}
                        color={
                          active()
                            ? colorScheme() === "dark"
                              ? "#09090B"
                              : "#FFFFFF"
                            : undefined
                        }
                      />
                    </View>
                  );
                })}
              </View>

              {/* Contextual Ink Palette & Undo (shown when drawing or annotations exist) */}
              {() =>
                activeTool() !== "view" || annotations().length > 0 ? (
                  <View class="flex-row items-center gap-1.5">
                    <View class="w-[1px] h-5 bg-black/[0.08] dark:bg-white/[0.10]" />
                    <View class="flex-row items-center gap-1 px-0.5">
                      {INK_COLORS.map((c) => {
                        const selected = () => activeColor() === c.hex;
                        return (
                          <View
                            role="button"
                            tooltip={<Text class="text-[11px]">{c.name}</Text>}
                            onPress={() => {
                              activeColor.set(c.hex);
                              if (activeTool() === "view") activeTool.set("pen");
                            }}
                            class={
                              selected()
                                ? "w-5 h-5 rounded-full items-center justify-center border-[1.5px] border-[#09090B] dark:border-[#FAFAFA]"
                                : "w-5 h-5 rounded-full items-center justify-center hover:scale-[1.12]"
                            }
                          >
                            <View
                              class="w-3 h-3 rounded-full"
                              style={{ backgroundColor: c.hex }}
                            />
                          </View>
                        );
                      })}
                    </View>

                    <View
                      role="button"
                      disabled={annotations().length === 0}
                      tooltip={<Text class="text-[11px]">撤销上一笔 (⌘Z)</Text>}
                      onPress={() => undoLastAnnotation()}
                      class="w-7 h-7 rounded-full items-center justify-center hover:bg-black/[0.06] dark:hover:bg-white/[0.08] disabled:opacity-30 active:scale-[0.94]"
                    >
                      <VectorIcon name="undo" size={14} />
                    </View>
                  </View>
                ) : null
              }
            </View>
          </View>
        </View>
      </View>

      {/* ================= RIGHT INSPECTOR (Clean 3-Tab Segmented Panel) ================= */}
      {() =>
        showInspector() ? (
          <View class="w-[300px] shrink-0 flex-col overflow-hidden border-l border-black/[0.08] dark:border-white/[0.08] bg-white dark:bg-[#141417]">
            {/* Colinear Top Bar (h-12) */}
            <View
              class="h-12 px-4 flex-row items-center justify-between border-b border-black/[0.08] dark:border-white/[0.08]"
              desktop={{ windowDrag: true }}
            >
              <View class="flex-row items-center gap-2 min-w-0">
                <Text class="text-[13px] font-semibold tracking-tight text-[#09090B] dark:text-[#FAFAFA]">
                  检视
                </Text>
                <Text
                  class="text-[11px] text-[#71717A] dark:text-[#A1A1AA]"
                  style={{ fontVariant: ["tabular-nums"] }}
                >
                  {() => {
                    const info = pageInfo();
                    return info ? `P.${info.book_page} · ${info.file_page}p` : "";
                  }}
                </Text>
              </View>
              <View
                role="button"
                tooltip={<Text class="text-[11px]">关闭检视 (⌘I)</Text>}
                onPress={() => showInspector.set(false)}
                class="w-6 h-6 rounded-md items-center justify-center hover:bg-black/[0.05] dark:hover:bg-white/[0.08]"
              >
                <VectorIcon name="x" size={13} color="#71717A" />
              </View>
            </View>

            {/* 3-Tab Segmented Switcher (笔记 | 标注 | 图注) */}
            <View class="px-4 pt-3 pb-2">
              <View class="flex-row p-0.5 rounded-lg bg-black/[0.05] dark:bg-white/[0.06]">
                {(
                  [
                    { id: "note", label: "笔记" },
                    { id: "annotations", label: `标注 (${annotations().length})` },
                    { id: "text", label: "图注" },
                  ] as { id: InspectorTab; label: string }[]
                ).map((tab) => (
                  <View
                    role="button"
                    onPress={() => inspectorTab.set(tab.id)}
                    class={
                      inspectorTab() === tab.id
                        ? "flex-1 h-7 rounded-[6px] items-center justify-center bg-white dark:bg-[#27272A]"
                        : "flex-1 h-7 rounded-[6px] items-center justify-center hover:bg-black/[0.03] dark:hover:bg-white/[0.04]"
                    }
                    style={
                      inspectorTab() === tab.id
                        ? { boxShadow: "0 1px 2px rgba(0,0,0,0.06)" }
                        : undefined
                    }
                  >
                    <Text
                      class={
                        inspectorTab() === tab.id
                          ? "text-[12px] font-medium text-[#09090B] dark:text-[#FAFAFA]"
                          : "text-[12px] text-[#71717A] dark:text-[#A1A1AA]"
                      }
                      style={{ fontVariant: ["tabular-nums"] }}
                    >
                      {tab.label}
                    </Text>
                  </View>
                ))}
              </View>
            </View>

            {/* Full-Height Active Inspector Tab Content */}
            {() => {
              const tab = inspectorTab();

              if (tab === "note") {
                return (
                  <View class="flex-1 flex-col px-4 pt-2 pb-4 gap-3 min-w-0">
                    <View class="flex-row items-center justify-between">
                      <Text class="text-[11px] text-[#71717A] dark:text-[#A1A1AA]">
                        {() => {
                          if (noteSavedHint()) return noteSavedHint()!;
                          if (noteDirty()) return "未保存 · 按 ⌘S 保存";
                          return "本页复盘笔记";
                        }}
                      </Text>
                      <View
                        role="button"
                        onPress={() => saveNote()}
                        class={
                          noteDirty()
                            ? "h-6 px-2.5 rounded-md items-center justify-center bg-[#2563EB] active:scale-[0.97]"
                            : "h-6 px-2.5 rounded-md items-center justify-center bg-black/[0.06] dark:bg-white/[0.08] active:scale-[0.97]"
                        }
                      >
                        <Text
                          class={
                            noteDirty()
                              ? "text-[11px] font-medium text-white"
                              : "text-[11px] font-medium text-[#52525B] dark:text-[#A1A1AA]"
                          }
                        >
                          保存
                        </Text>
                      </View>
                    </View>

                    <Input
                      multiline
                      class="flex-1 p-3 rounded-xl bg-[#FAFAFA] dark:bg-[#18181B] border border-black/[0.08] dark:border-white/[0.08] text-[13px] leading-relaxed text-[#09090B] dark:text-[#FAFAFA]"
                      placeholder="记录关键信号 K、入场逻辑、止损与盈亏比…"
                      value={noteDraft()}
                      onChange={(e) => {
                        noteDraft.set(e.value);
                        noteDirty.set(true);
                      }}
                      onBlur={() => {
                        if (noteDirty()) saveNote();
                      }}
                    />

                    {() => {
                      const info = pageInfo();
                      if (!info) return null;
                      return (
                        <View class="pt-1 gap-0.5">
                          <Text
                            class="text-[11px] text-[#71717A] dark:text-[#A1A1AA]"
                            style={{ numberOfLines: 1 }}
                          >
                            {info.file_name}
                          </Text>
                        </View>
                      );
                    }}
                  </View>
                );
              }

              if (tab === "annotations") {
                return (
                  <View class="flex-1 flex-col px-4 pt-2 pb-4 gap-3 min-w-0">
                    <View class="flex-row items-center justify-between">
                      <Text
                        class="text-[11px] text-[#71717A] dark:text-[#A1A1AA]"
                        style={{ fontVariant: ["tabular-nums"] }}
                      >
                        {`共 ${annotations().length} 条画布标注`}
                      </Text>
                      {() =>
                        annotations().length > 0 ? (
                          <View
                            role="button"
                            onPress={() => clearPageAnnotations()}
                            class="px-2 py-0.5 rounded-md hover:bg-[#DC2626]/[0.08]"
                          >
                            <Text class="text-[11px] text-[#DC2626]">清空本页</Text>
                          </View>
                        ) : null
                      }
                    </View>

                    {() =>
                      annotations().length === 0 ? (
                        <View class="flex-1 items-center justify-center px-4 gap-1.5">
                          <Text class="text-[12px] font-medium text-[#52525B] dark:text-[#A1A1AA]">
                            本页暂无画布标注
                          </Text>
                          <Text class="text-[11px] text-[#71717A] text-center leading-relaxed">
                            点击底部工具栏或按数字键 2–7 切换画笔、高亮、框选、箭头、趋势线与文字
                          </Text>
                        </View>
                      ) : (
                        <Scroll class="flex-1">
                          <View class="gap-1.5">
                            {annotations().map((ann, idx) => (
                              <View class="flex-row items-center justify-between gap-2 px-3 py-2 rounded-lg bg-[#FAFAFA] dark:bg-[#18181B] border border-black/[0.05] dark:border-white/[0.06]">
                                <View class="flex-1 flex-row items-center gap-2.5 min-w-0">
                                  <View
                                    class="w-2.5 h-2.5 rounded-full shrink-0"
                                    style={{ backgroundColor: ann.color }}
                                  />
                                  <Text
                                    class="flex-1 min-w-0 text-[12px] text-[#09090B] dark:text-[#FAFAFA]"
                                    style={{ fontVariant: ["tabular-nums"], numberOfLines: 1 }}
                                  >
                                    {ann.tool === "text" && ann.payload.text
                                      ? `#${idx + 1}  文字 · ${ann.payload.text}`
                                      : `#${idx + 1}  ${TOOL_LABELS[ann.tool]}`}
                                  </Text>
                                </View>
                                <View
                                  role="button"
                                  tooltip={<Text class="text-[11px]">删除标注</Text>}
                                  onPress={() => deleteAnnotationById(ann.id)}
                                  class="w-6 h-6 rounded-md items-center justify-center hover:bg-black/[0.06] dark:hover:bg-white/[0.08]"
                                >
                                  <VectorIcon name="trash" size={13} color="#71717A" />
                                </View>
                              </View>
                            ))}
                          </View>
                        </Scroll>
                      )
                    }
                  </View>
                );
              }

              // Extracted PDF Caption Text tab
              return (
                <View class="flex-1 flex-col px-4 pt-2 pb-4 gap-3 min-w-0">
                  <View class="flex-row items-center justify-between">
                    <Text class="text-[11px] text-[#71717A] dark:text-[#A1A1AA]">
                      原图提取文本层
                    </Text>
                    <View
                      role="button"
                      onPress={() => copyRawText()}
                      class="h-6 px-2 rounded-md flex-row items-center gap-1 bg-black/[0.05] dark:bg-white/[0.08] hover:bg-black/[0.09] dark:hover:bg-white/[0.12] active:scale-[0.97]"
                    >
                      <VectorIcon
                        name={copiedHint() ? "check" : "copy"}
                        size={12}
                        color={copiedHint() ? "#16A34A" : "#71717A"}
                      />
                      <Text
                        class={
                          copiedHint()
                            ? "text-[11px] font-medium text-[#16A34A]"
                            : "text-[11px] text-[#52525B] dark:text-[#A1A1AA]"
                        }
                      >
                        {copiedHint() ? "已复制" : "复制"}
                      </Text>
                    </View>
                  </View>

                  <Scroll class="flex-1">
                    <View selectable class="p-3 rounded-xl bg-[#FAFAFA] dark:bg-[#18181B] border border-black/[0.06] dark:border-white/[0.06]">
                      <Text class="text-[12px] leading-relaxed text-[#3F3F46] dark:text-[#D4D4D8]">
                        {() => pageInfo()?.raw_text || "当前页无提取文本"}
                      </Text>
                    </View>
                  </Scroll>
                </View>
              );
            }}
          </View>
        ) : null
      }

      {/* ================= FLOATING ⌘K COMMAND SEARCH PALETTE ================= */}
      {() =>
        paletteOpen() ? (
          <Overlay
            class="inset-0 items-center bg-black/25 dark:bg-black/50"
            style={{ paddingTop: 76 }}
            onPressOutside={() => paletteOpen.set(false)}
            onCancel={() => paletteOpen.set(false)}
          >
            <View
              class="w-[580px] max-w-[90%] rounded-2xl overflow-hidden bg-white dark:bg-[#18181B] border border-black/[0.10] dark:border-white/[0.12]"
              style={{
                boxShadow: "0 20px 60px rgba(0,0,0,0.22), 0 2px 8px rgba(0,0,0,0.08)",
              }}
            >
              {/* Search Header */}
              <View class="h-13 px-4 flex-row items-center gap-3 border-b border-black/[0.08] dark:border-white/[0.08]">
                <VectorIcon name="search" size={16} color="#71717A" />
                <Input
                  ref={(r) => {
                    paletteInputRef = r;
                  }}
                  autoFocus
                  class="flex-1 min-w-0 h-12 text-[14px] text-[#09090B] dark:text-[#FAFAFA] bg-transparent"
                  placeholder="快速检索 K 线形态、Al Brooks 术语或白话描述…"
                  value={paletteQuery()}
                  submitBehavior="submit"
                  onChange={(e) => schedulePaletteSearch(e.value)}
                  onSubmit={() => {
                    const list = paletteResults();
                    if (list.length > 0) {
                      const target = list[Math.min(paletteIndex(), list.length - 1)];
                      selectPaletteResult(target);
                    } else if (paletteQuery().trim()) {
                      runPaletteSearch(paletteQuery(), mode());
                    }
                  }}
                />
                <View
                  role="button"
                  onPress={() => toggleSearchMode()}
                  class={
                    stats()?.semantic_ready && mode() === "hybrid"
                      ? "px-2 py-0.5 rounded-md bg-[#2563EB]/[0.10] dark:bg-[#2563EB]/[0.24]"
                      : "px-2 py-0.5 rounded-md bg-black/[0.05] dark:bg-white/[0.08]"
                  }
                >
                  <Text
                    class={
                      stats()?.semantic_ready && mode() === "hybrid"
                        ? "text-[11px] font-medium text-[#2563EB] dark:text-[#93C5FD]"
                        : "text-[11px] text-[#71717A] dark:text-[#A1A1AA]"
                    }
                  >
                    {() =>
                      stats()?.semantic_ready
                        ? mode() === "hybrid"
                          ? "混合语义"
                          : "纯全文"
                        : "FTS5"
                    }
                  </Text>
                </View>
                <View class="px-1.5 py-0.5 rounded bg-black/[0.05] dark:bg-white/[0.08]">
                  <Text class="text-[10px] text-[#71717A]">ESC</Text>
                </View>
              </View>

              {/* Results or Quick Suggestions */}
              {() => {
                const q = paletteQuery().trim();
                const list = paletteResults();
                if (!q) {
                  return (
                    <View class="p-4 gap-3">
                      <Text class="text-[11px] font-medium text-[#71717A]">常用价格行为检索</Text>
                      <View class="flex-row flex-wrap gap-2">
                        {QUICK_TERMS.map((term) => (
                          <View
                            role="button"
                            onPress={() => {
                              paletteQuery.set(term);
                              runPaletteSearch(term, mode());
                            }}
                            class="px-3 py-1.5 rounded-lg bg-[#F4F4F5] dark:bg-[#27272A] hover:bg-[#E4E4E7] dark:hover:bg-[#3F3F46]"
                          >
                            <Text class="text-[12px] text-[#09090B] dark:text-[#FAFAFA]">
                              {term}
                            </Text>
                          </View>
                        ))}
                      </View>
                    </View>
                  );
                }

                if (paletteLoading()) {
                  return (
                    <View class="py-10 items-center justify-center">
                      <Text class="text-[12px] text-[#71717A]">正在检索 8,659 页图表…</Text>
                    </View>
                  );
                }

                if (list.length === 0) {
                  return (
                    <View class="py-10 items-center justify-center gap-1">
                      <Text class="text-[13px] font-medium text-[#52525B] dark:text-[#A1A1AA]">
                        未找到与 “{q}” 相关的图页
                      </Text>
                      <Text class="text-[11px] text-[#71717A]">
                        可尝试更短的关键词或切换语义模式
                      </Text>
                    </View>
                  );
                }

                return (
                  <Scroll class="max-h-[360px]">
                    <View class="p-2 gap-0.5">
                      {list.map((item, idx) => {
                        const highlighted = () => paletteIndex() === idx;
                        return (
                          <View
                            role="button"
                            onPress={() => selectPaletteResult(item)}
                            class={
                              highlighted()
                                ? "px-3 py-2.5 rounded-xl bg-[#2563EB]/[0.10] dark:bg-[#2563EB]/[0.22]"
                                : "px-3 py-2.5 rounded-xl hover:bg-black/[0.04] dark:hover:bg-white/[0.05]"
                            }
                          >
                            <View class="flex-row items-center justify-between gap-3">
                              <Text
                                class={
                                  highlighted()
                                    ? "flex-1 min-w-0 text-[13px] font-medium text-[#1D4ED8] dark:text-[#93C5FD]"
                                    : "flex-1 min-w-0 text-[13px] font-medium text-[#09090B] dark:text-[#FAFAFA]"
                                }
                                style={{ numberOfLines: 1 }}
                              >
                                {item.page_title || item.section_title}
                              </Text>
                              <View class="flex-row items-center gap-1.5 shrink-0">
                                <MatchBadge
                                  matchType={item.match_type}
                                  semanticScore={item.semantic_score}
                                />
                                <Text
                                  class="text-[11px] text-[#71717A]"
                                  style={{ fontVariant: ["tabular-nums"] }}
                                >
                                  {`P.${item.book_page}`}
                                </Text>
                              </View>
                            </View>
                            <Text
                              class="mt-0.5 text-[11px] text-[#71717A] dark:text-[#A1A1AA]"
                              style={{ numberOfLines: 1 }}
                            >
                              {item.page_title && item.page_title !== item.section_title
                                ? `${item.section_title}${item.snippet ? ` · ${item.snippet}` : ""}`
                                : item.snippet}
                            </Text>
                          </View>
                        );
                      })}
                    </View>
                  </Scroll>
                );
              }}

              {/* Subtle Shortcut Footer */}
              <View class="h-9 px-4 flex-row items-center justify-between border-t border-black/[0.06] dark:border-white/[0.06] bg-[#FAFAFA] dark:bg-[#111113]">
                <Text class="text-[11px] text-[#71717A]">
                  ↑↓ 选择 · ↵ 跳转 · ESC 关闭
                </Text>
                <Text
                  class="text-[11px] text-[#71717A]"
                  style={{ fontVariant: ["tabular-nums"] }}
                >
                  {() =>
                    paletteQuery().trim().length > 0 && !paletteLoading()
                      ? `${paletteResults().length} 条命中 · ${paletteSemanticUsed() ? "混合语义" : "纯字面"} · ${paletteElapsedMs()} ms`
                      : "←→ / ↑↓ 翻页 · ⌘G 专题 · ⌘B 收藏 · ⌘I 检视"
                  }
                </Text>
              </View>
            </View>
          </Overlay>
        ) : null
      }

      {/* ================= WIDE-SCREEN SIDE-BY-SIDE TOPIC GUIDE (⌘G) ================= */}
      {() =>
        topicsOpen() ? (
          <Overlay
            class="inset-0 items-center justify-center bg-black/25 dark:bg-black/55"
            onPressOutside={() => topicsOpen.set(false)}
            onCancel={() => topicsOpen.set(false)}
          >
            <View
              class="w-[980px] max-w-[92%] h-[82%] max-h-[760px] rounded-2xl overflow-hidden flex-col bg-white dark:bg-[#141417] border border-black/[0.10] dark:border-white/[0.12]"
              style={{
                boxShadow: "0 24px 64px rgba(0,0,0,0.22), 0 2px 8px rgba(0,0,0,0.08)",
              }}
            >
              {/* Colinear Header Bar (h-12) */}
              <View class="h-12 px-4 shrink-0 flex-row items-center justify-between gap-3 border-b border-black/[0.08] dark:border-white/[0.08]">
                <View class="flex-row items-center gap-2.5 min-w-0">
                  <VectorIcon name="bookOpen" size={15} color="#2563EB" />
                  <Text class="text-[13px] font-semibold tracking-tight text-[#09090B] dark:text-[#FAFAFA]">
                    专题导览
                  </Text>
                  <Text
                    class="text-[11px] text-[#71717A] dark:text-[#A1A1AA]"
                    style={{ fontVariant: ["tabular-nums"] }}
                  >
                    {() => {
                      const td = topicsData();
                      return td
                        ? `原书第 3–12 页 · ${td.total_categories} 类 · ${td.total_pairs} 组多空对照`
                        : "加载专题目录…";
                    }}
                  </Text>
                </View>

                <View class="flex-row items-center gap-2 shrink-0">
                  <View class="w-[220px] h-7 px-2.5 flex-row items-center gap-1.5 rounded-lg bg-[#F4F4F5] dark:bg-[#1E1E22] border border-black/[0.07] dark:border-white/[0.08]">
                    <VectorIcon name="search" size={12} color="#71717A" />
                    <Input
                      ref={(r) => {
                        topicInputRef = r;
                      }}
                      class="flex-1 min-w-0 h-7 text-[12px] text-[#09090B] dark:text-[#FAFAFA] bg-transparent"
                      placeholder="筛选专题或形态…"
                      value={topicFilter()}
                      onChange={(e) => topicFilter.set(e.value)}
                    />
                    {() =>
                      topicFilter().length > 0 ? (
                        <View
                          role="button"
                          onPress={() => topicFilter.set("")}
                          class="w-4 h-4 rounded-full items-center justify-center hover:bg-black/[0.08] dark:hover:bg-white/[0.12]"
                        >
                          <VectorIcon name="x" size={10} color="#71717A" />
                        </View>
                      ) : null
                    }
                  </View>

                  <View class="px-1.5 py-0.5 rounded bg-black/[0.05] dark:bg-white/[0.08]">
                    <Text class="text-[10px] text-[#71717A]">ESC</Text>
                  </View>

                  <View
                    role="button"
                    tooltip={<Text class="text-[11px]">关闭专题导览 (ESC)</Text>}
                    onPress={() => topicsOpen.set(false)}
                    class="w-7 h-7 rounded-md items-center justify-center hover:bg-black/[0.05] dark:hover:bg-white/[0.08]"
                  >
                    <VectorIcon name="x" size={14} color="#71717A" />
                  </View>
                </View>
              </View>

              {/* Two-Pane Body: Left Category Rail + Right Paired Comparison Table */}
              {() => {
                const td = topicsData();
                if (!td || td.categories.length === 0) {
                  return (
                    <View class="flex-1 items-center justify-center">
                      <Text class="text-[12px] text-[#71717A]">正在加载专题分类数据…</Text>
                    </View>
                  );
                }

                const q = topicFilter().trim().toLowerCase();
                const isFiltering = q.length > 0;

                const renderEntryCell = (entry: TopicEntry | null) => {
                  if (!entry) {
                    return <View class="flex-1 min-w-0 px-4 py-2.5" />;
                  }
                  const clickable = Boolean(entry.file_name && entry.file_page);
                  const isCurrent =
                    clickable &&
                    selectedFile() === entry.file_name &&
                    selectedPage() === entry.file_page;
                  return (
                    <View
                      role={clickable ? "button" : undefined}
                      onPress={() => selectTopicEntry(entry)}
                      class={
                        isCurrent
                          ? "flex-1 min-w-0 px-4 py-2.5 flex-row items-center justify-between gap-2.5 bg-[#2563EB]/[0.08] dark:bg-[#2563EB]/[0.18]"
                          : clickable
                            ? "flex-1 min-w-0 px-4 py-2.5 flex-row items-center justify-between gap-2.5 hover:bg-black/[0.03] dark:hover:bg-white/[0.04] active:bg-black/[0.05] dark:active:bg-white/[0.07]"
                            : "flex-1 min-w-0 px-4 py-2.5 flex-row items-center justify-between gap-2.5 opacity-50"
                      }
                    >
                      <Text
                        class={
                          isCurrent
                            ? "flex-1 min-w-0 text-[12.5px] font-medium leading-snug text-[#1D4ED8] dark:text-[#93C5FD]"
                            : "flex-1 min-w-0 text-[12.5px] leading-snug text-[#09090B] dark:text-[#FAFAFA]"
                        }
                        style={{ numberOfLines: 2 }}
                      >
                        {entry.label}
                      </Text>
                      <View class="flex-row items-center gap-1.5 shrink-0">
                        {entry.bookmarked ? (
                          <VectorIcon name="bookmark" size={11} filled color="#2563EB" />
                        ) : null}
                        {entry.annotated ? (
                          <VectorIcon name="pen" size={11} color="#71717A" />
                        ) : null}
                        {entry.book_page ? (
                          <Text
                            class={
                              isCurrent
                                ? "text-[11px] font-medium text-[#2563EB] dark:text-[#93C5FD]"
                                : "text-[11px] text-[#71717A] dark:text-[#A1A1AA]"
                            }
                            style={{ fontVariant: ["tabular-nums"] }}
                          >
                            {`P.${entry.book_page}`}
                          </Text>
                        ) : null}
                      </View>
                    </View>
                  );
                };

                const activeCat =
                  td.categories.find((c) => c.id === selectedTopicId()) || td.categories[0];

                const filteredGroups = isFiltering
                  ? td.categories
                      .map((cat) => {
                        const catMatches = cat.name.toLowerCase().includes(q);
                        const pairs = catMatches
                          ? cat.pairs
                          : cat.pairs.filter(
                              (p) =>
                                (p.left && p.left.label.toLowerCase().includes(q)) ||
                                (p.right && p.right.label.toLowerCase().includes(q))
                            );
                        return { cat, pairs };
                      })
                      .filter((g) => g.pairs.length > 0)
                  : [];

                const pageRangeLabel = (pages: number[]) => {
                  if (!pages || pages.length === 0) return "";
                  if (pages.length === 1) return `原书 P.${pages[0]}`;
                  return `原书 P.${pages[0]}–${pages[pages.length - 1]}`;
                };

                return (
                  <View class="flex-1 min-h-0 flex-row overflow-hidden">
                    {/* Left Category Rail */}
                    <View class="w-[216px] shrink-0 flex-col border-r border-black/[0.08] dark:border-white/[0.08] bg-[#F8F8F9] dark:bg-[#111113]">
                      <Scroll class="flex-1">
                        <View class="p-2 gap-0.5">
                          {td.categories.map((cat) => {
                            const isSelected = !isFiltering && activeCat.id === cat.id;
                            const hasStudy = cat.bookmarked_count > 0 || cat.annotated_count > 0;
                            return (
                              <View
                                role="button"
                                onPress={() => {
                                  if (isFiltering) topicFilter.set("");
                                  selectedTopicId.set(cat.id);
                                }}
                                class={
                                  isSelected
                                    ? "px-2.5 py-2 rounded-lg flex-row items-center justify-between gap-2 bg-[#2563EB]/[0.10] dark:bg-[#2563EB]/[0.20]"
                                    : "px-2.5 py-2 rounded-lg flex-row items-center justify-between gap-2 hover:bg-black/[0.04] dark:hover:bg-white/[0.05]"
                                }
                              >
                                <Text
                                  class={
                                    isSelected
                                      ? "flex-1 min-w-0 text-[12px] font-medium text-[#1D4ED8] dark:text-[#93C5FD]"
                                      : "flex-1 min-w-0 text-[12px] text-[#09090B] dark:text-[#FAFAFA]"
                                  }
                                  style={{ numberOfLines: 1 }}
                                >
                                  {cat.name}
                                </Text>
                                <View class="flex-row items-center gap-1.5 shrink-0">
                                  {hasStudy ? (
                                    <View class="w-1.5 h-1.5 rounded-full bg-[#2563EB]" />
                                  ) : null}
                                  <Text
                                    class="text-[11px] text-[#71717A] dark:text-[#A1A1AA]"
                                    style={{ fontVariant: ["tabular-nums"] }}
                                  >
                                    {String(cat.pair_count)}
                                  </Text>
                                </View>
                              </View>
                            );
                          })}
                        </View>
                      </Scroll>
                    </View>

                    {/* Right Paired Comparison Pane */}
                    <View class="flex-1 min-w-0 flex-col overflow-hidden bg-white dark:bg-[#141417]">
                      {isFiltering ? (
                        filteredGroups.length === 0 ? (
                          <View class="flex-1 items-center justify-center gap-1">
                            <Text class="text-[13px] font-medium text-[#52525B] dark:text-[#A1A1AA]">
                              未找到与 “{topicFilter().trim()}” 匹配的专题或形态
                            </Text>
                            <Text class="text-[11px] text-[#71717A]">
                              可清空筛选或按 ⌘K 进行全书图注检索
                            </Text>
                          </View>
                        ) : (
                          <Scroll class="flex-1">
                            <View class="pb-4">
                              {filteredGroups.map((group) => (
                                <View>
                                  <View class="h-9 px-4 flex-row items-center justify-between border-b border-black/[0.06] dark:border-white/[0.06] bg-[#FAFAFA] dark:bg-[#111113]">
                                    <Text class="text-[12px] font-semibold text-[#09090B] dark:text-[#FAFAFA]">
                                      {group.cat.name}
                                    </Text>
                                    <Text
                                      class="text-[11px] text-[#71717A] dark:text-[#A1A1AA]"
                                      style={{ fontVariant: ["tabular-nums"] }}
                                    >
                                      {`${pageRangeLabel(group.cat.source_pages)} · ${group.pairs.length} 组`}
                                    </Text>
                                  </View>
                                  {group.pairs.map((pair) => (
                                    <View class="flex-row items-stretch border-b border-black/[0.05] dark:border-white/[0.05]">
                                      {renderEntryCell(pair.left)}
                                      <View class="w-[1px] bg-black/[0.06] dark:bg-white/[0.06]" />
                                      {renderEntryCell(pair.right)}
                                    </View>
                                  ))}
                                </View>
                              ))}
                            </View>
                          </Scroll>
                        )
                      ) : (
                        <View class="flex-1 min-h-0 flex-col">
                          {/* Active Category Header */}
                          <View class="h-11 px-4 shrink-0 flex-row items-center justify-between border-b border-black/[0.06] dark:border-white/[0.06]">
                            <View class="flex-row items-center gap-2.5 min-w-0">
                              <Text
                                class="text-[14px] font-semibold tracking-tight text-[#09090B] dark:text-[#FAFAFA]"
                                style={{ numberOfLines: 1 }}
                              >
                                {activeCat.name}
                              </Text>
                              <View class="px-1.5 py-0.5 rounded bg-black/[0.04] dark:bg-white/[0.07]">
                                <Text
                                  class="text-[10px] text-[#71717A] dark:text-[#A1A1AA]"
                                  style={{ fontVariant: ["tabular-nums"] }}
                                >
                                  {pageRangeLabel(activeCat.source_pages)}
                                </Text>
                              </View>
                            </View>
                            <Text
                              class="text-[11px] text-[#71717A] dark:text-[#A1A1AA] shrink-0"
                              style={{ fontVariant: ["tabular-nums"] }}
                            >
                              {`${activeCat.pair_count} 组对照${activeCat.bookmarked_count > 0 ? ` · ${activeCat.bookmarked_count} 收藏` : ""}${activeCat.annotated_count > 0 ? ` · ${activeCat.annotated_count} 标注` : ""}`}
                            </Text>
                          </View>

                          {/* Paired Column Headers */}
                          <View class="h-8 shrink-0 flex-row items-center border-b border-black/[0.06] dark:border-white/[0.06] bg-[#FAFAFA] dark:bg-[#111113]">
                            <View class="flex-1 px-4">
                              <Text class="text-[11px] font-medium text-[#71717A] dark:text-[#A1A1AA]">
                                左列 · 多头 / 看涨形态
                              </Text>
                            </View>
                            <View class="w-[1px] h-3.5 bg-black/[0.08] dark:bg-white/[0.08]" />
                            <View class="flex-1 px-4">
                              <Text class="text-[11px] font-medium text-[#71717A] dark:text-[#A1A1AA]">
                                右列 · 空头 / 看跌形态
                              </Text>
                            </View>
                          </View>

                          {/* Paired Rows */}
                          <Scroll class="flex-1">
                            <View class="pb-3">
                              {activeCat.pairs.map((pair) => (
                                <View class="flex-row items-stretch border-b border-black/[0.05] dark:border-white/[0.05]">
                                  {renderEntryCell(pair.left)}
                                  <View class="w-[1px] bg-black/[0.06] dark:bg-white/[0.06]" />
                                  {renderEntryCell(pair.right)}
                                </View>
                              ))}
                            </View>
                          </Scroll>
                        </View>
                      )}
                    </View>
                  </View>
                );
              }}

              {/* Quiet Footer Status Strip */}
              <View class="h-9 px-4 shrink-0 flex-row items-center justify-between border-t border-black/[0.06] dark:border-white/[0.06] bg-[#FAFAFA] dark:bg-[#111113]">
                <Text
                  class="text-[11px] text-[#71717A] dark:text-[#A1A1AA]"
                  style={{ fontVariant: ["tabular-nums"] }}
                >
                  {() => {
                    const td = topicsData();
                    if (!td) return "";
                    return `已收录 ${td.matched_items} 项形态 · 已收藏 ${td.bookmarked_items} · 已标注 ${td.annotated_items}`;
                  }}
                </Text>
                <Text class="text-[11px] text-[#71717A] dark:text-[#A1A1AA]">
                  点击任意形态直达图页 · ⌘G 打开/关闭 · ESC 关闭
                </Text>
              </View>
            </View>
          </Overlay>
        ) : null
      }
    </View>
  );
}

function App() {
  return (
    <Window
      id="main"
      title="BPA 图表百科"
      defaultSize={{ width: 1380, height: 860 }}
      minSize={{ width: 960, height: 640 }}
      defaultPosition="center"
      restoreBounds
      titleBar={{ style: "hidden", height: 48 }}
    >
      <MainWorkspace />
    </Window>
  );
}

mount(App);
