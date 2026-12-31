import { invoke } from "@tauri-apps/api/core";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { open } from "@tauri-apps/plugin-dialog";
import { listen } from "@tauri-apps/api/event";
import hljs from "highlight.js/lib/common";
import githubCss from "highlight.js/styles/github.css?inline";
import githubDarkCss from "highlight.js/styles/github-dark.css?inline";
import katex from "katex";
import "katex/dist/katex.min.css";
import MarkdownIt from "markdown-it";
import taskLists from "markdown-it-task-lists";
import texmath from "markdown-it-texmath";
import mermaid from "mermaid";
import "./style.css";

const FILE_FILTERS = [
  { name: "Markdown", extensions: ["md", "markdown", "txt"] },
];
const MARKDOWN_EXTENSIONS = [".md", ".markdown", ".txt"];

const THEME_STORAGE_KEY = "md-reader:theme";
const RECENT_STORAGE_KEY = "md-reader:recent";
const RECENT_LIMIT = 10;
const WATCH_INTERVAL_MS = 1500;
const THEME_ORDER = ["light", "dark", "system"];

const THEME_META = {
  light: {
    label: "Светлая",
    title: "Тема: светлая. Нажмите, чтобы переключить на тёмную",
    icon:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">' +
      '<circle cx="12" cy="12" r="4"></circle>' +
      '<path d="M12 2.5v2M12 19.5v2M4.6 4.6l1.4 1.4M18 18l1.4 1.4M2.5 12h2M19.5 12h2M4.6 19.4 6 18M18 6l1.4-1.4"></path></svg>',
  },
  dark: {
    label: "Тёмная",
    title: "Тема: тёмная. Нажмите, чтобы переключить на системную",
    icon:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">' +
      '<path d="M20 14.6A8.5 8.5 0 1 1 9.4 4a7 7 0 0 0 10.6 10.6Z"></path></svg>',
  },
  system: {
    label: "Системная",
    title: "Тема: системная. Нажмите, чтобы переключить на светлую",
    icon:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">' +
      '<rect x="3" y="4.5" width="18" height="12.5" rx="2"></rect>' +
      '<path d="M9 20.5h6M12 17v3.5"></path></svg>',
  },
};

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
  themeToggle: document.querySelector("#theme-toggle"),
  recentHolder: document.querySelector("#recent-holder"),
  recentButton: document.querySelector("#recent-button"),
  recentMenu: document.querySelector("#recent-menu"),
  recentList: document.querySelector("#recent-list"),
  recentClear: document.querySelector("#recent-clear"),
  toc: document.querySelector("#toc"),
  tocList: document.querySelector("#toc-list"),
  tocToggle: document.querySelector("#toc-toggle"),
  search: document.querySelector("#search"),
  searchInput: document.querySelector("#search-input"),
  searchCount: document.querySelector("#search-count"),
  searchClose: document.querySelector("#search-close"),
  backButton: document.querySelector("#back-button"),
  forwardButton: document.querySelector("#forward-button"),
  printButton: document.querySelector("#print-button"),
  focusToggle: document.querySelector("#focus-toggle"),
  focusExit: document.querySelector("#focus-exit"),
};

const state = {
  loading: false,
  dragging: false,
  currentPath: null,
  requestId: 0,
  renderedText: null,
  cleanHtml: null,
  headings: [],
  searchTerm: "",
  searchMatches: [],
  searchIndex: 0,
  watchTimer: null,
  history: [],
  historyIndex: -1,
  focusMode: false,
};

let unlistenDragDrop = null;
let unlistenFileOpened = null;
let copyFeedbackTimer = null;
let tocRaf = null;
let mermaidSeq = 0;

const darkScheme = window.matchMedia("(prefers-color-scheme: dark)");
const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
const highlightStyle = document.createElement("style");
highlightStyle.id = "hljs-scheme";

/* --------------------------------------------------------------------------
   Storage helpers
   -------------------------------------------------------------------------- */

function readStorage(key) {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeStorage(key, value) {
  try {
    localStorage.setItem(key, value);
  } catch {
    // Storage may be unavailable (private mode / disabled).
  }
}

function parseJsonStorage(key, fallback) {
  try {
    const parsed = JSON.parse(localStorage.getItem(key) ?? "null");
    return Array.isArray(parsed) ? parsed : fallback;
  } catch {
    return fallback;
  }
}

function writeJsonStorage(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Storage may be unavailable.
  }
}

