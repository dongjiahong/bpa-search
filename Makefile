export PATH := /opt/homebrew/bin:/usr/local/bin:$(PATH)

SHELL        := /bin/bash
.DEFAULT_GOAL := help

APP_NAME     := BPA百科检索
BUNDLE_ID    := com.bpa.chartsearch
PKG_NAME     := bpa-search
UI_DIR       := ui
NSH_JSON     := $(UI_DIR)/nsh.json
DIST_DIR     := dist
INSTALL_DIR  := /Applications
ARCH         := $(shell uname -m)
PYTHON       ?= python3
NSH          := $(shell PATH="/opt/homebrew/bin:/usr/local/bin:$$PATH" command -v nsh || echo nsh)
GH           := $(shell PATH="/opt/homebrew/bin:/usr/local/bin:$$PATH" command -v gh || echo gh)

# Auto-detect icon (prefer root icon.png, fallback to ui/icon.png)
ICON_FILE    := $(firstword $(wildcard icon.png $(UI_DIR)/icon.png))
ICON_FLAG    := $(if $(ICON_FILE),--icon "$(ICON_FILE)",)

# Current version from ui/nsh.json
CURRENT_VER  := $(shell $(PYTHON) -c "import json; print(json.load(open('$(NSH_JSON)', encoding='utf-8')).get('version', '0.0.0'))")
CURRENT_BLD  := $(shell $(PYTHON) -c "import json; print(json.load(open('$(NSH_JSON)', encoding='utf-8')).get('build', 1))")

# Release version normalization: supports both v=0.0.1 and v=v0.0.1
REL_VER      := $(patsubst v%,%,$(v))
REL_TAG      := v$(REL_VER)
ZIP_NAME     := $(PKG_NAME)-$(REL_TAG)-macos-$(ARCH).zip

.PHONY: help version server ui build package install clean release index vectors check

help: ## 显示所有可用命令与用法
	@echo "$(APP_NAME) ($(PKG_NAME)) — 当前版本 v$(CURRENT_VER) (build $(CURRENT_BLD))"
	@echo ""
	@echo "用法: make <target> [v=0.0.1]"
	@echo ""
	@grep -E '^[a-zA-Z_-]+:.*?## .*$$' $(MAKEFILE_LIST) | \
		awk 'BEGIN {FS = ":.*?## "}; {printf "  \033[36m%-12s\033[0m %s\n", $$1, $$2}'
	@echo ""
	@echo "示例:"
	@echo "  make server               启动本地检索与标注后端 (127.0.0.1:8765)"
	@echo "  make ui                   以开发模式运行 NSH 原生窗口"
	@echo "  make build                构建并打包 macOS .app 到 $(DIST_DIR)/"
	@echo "  make install              构建并安装到 $(INSTALL_DIR)/"
	@echo "  make release v=0.0.1      更新版本、打 tag 并发布到 GitHub Release"

version: ## 查看当前应用版本、构建号与 Git 标签
	@echo "App:     $(APP_NAME) ($(BUNDLE_ID))"
	@echo "Version: v$(CURRENT_VER) (build $(CURRENT_BLD))"
	@echo "Arch:    $(ARCH)"
	@echo "Icon:    $(if $(ICON_FILE),$(ICON_FILE),未找到)"
	@if git rev-parse --git-dir >/dev/null 2>&1; then \
		echo "Git Tag: $$(git describe --tags --abbrev=0 2>/dev/null || echo '无')"; \
		echo "Commit:  $$(git rev-parse --short HEAD 2>/dev/null || echo '无')"; \
	else \
		echo "Git:     未初始化仓库"; \
	fi

check: ## 对 NSH 前端代码进行 TypeScript 类型检查
	$(NSH) check $(UI_DIR)

server: ## 启动本地 Python 检索、MuPDF 渲染与标注后端
	$(PYTHON) server/app.py

ui: ## 运行 NSH macOS 原生窗口（热重载开发模式）
	$(NSH) run $(UI_DIR) --target macos

build: ## 编译字节码并打包 macOS .app 到 dist/（内置后端自动启停与图标）
	@mkdir -p "$(DIST_DIR)"
	$(NSH) build $(UI_DIR) --release
	$(NSH) package $(UI_DIR) \
		--target macos \
		--arch $(ARCH) \
		--app-version "$(CURRENT_VER)" \
		--build "$(CURRENT_BLD)" \
		-o "$(DIST_DIR)"
	@APP_PATH="$$(find "$(DIST_DIR)" -maxdepth 2 -name '*.app' -print -quit)"; \
	if [ -n "$$APP_PATH" ]; then \
		EXEC_NAME="$$(/usr/libexec/PlistBuddy -c 'Print :CFBundleExecutable' "$$APP_PATH/Contents/Info.plist")"; \
		EXEC_PATH="$$APP_PATH/Contents/MacOS/$$EXEC_NAME"; \
		PY_PATH="$$(command -v $(PYTHON) || echo /usr/bin/python3)"; \
		mv "$$EXEC_PATH" "$$APP_PATH/Contents/MacOS/BPA-bin"; \
		clang -O2 -arch $(ARCH) \
			-DDEFAULT_PROJECT_DIR="\"$(CURDIR)\"" \
			-DDEFAULT_PYTHON="\"$$PY_PATH\"" \
			scripts/launcher.c -o "$$EXEC_PATH"; \
		chmod +x "$$EXEC_PATH"; \
		if [ -n "$(ICON_FILE)" ]; then \
			$(PYTHON) scripts/make_icns.py "$(ICON_FILE)" "$$APP_PATH/Contents/Resources/AppIcon.icns"; \
			/usr/libexec/PlistBuddy -c "Delete :CFBundleIconFile" "$$APP_PATH/Contents/Info.plist" 2>/dev/null || true; \
			/usr/libexec/PlistBuddy -c "Add :CFBundleIconFile string AppIcon" "$$APP_PATH/Contents/Info.plist"; \
		fi; \
		codesign --force --deep --sign - "$$APP_PATH" >/dev/null 2>&1 || true; \
	fi
	@echo "✓ 构建完成: $(DIST_DIR)/"

