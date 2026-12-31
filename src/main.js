import { invoke } from "@tauri-apps/api/core";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { open } from "@tauri-apps/plugin-dialog";
import { listen } from "@tauri-apps/api/event";
import hljs from "highlight.js/lib/common";
import "highlight.js/styles/github.css";
import katex from "katex";
import "katex/dist/katex.min.css";
import MarkdownIt from "markdown-it";
import taskLists from "markdown-it-task-lists";
import texmath from "markdown-it-texmath";
import "./style.css";

const FILE_FILTERS = [
  { name: "Markdown", extensions: ["md", "markdown", "txt"] },
];
const MARKDOWN_EXTENSIONS = [".md", ".markdown", ".txt"];

const md = new MarkdownIt({
  html: true,
  linkify: true,
  typographer: true,
});
md.use(taskLists, { enabled: true });
md.use(texmath, {
  engine: katex,
  delimiters: "dollars",
  katexOptions: { throwOnError: false },
});

const elements = {
  dropZone: document.querySelector("#drop-zone"),
  viewer: document.querySelector("#viewer"),
  fileBadge: document.querySelector("#file-badge"),
  fileName: document.querySelector("#file-name"),
  openButtons: Array.from(document.querySelectorAll("[data-open-file]")),
  openShortcut: document.querySelector("#open-shortcut"),
  overlay: document.querySelector("#drop-overlay"),
  notice: document.querySelector("#notice"),
  noticeText: document.querySelector("#notice-text"),
  noticeClose: document.querySelector("#notice-close"),
};

const state = {
  loading: false,
  dragging: false,
  currentPath: null,
  requestId: 0,
};

let unlistenDragDrop = null;
let unlistenFileOpened = null;

function configureShortcutHint() {
  if (!elements.openShortcut) return;
  const platform = navigator.userAgentData?.platform ?? navigator.platform ?? "";
  elements.openShortcut.textContent = /mac/i.test(platform) ? "⌘O" : "Ctrl O";
}

function setLoading(isLoading) {
  state.loading = isLoading;
  for (const button of elements.openButtons) {
    button.disabled = isLoading;
    button.classList.toggle("is-loading", isLoading);
    button.setAttribute("aria-busy", String(isLoading));
  }
}

function showError(message) {
  elements.noticeText.textContent = message;
  elements.notice.hidden = false;
}

function clearNotice() {
  elements.notice.hidden = true;
  elements.noticeText.textContent = "";
}

function describeError(error) {
  if (typeof error === "string" && error.trim()) {
    return error.trim();
  }
  if (error instanceof Error && error.message) {
    return error.message;
  }
  if (error && typeof error === "object" && "message" in error) {
    const message = String(error.message ?? "").trim();
    if (message) return message;
  }
  return "Неизвестная ошибка.";
}

function displayName(path) {
  const normalized = String(path).replace(/[\\/]+$/, "");
  const parts = normalized.split(/[\\/]/);
  return parts[parts.length - 1] || normalized || String(path);
}

async function openExternal(url) {
  try {
    await invoke("open_url", { url });
  } catch (error) {
    showError(`Не удалось открыть ссылку: ${describeError(error)}`);
  }
}

function updateFileBadge(path) {
  const name = displayName(path);
  elements.fileName.textContent = name;
  elements.fileBadge.title = path;
  elements.fileBadge.hidden = false;
  document.title = `${name} — MD Reader`;
}

function enhanceRenderedContent() {
  const { viewer } = elements;

  // Wide tables scroll inside their own frame instead of stretching the page.
  viewer.querySelectorAll("table").forEach((table) => {
    if (table.parentElement?.classList.contains("table-scroll")) return;
    const wrapper = document.createElement("div");
    wrapper.className = "table-scroll";
    table.parentNode?.insertBefore(wrapper, table);
    wrapper.appendChild(table);
  });

  // External links open in the system browser instead of navigating the webview.
  viewer.querySelectorAll("a[href]").forEach((link) => {
    const href = link.getAttribute("href") ?? "";
    if (/^(https?:)?\/\//i.test(href)) {
      link.dataset.external = "true";
      link.setAttribute("rel", "noopener noreferrer");
    }
  });

  viewer.querySelectorAll("img").forEach((image) => {
    image.setAttribute("loading", "lazy");
    image.setAttribute("decoding", "async");
    if (!image.hasAttribute("alt")) image.setAttribute("alt", "");
  });
}