/* --------------------------------------------------------------------------
   Theme
   -------------------------------------------------------------------------- */

function themePreference() {
  const stored = readStorage(THEME_STORAGE_KEY);
  return stored === "light" || stored === "dark" ? stored : "system";
}

function resolveScheme(preference) {
  if (preference === "light" || preference === "dark") return preference;
  return darkScheme.matches ? "dark" : "light";
}

function applyHighlightScheme(scheme) {
  highlightStyle.textContent = scheme === "dark" ? githubDarkCss : githubCss;
}

function updateThemeButton(preference) {
  const meta = THEME_META[preference];
  elements.themeToggle.innerHTML = meta.icon;
  elements.themeToggle.title = meta.title;
  elements.themeToggle.setAttribute("aria-label", `Тема: ${meta.label}`);
}

function applyTheme(preference) {
  const root = document.documentElement;
  if (preference === "system") {
    root.removeAttribute("data-theme");
  } else {
    root.setAttribute("data-theme", preference);
  }
  const scheme = resolveScheme(preference);
  applyHighlightScheme(scheme);
  applyMermaidTheme(scheme);
  void rerenderMermaidDiagrams();
  updateThemeButton(preference);
}

function cycleTheme() {
  const preference = themePreference();
  const index = THEME_ORDER.indexOf(preference);
  const next = THEME_ORDER[(index + 1) % THEME_ORDER.length];
  writeStorage(THEME_STORAGE_KEY, next);
  applyTheme(next);
}

function onSystemSchemeChange() {
  if (themePreference() === "system") {
    applyTheme("system");
  }
}

/* --------------------------------------------------------------------------
   Recent files
   -------------------------------------------------------------------------- */

function readRecent() {
  return parseJsonStorage(RECENT_STORAGE_KEY, []).filter(
    (path) => typeof path === "string" && path.length > 0,
  );
}

function writeRecent(paths) {
  writeJsonStorage(RECENT_STORAGE_KEY, paths);
}

function addRecent(path) {
  const list = readRecent().filter((item) => item !== path);
  list.unshift(path);
  if (list.length > RECENT_LIMIT) list.length = RECENT_LIMIT;
  writeRecent(list);
  renderRecent();
}

function clearRecent() {
  writeRecent([]);
  renderRecent();
  closeRecent();
}

function renderRecent() {
  const list = readRecent();
  elements.recentList.innerHTML = "";

  if (list.length === 0) {
    const empty = document.createElement("div");
    empty.className = "recent-menu__empty";
    empty.textContent = "Нет недавних файлов";
    elements.recentList.appendChild(empty);
    elements.recentClear.hidden = true;
    return;
  }

  elements.recentClear.hidden = false;
  for (const path of list) {
    const item = document.createElement("button");
    item.type = "button";
    item.className = "recent-menu__item";
    item.role = "menuitem";
    item.dataset.path = path;
    item.textContent = displayName(path);
    item.title = path;
    elements.recentList.appendChild(item);
  }
}

function openRecent() {
  elements.recentMenu.hidden = false;
  elements.recentButton.setAttribute("aria-expanded", "true");
}

function closeRecent() {
  elements.recentMenu.hidden = true;
  elements.recentButton.setAttribute("aria-expanded", "false");
}

function toggleRecent() {
  if (elements.recentMenu.hidden) {
    openRecent();
  } else {
    closeRecent();
  }
}

/* --------------------------------------------------------------------------
   Notification and loading state
   -------------------------------------------------------------------------- */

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

/* --------------------------------------------------------------------------
   Rendering and content enhancement
   -------------------------------------------------------------------------- */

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

  // "Copy" button on every code block.
  viewer.querySelectorAll("pre").forEach((pre) => {
    if (pre.querySelector(".code-copy")) return;
    // Mermaid blocks are replaced by rendered SVG afterwards, not copied as code.
    if (pre.querySelector("code.language-mermaid")) return;
    const button = document.createElement("button");
    button.type = "button";
    button.className = "code-copy";
    button.textContent = "Копировать";
    button.setAttribute("aria-label", "Скопировать код");
    pre.appendChild(button);
  });
}

/* --------------------------------------------------------------------------
   Callouts (GitHub-style alerts)
   -------------------------------------------------------------------------- */

