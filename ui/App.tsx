import { Canvas, effect, Image, keymap, List, mount, Scroll, signal, Text, View } from "nsh";
import type { InputRef } from "nsh";
import { Input } from "nsh/base";

const API_BASE = "http://localhost:8765";

type ToolKind = "view" | "pen" | "highlighter" | "rect" | "arrow" | "line";
type LeftTab = "search" | "sections" | "bookmarks" | "annotated";

interface SearchResult {
  id: number;
  file_name: string;
  file_page: number;
  book_page: number;
  section_title: string;
  snippet: string;
  score: number;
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

const TOOLS: { id: ToolKind; label: string }[] = [
  { id: "view", label: "浏览" },
  { id: "pen", label: "画笔" },
  { id: "highlighter", label: "高亮" },
  { id: "rect", label: "框选" },
  { id: "arrow", label: "箭头" },
  { id: "line", label: "趋势线" },
];

const INK_COLORS = [
  { hex: "#DC2626", name: "红" },
  { hex: "#2563EB", name: "蓝" },
  { hex: "#16A34A", name: "绿" },
  { hex: "#D97706", name: "琥珀" },
];

const TOOL_LABELS: Record<ToolKind, string> = {
  view: "浏览",
  pen: "画笔",
  highlighter: "高亮",
  rect: "矩形框",
  arrow: "箭头",
  line: "趋势线",
};

const QUICK_TERMS = ["楔形底", "扩张三角形", "MTR", "H2 牛旗"];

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
    cx.lineTo(x2 - headLen * Math.cos(angle - Math.PI / 6), y2 - headLen * Math.sin(angle - Math.PI / 6));
    cx.lineTo(x2 - headLen * Math.cos(angle + Math.PI / 6), y2 - headLen * Math.sin(angle + Math.PI / 6));
    cx.closePath();
    cx.fill();
  }
  cx.restore();
}