install: build ## 构建并安装 .app 到 /Applications
	@APP_PATH="$$(find "$(DIST_DIR)" -maxdepth 2 -name '*.app' -print -quit)"; \
	if [ -z "$$APP_PATH" ]; then \
		echo "错误: 未在 $(DIST_DIR)/ 找到 .app 包" >&2; exit 1; \
	fi; \
	APP_BASE="$$(basename "$$APP_PATH")"; \
	rm -rf "$(INSTALL_DIR)/$$APP_BASE"; \
	cp -R "$$APP_PATH" "$(INSTALL_DIR)/$$APP_BASE"; \
	echo "✓ 已安装到 $(INSTALL_DIR)/$$APP_BASE"

clean: ## 清理构建产物（保留 data/ 中的索引、向量与个人标注）
	rm -rf "$(DIST_DIR)" "$(UI_DIR)/.nsh/out"
	find . -type d -name "__pycache__" -prune -exec rm -rf {} +
	@echo "✓ 已清理构建缓存（data/ 数据未受影响）"

index: ## 重新提取 PDF 文本层并构建全文数据库 data/bpa.db
	$(PYTHON) ingest/build_db.py

vectors: ## 构建离线 EmbeddingGemma 2 语义向量索引
	$(PYTHON) ingest/build_vectors.py --model google/embeddinggemma-2 --dims 256 --batch-size 16

release: ## 更新版本、构建打包、打 Tag 并发布到 GitHub Release（用法: make release v=0.0.1）
	@if [ -z "$(REL_VER)" ]; then \
		echo "错误: 请指定版本号，例如: make release v=0.0.1" >&2; \
		exit 1; \
	fi
	@if ! command -v gh >/dev/null 2>&1; then \
		echo "错误: 未安装 GitHub CLI (gh)，请先运行: brew install gh && gh auth login" >&2; \
		exit 1; \
	fi
	@if ! git rev-parse --git-dir >/dev/null 2>&1; then \
		echo "错误: 当前目录还不是 Git 仓库，请先 git init 并关联 GitHub remote (origin)" >&2; \
		exit 1; \
	fi
	@if ! git remote get-url origin >/dev/null 2>&1; then \
		echo "错误: 未配置远程仓库 origin，请先运行: git remote add origin <repo-url>" >&2; \
		exit 1; \
	fi
	@if git rev-parse "$(REL_TAG)" >/dev/null 2>&1; then \
		echo "错误: 标签 $(REL_TAG) 已存在，请换一个版本号" >&2; \
		exit 1; \
	fi
	@echo "==> 1/5 更新 $(NSH_JSON) 版本为 $(REL_VER) ..."
	@$(PYTHON) -c "import json; p='$(NSH_JSON)'; d=json.load(open(p, encoding='utf-8')); d['version']='$(REL_VER)'; d['build']=int(d.get('build', 0))+1; json.dump(d, open(p, 'w', encoding='utf-8'), ensure_ascii=False, indent=2); open(p, 'a').write('\n')"
	@echo "==> 2/5 清理并构建 macOS Release 包 ..."
	@$(MAKE) clean
	@$(MAKE) build
	@echo "==> 3/5 压缩 .app 并生成 SHA256 校验文件 ..."
	@APP_PATH="$$(find "$(DIST_DIR)" -maxdepth 2 -name '*.app' -print -quit)"; \
	if [ -z "$$APP_PATH" ]; then \
		echo "错误: 未找到打包生成的 .app" >&2; exit 1; \
	fi; \
	APP_BASE="$$(basename "$$APP_PATH")"; \
	APP_PARENT="$$(dirname "$$APP_PATH")"; \
	ditto -c -k --sequesterRsrc --keepParent "$$APP_PATH" "$(DIST_DIR)/$(ZIP_NAME)"; \
	(cd "$(DIST_DIR)" && shasum -a 256 "$(ZIP_NAME)" > SHA256SUMS.txt)
	@echo "==> 4/5 提交版本变更并推送标签 $(REL_TAG) ..."
	git add "$(NSH_JSON)"
	git commit -m "chore: 发布 $(REL_TAG)"
	git tag -a "$(REL_TAG)" -m "Release $(REL_TAG)"
	git push origin HEAD
	git push origin "$(REL_TAG)"
	@echo "==> 5/5 创建 GitHub Release $(REL_TAG) ..."
	$(GH) release create "$(REL_TAG)" \
		"$(DIST_DIR)/$(ZIP_NAME)" \
		"$(DIST_DIR)/SHA256SUMS.txt" \
		--title "$(APP_NAME) $(REL_TAG)" \
		--generate-notes
	@echo "✓ 已成功发布 GitHub Release $(REL_TAG)"