const CALLOUT_TYPES = {
  note: {
    label: "Примечание",
    icon:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><circle cx="12" cy="12" r="9"/><path d="M12 11.2V16"/><path d="M12 7.8h.01"/></svg>',
  },
  tip: {
    label: "Совет",
    icon:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M9 18h6"/><path d="M10 21h4"/><path d="M12 3a6 6 0 0 1 3.4 10.9c-.6.5-.9 1.2-.9 1.9v.2h-5v-.2c0-.7-.3-1.4-.9-1.9A6 6 0 0 1 12 3Z"/></svg>',
  },
  important: {
    label: "Важно",
    icon:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><circle cx="12" cy="12" r="9"/><path d="M12 7.5v6"/><path d="M12 16.5h.01"/></svg>',
  },
  warning: {
    label: "Предупреждение",
    icon:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M12 4.5 2.8 20h18.4L12 4.5Z"/><path d="M12 10v4.2"/><path d="M12 17.2h.01"/></svg>',
  },
  caution: {
    label: "Осторожно",
    icon:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M8.3 3.5h7.4l4.8 4.8v7.4l-4.8 4.8H8.3L3.5 15.7V8.3L8.3 3.5Z"/><path d="M12 8v5"/><path d="M12 16h.01"/></svg>',
  },
  plain: {
    label: "",
    icon:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><circle cx="12" cy="12" r="9"/><path d="M12 11.2V16"/><path d="M12 7.8h.01"/></svg>',
  },
};

function transformCallouts() {
  elements.viewer.querySelectorAll("blockquote").forEach((blockquote) => {
    const first = blockquote.querySelector(":scope > p");
    if (!first) return;

    const match = /^\[!([A-Za-z]+)\]\s*\n?/.exec(first.textContent);
    if (!match) return;

    const raw = match[1].toLowerCase();
    const type = Object.prototype.hasOwnProperty.call(CALLOUT_TYPES, raw)
      ? raw
      : "plain";

    // Remove the "[!TYPE]" marker from the first paragraph.
    const walker = document.createTreeWalker(first, NodeFilter.SHOW_TEXT);
    const textNode = walker.nextNode();
    if (textNode) {
      textNode.nodeValue = textNode.nodeValue.replace(/^\[![A-Za-z]+\]\s*\n?/, "");
    }
    if (first.textContent.trim() === "") first.remove();

    blockquote.classList.add("callout", `callout--${type}`);
    blockquote.dataset.callout = type;

    const meta = CALLOUT_TYPES[type];
    const header = document.createElement("div");
    header.className = "callout__header";
    header.innerHTML = meta.icon;
    if (meta.label) {
      const title = document.createElement("span");
      title.className = "callout__title";
      title.textContent = meta.label;
      header.appendChild(title);
    }
    blockquote.prepend(header);
  });
}

/* --------------------------------------------------------------------------
   Mermaid diagrams
   -------------------------------------------------------------------------- */

function applyMermaidTheme(scheme) {
  mermaid.initialize({
    startOnLoad: false,
    theme: scheme === "dark" ? "dark" : "default",
  });
}

async function renderMermaidBlock(source) {
  const id = `mermaid-${mermaidSeq++}`;
  const wrapper = document.createElement("div");
  wrapper.className = "mermaid-block";
  wrapper.dataset.mermaidSource = source;

  try {
    const result = await mermaid.render(id, source);
    wrapper.innerHTML = result.svg ?? "";
    if (typeof result.bindFunctions === "function") {
      result.bindFunctions(wrapper);
    }
  } catch (error) {
    wrapper.classList.add("is-error");
    const message = document.createElement("p");
    message.className = "mermaid-error__message";
    message.textContent = "Не удалось отрендерить диаграмму Mermaid.";
    const detail = document.createElement("pre");
    detail.className = "mermaid-error__detail";
    detail.textContent = describeError(error);
    wrapper.append(message, detail);
  }

  return wrapper;
}

async function renderMermaidDiagrams() {
  const { viewer } = elements;
  const blocks = Array.from(
    viewer.querySelectorAll("pre > code.language-mermaid"),
  );
  if (blocks.length === 0) return;

  await Promise.all(
    blocks.map(async (code) => {
      const pre = code.parentElement;
      if (!pre) return;
      const source = (code.textContent ?? "").trim();
      const rendered = await renderMermaidBlock(source);
      if (pre.isConnected) pre.replaceWith(rendered);
    }),
  );
}