function App() {
  // Layout visibility
  const showSidebar = signal(true);
  const showInspector = signal(true);
  const leftTab = signal<LeftTab>("search");

  // Search & catalog state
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
  const errorMsg = signal<string | null>(null);

  // Active page state
  const selectedFile = signal<string | null>(null);
  const selectedPage = signal<number>(1);
  const pageInfo = signal<PageInfo | null>(null);
  const annotations = signal<AnnotationItem[]>([]);
  const bookmarked = signal(false);
  const noteDraft = signal("");
  const noteSavedHint = signal<string | null>(null);

  // Annotation toolbar & canvas state
  const activeTool = signal<ToolKind>("view");
  const activeColor = signal<string>(INK_COLORS[0].hex);
  const canvasSize = signal<{ width: number; height: number }>({ width: 1, height: 1 });
  const draftAnn = signal<{
    tool: ToolKind;
    color: string;
    stroke_width: number;
    payload: AnnotationPayload;
  } | null>(null);

  let searchInputRef: InputRef | null = null;
  let searchTimer: ReturnType<typeof setTimeout> | null = null;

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
      const [sRes, secRes] = await Promise.all([
        fetch(`${API_BASE}/api/stats`),
        fetch(`${API_BASE}/api/sections?limit=600`),
      ]);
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
      errorMsg.set("未连接到本地检索服务（请先运行 python3 server/app.py）");
    }
  }

  async function runSearch(q: string, searchMode: "fts" | "hybrid") {
    const trimmed = q.trim();
    if (!trimmed) {
      results.set([]);
      elapsedMs.set(0);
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
      };
      results.set(data.results || []);
      elapsedMs.set(data.elapsed_ms || 0);
      errorMsg.set(null);
      if (data.results && data.results.length > 0) {
        openPage(data.results[0].file_name, data.results[0].file_page);
      }
    } catch {
      errorMsg.set("检索请求失败，请确认本地服务已启动");
    } finally {
      loading.set(false);
    }
  }

  async function openPage(fileName: string, filePage: number) {
    selectedFile.set(fileName);
    selectedPage.set(filePage);
    draftAnn.set(null);
    noteSavedHint.set(null);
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
        noteSavedHint.set("已保存");
        refreshUserLists();
        setTimeout(() => noteSavedHint.set(null), 1500);
      }
    } catch {
      noteSavedHint.set("保存失败");
    }
  }

  function scheduleSearch(val: string) {
    query.set(val);
    if (leftTab() !== "search") leftTab.set("search");
    if (searchTimer) clearTimeout(searchTimer);
    searchTimer = setTimeout(() => {
      runSearch(val, mode());
    }, 180);
  }

  function getFilteredSections(): SectionItem[] {
    const q = sectionFilter().trim().toLowerCase();
    const all = sections();
    if (!q) return all;
    return all.filter((s) => s.section_title.toLowerCase().includes(q));
  }

  // Register desktop keyboard shortcuts
  keymap.bind({
    "mod+k": () => {
      showSidebar.set(true);
      leftTab.set("search");
      searchInputRef?.focus();
    },
    "mod+z": () => undoLastAnnotation(),
    "mod+b": () => toggleBookmark(),
    "mod+\\": () => showSidebar.update((v) => !v),
    "mod+i": () => showInspector.update((v) => !v),
    escape: () => {
      activeTool.set("view");
      draftAnn.set(null);
    },
  });

  effect(() => {
    loadInitial();
  });

  return (
    <View class="flex-1 flex-row bg-[#FAFAFA] dark:bg-[#09090B]">
      {/* ================= LEFT SIDEBAR (Search / Catalog / Bookmarks / Annotated) ================= */}
      {() =>
        showSidebar() ? (
          <View class="w-[316px] flex-col border-r border-black/[0.08] dark:border-white/[0.08] bg-white dark:bg-[#111113]">
            {/* Colinear Top Bar (h-12) */}
            <View class="h-12 px-4 flex-row items-center justify-between border-b border-black/[0.08] dark:border-white/[0.08]">
              <Text class="text-[14px] font-semibold tracking-tight text-[#09090B] dark:text-[#FAFAFA]">
                BPA 图表百科
              </Text>
              <Text class="text-[11px] text-[#71717A] dark:text-[#A1A1AA]">
                {() => {
                  const s = stats();
                  return s ? `${s.total_pages} 页` : "连接中";
                }}
              </Text>
            </View>

            {/* 4-Tab Segmented Switcher (Concentric Radius: rounded-lg p-1 -> rounded-md) */}
            <View class="px-3 pt-3 pb-2">
              <View class="flex-row p-1 rounded-lg bg-[#F4F4F5] dark:bg-[#18181B]">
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
                        ? "flex-1 h-7 rounded-md items-center justify-center bg-white dark:bg-[#27272A]"
                        : "flex-1 h-7 rounded-md items-center justify-center"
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

            {/* Tab-specific search/filter header */}
            {() =>
              leftTab() === "search" ? (
                <View class="px-3 pb-3 gap-2 border-b border-black/[0.06] dark:border-white/[0.06]">
                  <View class="flex-row items-center gap-1.5">
                    <Input
                      ref={(r) => {
                        searchInputRef = r;
                      }}
                      class="flex-1 h-9 px-3 rounded-lg bg-[#F4F4F5] dark:bg-[#18181B] border border-black/[0.08] dark:border-white/[0.08] text-[13px] text-[#09090B] dark:text-[#FAFAFA]"
                      placeholder="搜索形态、术语或白话描述 (⌘K)"
                      value={query()}
                      submitBehavior="submit"
                      onChange={(e) => scheduleSearch(e.value)}
                      onSubmit={(e) => runSearch(e.text, mode())}
                    />
                    {() =>
                      query().length > 0 ? (
                        <View
                          role="button"
                          onPress={() => {
                            query.set("");
                            results.set([]);
                            elapsedMs.set(0);
                          }}
                          class="h-9 px-2.5 rounded-lg items-center justify-center bg-[#F4F4F5] dark:bg-[#18181B]"
                        >
                          <Text class="text-[12px] text-[#71717A]">清除</Text>
                        </View>
                      ) : null
                    }
                  </View>

                  <View class="flex-row items-center gap-1.5 flex-wrap">
                    {QUICK_TERMS.map((term) => (
                      <View
                        role="button"
                        onPress={() => {
                          query.set(term);
                          runSearch(term, mode());
                        }}
                        class="px-2 py-1 rounded-md bg-[#F4F4F5] dark:bg-[#18181B]"
                      >
                        <Text class="text-[11px] text-[#52525B] dark:text-[#A1A1AA]">{term}</Text>
                      </View>
                    ))}
                  </View>

                  <View class="flex-row items-center justify-between pt-0.5">
                    <Text class="text-[11px] text-[#71717A] dark:text-[#A1A1AA]">
                      {() => {
                        if (errorMsg()) return errorMsg()!;
                        if (loading()) return "检索中...";
                        if (query().trim().length > 0) {
                          return `${results().length} 条命中 · ${elapsedMs()} ms`;
                        }
                        return "支持组合词与语义检索";
                      }}
                    </Text>
                    <View
                      role="button"
                      onPress={() => {
                        const s = stats();
                        if (!s?.semantic_ready) return;
                        const next = mode() === "hybrid" ? "fts" : "hybrid";
                        mode.set(next);
                        if (query().trim()) runSearch(query(), next);
                      }}
                      class={
                        stats()?.semantic_ready && mode() === "hybrid"
                          ? "px-2 py-0.5 rounded bg-[#EFF6FF] dark:bg-[#1E3A8A]/40"
                          : "px-2 py-0.5 rounded bg-[#F4F4F5] dark:bg-[#18181B]"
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
                            : "FTS5 全文"
                        }
                      </Text>
                    </View>
                  </View>
                </View>
              ) : leftTab() === "sections" ? (
                <View class="px-3 pb-3 border-b border-black/[0.06] dark:border-white/[0.06]">
                  <Input
                    class="h-9 px-3 rounded-lg bg-[#F4F4F5] dark:bg-[#18181B] border border-black/[0.08] dark:border-white/[0.08] text-[13px] text-[#09090B] dark:text-[#FAFAFA]"
                    placeholder="筛选 585 个小节标题..."
                    value={sectionFilter()}
                    onChange={(e) => sectionFilter.set(e.value)}
                  />
                </View>
              ) : null
            }

            {/* Tab Lists */}
            {() => {
              const tab = leftTab();
              if (tab === "search") {
                return (
                  <List
                    class="flex-1"
                    each={results()}
                    keyExtractor={(item) => String(item.id)}
                    empty={
                      <View class="p-8 items-center justify-center gap-1.5">
                        <Text class="text-[13px] font-medium text-[#52525B] dark:text-[#A1A1AA]">
                          {query().trim() ? "未找到匹配图注" : "输入关键词开始检索"}
                        </Text>
                        <Text class="text-[11px] text-[#71717A]">
                          {query().trim() ? "尝试缩短关键词或切换语义模式" : "例如：双底牛旗、衰竭缺口、4-8个跳动点"}
                        </Text>
                      </View>
                    }
                  >
                    {(item) => (
                      <View
                        role="button"
                        onPress={() => openPage(item().file_name, item().file_page)}
                        class={
                          selectedFile() === item().file_name && selectedPage() === item().file_page
                            ? "px-4 py-3 border-b border-black/[0.05] dark:border-white/[0.05] bg-[#EFF6FF] dark:bg-[#1E293B]"
                            : "px-4 py-3 border-b border-black/[0.05] dark:border-white/[0.05]"
                        }
                      >
                        <View class="flex-row items-center justify-between gap-2">
                          <Text
                            class={
                              selectedFile() === item().file_name && selectedPage() === item().file_page
                                ? "flex-1 text-[13px] font-medium text-[#1D4ED8] dark:text-[#93C5FD]"
                                : "flex-1 text-[13px] font-medium text-[#09090B] dark:text-[#FAFAFA]"
                            }
                          >
                            {item().section_title}
                          </Text>
                          <Text class="text-[11px] text-[#71717A] dark:text-[#A1A1AA]">
                            {`P.${item().book_page}`}
                          </Text>
                        </View>
                        <Text class="mt-1 text-[12px] leading-relaxed text-[#71717A] dark:text-[#A1A1AA]">
                          {item().snippet}
                        </Text>
                      </View>
                    )}
                  </List>
                );
              }
              if (tab === "sections") {
                return (
                  <List
                    class="flex-1"
                    each={getFilteredSections()}
                    keyExtractor={(item) => String(item.id)}
                  >
                    {(item) => (
                      <View
                        role="button"
                        onPress={() => openPage(item().file_name, item().file_page)}
                        class={
                          selectedFile() === item().file_name && selectedPage() === item().file_page
                            ? "px-4 py-2.5 border-b border-black/[0.05] dark:border-white/[0.05] bg-[#EFF6FF] dark:bg-[#1E293B]"
                            : "px-4 py-2.5 border-b border-black/[0.05] dark:border-white/[0.05]"
                        }
                      >
                        <View class="flex-row items-center justify-between gap-2">
                          <Text class="flex-1 text-[13px] text-[#09090B] dark:text-[#FAFAFA]">
                            {item().section_title}
                          </Text>
                          <Text class="text-[11px] text-[#71717A] dark:text-[#A1A1AA]">
                            {`P.${item().book_page}`}
                          </Text>
                        </View>
                      </View>
                    )}
                  </List>
                );
              }
              if (tab === "bookmarks") {
                return (
                  <List
                    class="flex-1"
                    each={bookmarks()}
                    keyExtractor={(item) => `${item.file_name}:${item.file_page}`}
                    empty={
                      <View class="p-8 items-center justify-center">
                        <Text class="text-[13px] text-[#71717A]">暂无收藏页（按 ⌘B 收藏当前页）</Text>
                      </View>
                    }
                  >
                    {(item) => (
                      <View
                        role="button"
                        onPress={() => openPage(item().file_name, item().file_page)}
                        class={
                          selectedFile() === item().file_name && selectedPage() === item().file_page
                            ? "px-4 py-3 border-b border-black/[0.05] dark:border-white/[0.05] bg-[#EFF6FF] dark:bg-[#1E293B]"
                            : "px-4 py-3 border-b border-black/[0.05] dark:border-white/[0.05]"
                        }
                      >
                        <View class="flex-row items-center justify-between gap-2">
                          <Text class="flex-1 text-[13px] font-medium text-[#09090B] dark:text-[#FAFAFA]">
                            {item().section_title}
                          </Text>
                          <Text class="text-[11px] text-[#71717A]">{`P.${item().book_page}`}</Text>
                        </View>
                        <Text class="mt-0.5 text-[11px] text-[#71717A]">{item().created_at}</Text>
                      </View>
                    )}
                  </List>
                );
              }
              return (
                <List
                  class="flex-1"
                  each={annotatedPages()}
                  keyExtractor={(item) => `${item.file_name}:${item.file_page}`}
                  empty={
                    <View class="p-8 items-center justify-center">
                      <Text class="text-[13px] text-[#71717A]">暂无标注或笔记页</Text>
                    </View>
                  }
                >
                  {(item) => (
                    <View
                      role="button"
                      onPress={() => openPage(item().file_name, item().file_page)}
                      class={
                        selectedFile() === item().file_name && selectedPage() === item().file_page
                          ? "px-4 py-3 border-b border-black/[0.05] dark:border-white/[0.05] bg-[#EFF6FF] dark:bg-[#1E293B]"
                          : "px-4 py-3 border-b border-black/[0.05] dark:border-white/[0.05]"
                      }
                    >
                      <View class="flex-row items-center justify-between gap-2">
                        <Text class="flex-1 text-[13px] font-medium text-[#09090B] dark:text-[#FAFAFA]">
                          {item().section_title || item().file_name}
                        </Text>
                        <Text class="text-[11px] text-[#71717A]">{`P.${item().book_page}`}</Text>
                      </View>
                      <Text class="mt-1 text-[11px] text-[#71717A]">
                        {`${item().ann_count} 条画布标注${item().note_preview ? " · " + item().note_preview : ""}`}
                      </Text>
                    </View>
                  )}
                </List>
              );
            }}
          </View>
        ) : null
      }

      {/* ================= CENTER WORKSPACE (Toolbar + MuPDF Chart + Native Canvas Annotations) ================= */}
      <View class="flex-1 flex-col bg-[#F4F4F5] dark:bg-[#09090B]">
        {/* Colinear Top Bar (h-12) */}
        <View class="h-12 px-3 flex-row items-center justify-between border-b border-black/[0.08] dark:border-white/[0.08] bg-white dark:bg-[#111113]">
          {/* Left: Sidebar Toggle + Section Title */}
          <View class="flex-row items-center gap-2">
            <View
              role="button"
              onPress={() => showSidebar.update((v) => !v)}
              class="h-7 px-2 rounded-md items-center justify-center border border-black/[0.08] dark:border-white/[0.08]"
            >
              <Text class="text-[12px] text-[#52525B] dark:text-[#A1A1AA]">
                {() => (showSidebar() ? "收起侧栏" : "展开侧栏")}
              </Text>
            </View>
          </View>

          {/* Center: PDF Annotation Tool Strip (PDF Expert / Apple Preview style) */}
          <View class="flex-row items-center gap-2">
            <View class="flex-row items-center p-0.5 rounded-lg bg-[#F4F4F5] dark:bg-[#18181B] border border-black/[0.06] dark:border-white/[0.06]">
              {TOOLS.map((t) => (
                <View
                  role="button"
                  onPress={() => activeTool.set(t.id)}
                  class={
                    activeTool() === t.id
                      ? "h-7 px-2.5 rounded-md items-center justify-center bg-white dark:bg-[#27272A]"
                      : "h-7 px-2.5 rounded-md items-center justify-center"
                  }
                >
                  <Text
                    class={
                      activeTool() === t.id
                        ? "text-[12px] font-medium text-[#09090B] dark:text-[#FAFAFA]"
                        : "text-[12px] text-[#71717A] dark:text-[#A1A1AA]"
                    }
                  >
                    {t.label}
                  </Text>
                </View>
              ))}
            </View>

            {/* Ink Colors */}
            <View class="flex-row items-center gap-1.5 px-1">
              {INK_COLORS.map((c) => (
                <View
                  role="button"
                  onPress={() => {
                    activeColor.set(c.hex);
                    if (activeTool() === "view") activeTool.set("pen");
                  }}
                  class={
                    activeColor() === c.hex
                      ? "w-5 h-5 rounded-full items-center justify-center border border-[#09090B] dark:border-[#FAFAFA]"
                      : "w-5 h-5 rounded-full items-center justify-center"
                  }
                >
                  <View class="w-3.5 h-3.5 rounded-full" style={{ backgroundColor: c.hex }} />
                </View>
              ))}
            </View>

            <View
              role="button"
              onPress={() => undoLastAnnotation()}
              class="h-7 px-2 rounded-md items-center justify-center border border-black/[0.08] dark:border-white/[0.08]"
            >
              <Text class="text-[12px] text-[#52525B] dark:text-[#A1A1AA]">撤销</Text>
            </View>
          </View>

          {/* Right: Bookmark + Inspector Toggle */}
          <View class="flex-row items-center gap-2">
            <View
              role="button"
              onPress={() => toggleBookmark()}
              class={
                bookmarked()
                  ? "h-7 px-2.5 rounded-md items-center justify-center bg-[#2563EB]"
                  : "h-7 px-2.5 rounded-md items-center justify-center border border-black/[0.08] dark:border-white/[0.08]"
              }
            >
              <Text
                class={
                  bookmarked()
                    ? "text-[12px] font-medium text-white"
                    : "text-[12px] text-[#09090B] dark:text-[#FAFAFA]"
                }
              >
                {() => (bookmarked() ? "已收藏" : "收藏")}
              </Text>
            </View>
            <View
              role="button"
              onPress={() => showInspector.update((v) => !v)}
              class="h-7 px-2.5 rounded-md items-center justify-center border border-black/[0.08] dark:border-white/[0.08]"
            >
              <Text class="text-[12px] text-[#52525B] dark:text-[#A1A1AA]">
                {() => (showInspector() ? "隐藏检视" : "检视")}
              </Text>
            </View>
          </View>
        </View>

        {/* Main Chart Canvas Viewport */}
        <View class="flex-1 relative">
          <Scroll
            class="flex-1"
            minimumZoomScale={1}
            maximumZoomScale={3}
            scrollEnabled={activeTool() === "view"}
          >
            <View class="flex-1 p-5 items-center justify-center">
              {() => {
                const f = selectedFile();
                const p = selectedPage();
                if (!f) {
                  return (
                    <Text class="text-[13px] text-[#71717A]">
                      选择左侧条目以渲染 K 线图并开始标注
                    </Text>
                  );
                }
                return (
                  <View
                    class="w-full h-full relative rounded-xl overflow-hidden bg-white border border-black/[0.08] dark:border-white/[0.08]"
                    onLayout={(e) => {
                      if (e.bounds.width > 0 && e.bounds.height > 0) {
                        canvasSize.set({ width: e.bounds.width, height: e.bounds.height });
                      }
                    }}
                  >
                    <Image
                      src={buildPageUrl(f, p, 1800)}
                      class="w-full h-full object-contain"
                    />
                    <Canvas
                      class="absolute inset-0 w-full h-full"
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
                  </View>
                );
              }}
            </View>
          </Scroll>

          {/* Bottom Floating Page Navigation Capsule */}
          <View class="absolute bottom-4 left-0 right-0 items-center justify-center">
            <View class="flex-row items-center gap-3 px-3 h-9 rounded-full bg-white/95 dark:bg-[#18181B]/95 border border-black/[0.08] dark:border-white/[0.08]">
              <View
                role="button"
                onPress={() => {
                  const prev = pageInfo()?.prev;
                  if (prev) openPage(prev.file_name, prev.file_page);
                }}
                class="px-2 py-1 rounded-md"
              >
                <Text class="text-[12px] font-medium text-[#09090B] dark:text-[#FAFAFA]">
                  上一页
                </Text>
              </View>
              <Text class="text-[12px] text-[#71717A] dark:text-[#A1A1AA]">
                {() => {
                  const info = pageInfo();
                  return info
                    ? `${info.section_title} · P.${info.book_page}`
                    : "未选择页面";
                }}
              </Text>
              <View
                role="button"
                onPress={() => {
                  const next = pageInfo()?.next;
                  if (next) openPage(next.file_name, next.file_page);
                }}
                class="px-2 py-1 rounded-md"
              >
                <Text class="text-[12px] font-medium text-[#09090B] dark:text-[#FAFAFA]">
                  下一页
                </Text>
              </View>
            </View>
          </View>
        </View>
      </View>

      {/* ================= RIGHT INSPECTOR (Notes + Annotation List + Extracted Text) ================= */}
      {() =>
        showInspector() ? (
          <View class="w-[296px] flex-col border-l border-black/[0.08] dark:border-white/[0.08] bg-white dark:bg-[#111113]">
            {/* Colinear Top Bar (h-12) */}
            <View class="h-12 px-4 flex-row items-center justify-between border-b border-black/[0.08] dark:border-white/[0.08]">
              <Text class="text-[13px] font-semibold text-[#09090B] dark:text-[#FAFAFA]">
                页面检视
              </Text>
              <Text class="text-[11px] text-[#71717A] dark:text-[#A1A1AA]">
                {() => {
                  const info = pageInfo();
                  return info ? `原书 P.${info.book_page} · ${info.file_page}p` : "";
                }}
              </Text>
            </View>

            {/* Personal Study Notes */}
            <View class="p-4 gap-2 border-b border-black/[0.06] dark:border-white/[0.06]">
              <View class="flex-row items-center justify-between">
                <Text class="text-[12px] font-medium text-[#09090B] dark:text-[#FAFAFA]">
                  本页个人笔记
                </Text>
                <View class="flex-row items-center gap-2">
                  {() =>
                    noteSavedHint() ? (
                      <Text class="text-[11px] text-[#2563EB]">{noteSavedHint()}</Text>
                    ) : null
                  }
                  <View
                    role="button"
                    onPress={() => saveNote()}
                    class="px-2 py-0.5 rounded bg-[#09090B] dark:bg-[#FAFAFA]"
                  >
                    <Text class="text-[11px] font-medium text-white dark:text-[#09090B]">
                      保存
                    </Text>
                  </View>
                </View>
              </View>
              <Input
                multiline
                class="h-24 p-2.5 rounded-lg bg-[#FAFAFA] dark:bg-[#18181B] border border-black/[0.08] dark:border-white/[0.08] text-[12px] leading-relaxed text-[#09090B] dark:text-[#FAFAFA]"
                placeholder="记录这张图的关键信号K、止损位或复盘心得..."
                value={noteDraft()}
                onChange={(e) => noteDraft.set(e.value)}
              />
            </View>

            {/* Page Annotations List */}
            <View class="p-4 gap-2 border-b border-black/[0.06] dark:border-white/[0.06]">
              <View class="flex-row items-center justify-between">
                <Text class="text-[12px] font-medium text-[#09090B] dark:text-[#FAFAFA]">
                  {() => `画布标注 (${annotations().length})`}
                </Text>
                {() =>
                  annotations().length > 0 ? (
                    <View role="button" onPress={() => clearPageAnnotations()}>
                      <Text class="text-[11px] text-[#DC2626]">清空本页</Text>
                    </View>
                  ) : null
                }
              </View>

              {() =>
                annotations().length === 0 ? (
                  <Text class="text-[11px] text-[#71717A]">
                    在顶部切换画笔 / 高亮 / 框选 / 箭头 / 趋势线，直接在 K 线图上标注
                  </Text>
                ) : (
                  <Scroll class="max-h-36">
                    <View class="gap-1.5">
                      {annotations().map((ann, idx) => (
                        <View class="flex-row items-center justify-between py-1.5 px-2 rounded-md bg-[#FAFAFA] dark:bg-[#18181B]">
                          <View class="flex-row items-center gap-2">
                            <View
                              class="w-2.5 h-2.5 rounded-full"
                              style={{ backgroundColor: ann.color }}
                            />
                            <Text class="text-[12px] text-[#09090B] dark:text-[#FAFAFA]">
                              {`#${idx + 1} ${TOOL_LABELS[ann.tool]}`}
                            </Text>
                          </View>
                          <View role="button" onPress={() => deleteAnnotationById(ann.id)}>
                            <Text class="text-[11px] text-[#71717A]">删除</Text>
                          </View>
                        </View>
                      ))}
                    </View>
                  </Scroll>
                )
              }
            </View>

            {/* Extracted PDF Text Layer */}
            <View class="flex-1 p-4 gap-2">
              <Text class="text-[12px] font-medium text-[#09090B] dark:text-[#FAFAFA]">
                原图提取图注
              </Text>
              <Scroll class="flex-1">
                <Text class="text-[12px] leading-relaxed text-[#52525B] dark:text-[#A1A1AA]">
                  {() => pageInfo()?.raw_text || "当前页无提取文本"}
                </Text>
              </Scroll>
            </View>
          </View>
        ) : null
      }
    </View>
  );
}

mount(App);
