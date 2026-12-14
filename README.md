# BPA 图表百科离线检索工具（NSH + MuPDF + SQLite FTS5）

面向《BPA 图表百科全书》（44 个 PDF，共 8,659 页、585 个小节）的轻量级本地离线搜图工具，专为 8GB 内存 Mac 优化。

## 架构特点

- **离线全文库（`data/bpa.db`）**：仅 **12.5 MB**，已完整提取全部 8,659 页的中文图注与 585 个小节索引，基于 SQLite 3.55 FTS5 `trigram` 毫秒级检索。
- **零常驻内存 PDF 渲染（MuPDF）**：按需用 `mutool draw -w 1600` 实时渲染当前查看的单页 PNG 并立即释放进程，内存仅保留最多 24 页 LRU 缓存。
- **原生 macOS 界面（NSH 0.9.0）**：走 AppKit / CoreText 原生渲染，无浏览器与 WebView 开销。
- **离线语义扩展（EmbeddingGemma 2）**：预留 `data/vectors_text.f16`（256 维 Float16，仅 ~4.4 MB），生成后自动开启「FTS5 + 语义向量」RRF 混合检索，模型空闲 5 分钟自动卸载。

## 快速启动

打开终端执行（后台启动轻量检索服务，同时打开 NSH 原生 macOS 窗口）：

```bash
cd "/Users/lele/Documents/books/BPA图表百科全书_中文版_最终版/bpa-search"
python3 server/app.py &
nsh run ui --target macos
```

## 可选：生成 EmbeddingGemma 2 离线语义向量库

当你想支持“用白话描述搜图表”时，在 Python 3.12/3.13 虚拟环境中运行一次即可：

```bash
pip install sentence-transformers torch numpy
python3 ingest/build_vectors.py --model google/embeddinggemma-2 --dims 256 --batch-size 32
```

生成 `data/vectors_text.f16` 后，重启 `./start.sh`，界面会自动切换为「混合检索」。

## 重建全文索引

如果后续增删了 PDF 文件，重新运行即可（约 5 秒完成）：

```bash
python3 ingest/build_db.py
```