async function rerenderMermaidDiagrams() {
  const { viewer } = elements;
  const blocks = Array.from(viewer.querySelectorAll("[data-mermaid-source]"));
  if (blocks.length === 0) return;

  await Promise.all(
    blocks.map(async (block) => {
      const source = block.dataset.mermaidSource ?? "";
      const rendered = await renderMermaidBlock(source);
      if (block.isConnected) block.replaceWith(rendered);
    }),
  );

  // Keep the "unhighlighted" snapshot current, but only when no search marks
  // are on the page (otherwise the snapshot would capture <mark> elements).
  if (state.searchMatches.length === 0) {
    state.cleanHtml = viewer.innerHTML;
  }
}

async function renderMarkdown(markdown) {
  elements.viewer.innerHTML = md.render(markdown);
  elements.viewer.classList.remove("is-empty");
  hljs.highlightAll();
  enhanceRenderedContent();
  transformCallouts();
  await renderMermaidDiagrams();
  buildToc();
  state.renderedText = markdown;
  state.cleanHtml = elements.viewer.innerHTML;
  clearSearchState();
}

/* --------------------------------------------------------------------------
   Loading a file
   -------------------------------------------------------------------------- */

async function loadFile(path, options = {}) {
  if (typeof path !== "string" || !path.trim()) return;

  const requestId = ++state.requestId;
  const name = displayName(path);
  setLoading(true);
  clearNotice();
  closeRecent();

  try {
    const markdown = await invoke("read_markdown_file", { path });
    if (requestId !== state.requestId) return;

    const text = typeof markdown === "string" ? markdown : String(markdown ?? "");
    await renderMarkdown(text);
    if (requestId !== state.requestId) return;

    state.currentPath = path;
    updateFileBadge(path);
    addRecent(path);
    if (options.history !== false) recordHistory(path);
    elements.dropZone.scrollTop = 0;
    startWatching();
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

/* --------------------------------------------------------------------------
   Navigation history (in-memory, per session)
   -------------------------------------------------------------------------- */

function recordHistory(path) {
  if (state.historyIndex < state.history.length - 1) {
    state.history.length = state.historyIndex + 1;
  }
  if (state.history[state.historyIndex] !== path) {
    state.history.push(path);
    state.historyIndex = state.history.length - 1;
  }
  updateHistoryButtons();
}

function updateHistoryButtons() {
  elements.backButton.disabled = state.historyIndex <= 0;
  elements.forwardButton.disabled = state.historyIndex >= state.history.length - 1;
}

function navigateHistory(index) {
  state.historyIndex = index;
  updateHistoryButtons();
  const path = state.history[index];
  if (!path) return;
  void loadFile(path, { history: false });
}

function goBack() {
  if (state.historyIndex <= 0) return;
  navigateHistory(state.historyIndex - 1);
}

function goForward() {
  if (state.historyIndex >= state.history.length - 1) return;
  navigateHistory(state.historyIndex + 1);
}

/* --------------------------------------------------------------------------
   Live file watching
   -------------------------------------------------------------------------- */

function stopWatching() {
  if (state.watchTimer !== null) {
    clearInterval(state.watchTimer);
    state.watchTimer = null;
  }
}

function startWatching() {
  stopWatching();
  if (!state.currentPath) return;

  state.watchTimer = setInterval(() => {
    void pollFile();
  }, WATCH_INTERVAL_MS);
}

async function pollFile() {
  const path = state.currentPath;
  if (!path) return;

  try {
    const content = await invoke("read_markdown_file", { path });
    if (path !== state.currentPath) return;

    const text = typeof content === "string" ? content : String(content ?? "");
    if (text === state.renderedText) return;

    const scrollTop = elements.dropZone.scrollTop;
    await renderMarkdown(text);
    elements.dropZone.scrollTop = scrollTop;
    updateTocActive();
  } catch {
    // The file may be temporarily locked or deleted; poll silently and retry.
  }
}

/* --------------------------------------------------------------------------
   Table of contents
   -------------------------------------------------------------------------- */

function slugify(text) {
  const slug = String(text)
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s-]/gu, "")
    .replace(/\s+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-+|-+$/g, "");
  return slug || "section";
}