function renderMarkdown(markdown) {
  elements.viewer.innerHTML = md.render(markdown);
  elements.viewer.classList.remove("is-empty");
  hljs.highlightAll();
  enhanceRenderedContent();
}

async function loadFile(path) {
  if (typeof path !== "string" || !path.trim()) return;

  const requestId = ++state.requestId;
  const name = displayName(path);
  setLoading(true);
  clearNotice();

  try {
    const markdown = await invoke("read_markdown_file", { path });
    if (requestId !== state.requestId) return;

    renderMarkdown(
      typeof markdown === "string" ? markdown : String(markdown ?? ""),
    );
    state.currentPath = path;
    updateFileBadge(path);
    elements.dropZone.scrollTop = 0;
  } catch (error) {
    if (requestId !== state.requestId) return;
    showError(`Не удалось открыть файл «${name}»: ${describeError(error)}`);
  } finally {
    if (requestId === state.requestId) {
      setLoading(false);
    }
  }
}

async function chooseFile() {
  if (state.loading) return;

  try {
    const selection = await open({
      title: "Открыть файл Markdown",
      multiple: false,
      directory: false,
      filters: FILE_FILTERS,
    });

    if (!selection) return;
    const path = Array.isArray(selection) ? selection[0] : selection;
    if (path) await loadFile(path);
  } catch (error) {
    showError(`Не удалось открыть диалог выбора файла: ${describeError(error)}`);
  }
}

function setDragging(isDragging) {
  if (state.dragging === isDragging) return;
  state.dragging = isDragging;
  document.body.classList.toggle("is-dragging", isDragging);
  elements.overlay.setAttribute("aria-hidden", String(!isDragging));
}

function isMarkdownPath(path) {
  const lowerPath = path.toLowerCase();
  return MARKDOWN_EXTENSIONS.some((extension) => lowerPath.endsWith(extension));
}

function pickDroppedPath(paths) {
  if (!Array.isArray(paths)) return null;
  const candidates = paths.filter(
    (path) => typeof path === "string" && path.length > 0,
  );
  return candidates.find(isMarkdownPath) ?? null;
}

async function handleDrop(paths) {
  setDragging(false);

  const path = pickDroppedPath(paths);
  if (!path) {
    showError("Поддерживаются файлы Markdown: .md, .markdown и .txt.");
    return;
  }

  await loadFile(path);
}

async function setupFileOpened() {
  try {
    unlistenFileOpened = await listen("file-opened", (event) => {
      if (typeof event.payload === "string" && event.payload) {
        void loadFile(event.payload);
      }
    });
  } catch (error) {
    console.warn("Обработка «открыть с помощью» недоступна:", error);
  }

  // Файл мог прийти до того, как webview подписался на событие.
  try {
    const pending = await invoke("take_pending_file");
    if (typeof pending === "string" && pending) {
      void loadFile(pending);
    }
  } catch (error) {
    console.warn("take_pending_file недоступен:", error);
  }
}

async function setupNativeDragAndDrop() {
  try {
    const webview = getCurrentWebview();
    unlistenDragDrop = await webview.onDragDropEvent((event) => {
      const payload = event.payload;

      if (payload.type === "enter" || payload.type === "over") {
        setDragging(true);
        return;
      }

      if (payload.type === "drop") {
        void handleDrop(payload.paths);
        return;
      }

      if (payload.type === "leave") {
        setDragging(false);
      }
    });
  } catch (error) {
    console.warn("Нативный drag-and-drop недоступен:", error);
  }
}

function bindEvents() {
  for (const button of elements.openButtons) {
    button.addEventListener("click", () => {
      void chooseFile();
    });
  }

  elements.noticeClose.addEventListener("click", clearNotice);

  elements.viewer.addEventListener("click", (event) => {
    const link = event.target.closest("a[data-external]");
    if (!link) return;
    event.preventDefault();
    const href = link.getAttribute("href") ?? "";
    if (href) void openExternal(href);
  });

  window.addEventListener("keydown", (event) => {
    if (
      (event.metaKey || event.ctrlKey) &&
      !event.altKey &&
      !event.shiftKey &&
      event.code === "KeyO"
    ) {
      event.preventDefault();
      void chooseFile();
    }
  });

  window.addEventListener(
    "beforeunload",
    () => {
      unlistenDragDrop?.();
      unlistenFileOpened?.();
    },
    { once: true },
  );
}

function init() {
  configureShortcutHint();
  bindEvents();
  void setupNativeDragAndDrop();
  void setupFileOpened();
}

init();