function collectHeadings() {
  const used = new Set();
  const headings = [];

  elements.viewer.querySelectorAll("h1, h2, h3").forEach((heading) => {
    let id = heading.getAttribute("id");
    if (!id || used.has(id)) {
      const base = id || slugify(heading.textContent);
      let candidate = base;
      let counter = 2;
      while (used.has(candidate)) {
        candidate = `${base}-${counter}`;
        counter += 1;
      }
      id = candidate;
      heading.setAttribute("id", id);
    }
    used.add(id);
    headings.push({
      id,
      level: Number(heading.tagName[1]),
      text: heading.textContent.trim(),
      element: heading,
    });
  });

  return headings;
}

function buildToc() {
  const headings = collectHeadings();
  elements.tocList.innerHTML = "";
  state.headings = headings;

  if (
    headings.length === 0 ||
    elements.viewer.classList.contains("is-empty")
  ) {
    elements.toc.hidden = true;
    return;
  }

  elements.toc.hidden = false;

  for (const heading of headings) {
    const item = document.createElement("button");
    item.type = "button";
    item.className = `toc__item toc__item--level-${heading.level}`;
    item.dataset.tocId = heading.id;
    item.title = heading.text;
    item.textContent = heading.text;
    elements.tocList.appendChild(item);
  }

  updateTocActive();
}

function setTocActive(id) {
  elements.tocList.querySelectorAll(".toc__item").forEach((item) => {
    item.classList.toggle("is-active", item.dataset.tocId === id);
  });
}

function updateTocActive() {
  if (!state.headings.length) return;
  const containerTop = elements.dropZone.getBoundingClientRect().top;
  let activeId = null;

  for (const heading of state.headings) {
    if (heading.element.getBoundingClientRect().top - containerTop <= 96) {
      activeId = heading.id;
    }
  }

  setTocActive(activeId);
}

function setTocCollapsed(collapsed) {
  elements.toc.classList.toggle("is-collapsed", collapsed);
  elements.tocToggle.textContent = collapsed ? "»" : "Свернуть";
  elements.tocToggle.setAttribute("aria-expanded", String(!collapsed));
  elements.tocToggle.setAttribute(
    "aria-label",
    collapsed ? "Развернуть содержание" : "Свернуть содержание",
  );
}

function scrollToHeading(heading) {
  heading.scrollIntoView({
    behavior: reducedMotion.matches ? "auto" : "smooth",
    block: "start",
  });
}

/* --------------------------------------------------------------------------
   Page search
   -------------------------------------------------------------------------- */

function clearSearchState() {
  state.searchTerm = "";
  state.searchMatches = [];
  state.searchIndex = 0;
  elements.searchInput.value = "";
  elements.searchCount.textContent = "";
  elements.search.hidden = true;
}

function restoreCleanContent() {
  if (state.cleanHtml !== null) {
    elements.viewer.innerHTML = state.cleanHtml;
  }
}

function closeSearch() {
  clearSearchState();
  restoreCleanContent();
}

function openSearch() {
  elements.search.hidden = false;
  elements.searchInput.value = state.searchTerm;
  elements.searchInput.select();
  elements.searchInput.focus();
  if (state.searchTerm) {
    performSearch(state.searchTerm);
  } else {
    elements.searchCount.textContent = "";
  }
}

function matchInNode(textNode, termLower, termLength, marks) {
  const text = textNode.nodeValue;
  const lower = text.toLowerCase();

  const positions = [];
  let index = lower.indexOf(termLower);
  while (index !== -1) {
    positions.push(index);
    index = lower.indexOf(termLower, index + termLength);
  }
  if (positions.length === 0) return;

  const parent = textNode.parentNode;
  const fragment = document.createDocumentFragment();
  let cursor = 0;

  for (const start of positions) {
    if (start > cursor) {
      fragment.appendChild(document.createTextNode(text.slice(cursor, start)));
    }
    const mark = document.createElement("mark");
    mark.className = "search-mark";
    mark.textContent = text.slice(start, start + termLength);
    fragment.appendChild(mark);
    marks.push(mark);
    cursor = start + termLength;
  }

  if (cursor < text.length) {
    fragment.appendChild(document.createTextNode(text.slice(cursor)));
  }

  parent.replaceChild(fragment, textNode);
}

function highlightMatches(term) {
  const termLower = term.toLowerCase();
  const marks = [];
  const walker = document.createTreeWalker(
    elements.viewer,
    NodeFilter.SHOW_TEXT,
    {
      acceptNode(node) {
        const value = node.nodeValue;
        if (!value || !value.trim()) return NodeFilter.FILTER_REJECT;
        if (node.parentElement?.closest(".code-copy, .mermaid-block")) {
          return NodeFilter.FILTER_REJECT;
        }
        return NodeFilter.FILTER_ACCEPT;
      },
    },
  );

  // Collect text nodes first, then process each exactly once (matching is
  // non-destructive for sibling nodes, and `matchInNode` handles every
  // occurrence within a single node in one pass).
  const nodes = [];
  let node = walker.nextNode();
  while (node) {
    nodes.push(node);
    node = walker.nextNode();
  }

  for (const node of nodes) {
    matchInNode(node, termLower, termLower.length, marks);
  }

  state.searchMatches = marks;
}

function updateSearchCount() {
  const total = state.searchMatches.length;
  elements.searchCount.textContent = total ? `${state.searchIndex + 1} из ${total}` : "";
}

function focusSearchMatch() {
  state.searchMatches.forEach((mark, index) => {
    mark.classList.toggle("is-active", index === state.searchIndex);
  });
  const current = state.searchMatches[state.searchIndex];
  if (current) {
    current.scrollIntoView({
      behavior: reducedMotion.matches ? "auto" : "smooth",
      block: "center",
    });
  }
}

function performSearch(term) {
  const query = term.trim();
  restoreCleanContent();
  state.searchMatches = [];
  state.searchIndex = 0;
  state.searchTerm = query || "";

  if (!query) {
    updateSearchCount();
    return;
  }

  highlightMatches(query);
  if (state.searchMatches.length === 0) {
    updateSearchCount();
    return;
  }

  updateSearchCount();
  focusSearchMatch();
}

function navigateSearch(delta) {
  const total = state.searchMatches.length;
  if (total === 0) return;
  state.searchIndex = (state.searchIndex + delta + total) % total;
  updateSearchCount();
  focusSearchMatch();
}

/* --------------------------------------------------------------------------
   Copy code to clipboard
   -------------------------------------------------------------------------- */

function codeBlockText(pre) {
  const code = pre.querySelector("code");
  if (code) return code.textContent;
  const clone = pre.cloneNode(true);
  clone.querySelector(".code-copy")?.remove();
  return clone.textContent;
}

async function copyCode(button) {
  const pre = button.closest("pre");
  const text = codeBlockText(pre);

  try {
    await navigator.clipboard.writeText(text);
    flashCopyFeedback(button);
  } catch {
    const ok = legacyCopy(text);
    if (ok) {
      flashCopyFeedback(button);
    } else {
      showError("Не удалось скопировать код.");
    }
  }
}

function legacyCopy(text) {
  const textarea = document.createElement("textarea");
  textarea.value = text;
  textarea.setAttribute("readonly", "");
  textarea.style.position = "fixed";
  textarea.style.opacity = "0";
  document.body.appendChild(textarea);
  textarea.select();
  let ok = false;
  try {
    ok = document.execCommand("copy");
  } catch {
    ok = false;
  }
  textarea.remove();
  return ok;
}

function flashCopyFeedback(button) {
  if (copyFeedbackTimer !== null) clearTimeout(copyFeedbackTimer);
  button.classList.add("is-copied");
  button.textContent = "Скопировано";
  copyFeedbackTimer = setTimeout(() => {
    button.classList.remove("is-copied");
    button.textContent = "Копировать";
    copyFeedbackTimer = null;
  }, 1500);
}

/* --------------------------------------------------------------------------
   Drag-and-drop and "open with" (Finder)
   -------------------------------------------------------------------------- */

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

/* --------------------------------------------------------------------------
   Focus (reading) mode and print
   -------------------------------------------------------------------------- */

function setFocusMode(enabled) {
  state.focusMode = enabled;
  document.body.classList.toggle("is-focus", enabled);
  elements.focusToggle.setAttribute("aria-pressed", String(enabled));
  elements.focusToggle.title = enabled
    ? "Выйти из режима чтения"
    : "Режим чтения";
  elements.focusExit.hidden = !enabled;
}

function toggleFocusMode() {
  setFocusMode(!state.focusMode);
}

function printDocument() {
  window.print();
}

/* --------------------------------------------------------------------------
   Events
   -------------------------------------------------------------------------- */

function bindEvents() {
  for (const button of elements.openButtons) {
    button.addEventListener("click", () => {
      void chooseFile();
    });
  }

  elements.noticeClose.addEventListener("click", clearNotice);

  elements.themeToggle.addEventListener("click", cycleTheme);

  elements.backButton.addEventListener("click", goBack);
  elements.forwardButton.addEventListener("click", goForward);
  elements.printButton.addEventListener("click", printDocument);
  elements.focusToggle.addEventListener("click", toggleFocusMode);
  elements.focusExit.addEventListener("click", () => setFocusMode(false));

  elements.recentButton.addEventListener("click", (event) => {
    event.stopPropagation();
    toggleRecent();
  });

  elements.recentList.addEventListener("click", (event) => {
    const item = event.target.closest(".recent-menu__item");
    if (!item) return;
    closeRecent();
    void loadFile(item.dataset.path);
  });

  elements.recentClear.addEventListener("click", clearRecent);

  elements.tocToggle.addEventListener("click", () => {
    setTocCollapsed(!elements.toc.classList.contains("is-collapsed"));
  });

  elements.tocList.addEventListener("click", (event) => {
    const item = event.target.closest(".toc__item");
    if (!item) return;
    const heading = elements.viewer.querySelector(
      `[id="${CSS.escape(item.dataset.tocId)}"]`,
    );
    if (heading) scrollToHeading(heading);
  });

  elements.searchClose.addEventListener("click", () => {
    closeSearch();
  });

  elements.searchInput.addEventListener("input", () => {
    state.searchTerm = elements.searchInput.value;
    performSearch(state.searchTerm);
  });

  elements.searchInput.addEventListener("keydown", (event) => {
    if (event.key === "Enter") {
      event.preventDefault();
      navigateSearch(event.shiftKey ? -1 : 1);
    } else if (event.key === "Escape") {
      event.preventDefault();
      closeSearch();
    }
  });

  elements.dropZone.addEventListener(
    "scroll",
    () => {
      if (tocRaf !== null) return;
      tocRaf = requestAnimationFrame(() => {
        tocRaf = null;
        updateTocActive();
      });
    },
    { passive: true },
  );

  elements.viewer.addEventListener("click", (event) => {
    const copyButton = event.target.closest(".code-copy");
    if (copyButton) {
      event.preventDefault();
      void copyCode(copyButton);
      return;
    }

    const link = event.target.closest("a[data-external]");
    if (!link) return;
    event.preventDefault();
    const href = link.getAttribute("href") ?? "";
    if (href) void openExternal(href);
  });

  window.addEventListener("keydown", (event) => {
    const modifier = event.metaKey || event.ctrlKey;
    const plain = !event.altKey && !event.shiftKey;

    if (modifier && plain && event.code === "KeyO") {
      event.preventDefault();
      void chooseFile();
      return;
    }

    if (modifier && plain && event.code === "KeyF") {
      event.preventDefault();
      openSearch();
      return;
    }

    if (modifier && event.shiftKey && !event.altKey && event.code === "KeyF") {
      event.preventDefault();
      toggleFocusMode();
      return;
    }

    if (event.key === "Escape") {
      if (!elements.search.hidden) {
        event.preventDefault();
        closeSearch();
      } else if (!elements.recentMenu.hidden) {
        closeRecent();
      } else if (state.focusMode) {
        setFocusMode(false);
      }
    }
  });

  document.addEventListener("click", (event) => {
    if (!elements.recentHolder.contains(event.target)) {
      closeRecent();
    }
  });

  window.addEventListener(
    "beforeunload",
    () => {
      unlistenDragDrop?.();
      unlistenFileOpened?.();
      stopWatching();
      if (copyFeedbackTimer !== null) clearTimeout(copyFeedbackTimer);
    },
    { once: true },
  );
}

function init() {
  document.head.appendChild(highlightStyle);
  configureShortcutHint();
  applyTheme(themePreference());
  if (typeof darkScheme.addEventListener === "function") {
    darkScheme.addEventListener("change", onSystemSchemeChange);
  } else {
    darkScheme.addListener(onSystemSchemeChange);
  }
  bindEvents();
  renderRecent();
  updateHistoryButtons();
  setFocusMode(false);
  void setupNativeDragAndDrop();
  void setupFileOpened();
}

init();
