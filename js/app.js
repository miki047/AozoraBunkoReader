"use strict";

/* 青空リーダー試作: 一覧・検索・リーダー・設定保存（localStorage） */

const STORAGE_KEYS = {
  settings: "aozora-reader:settings",
  progress: "aozora-reader:progress",   // { [workId]: { ratio, updatedAt } }
  bookmarks: "aozora-reader:bookmarks"  // { [workId]: { ratio, updatedAt } }
};
const FONT_MIN = 15;
const FONT_MAX = 26;
const FONT_DEFAULT = 18;

const els = {
  progressBar: document.getElementById("progress-bar"),
  backBtn: document.getElementById("back-btn"),
  headerHeading: document.getElementById("header-heading"),
  headerSub: document.getElementById("header-sub"),
  themeBtn: document.getElementById("theme-btn"),
  listView: document.getElementById("list-view"),
  readerView: document.getElementById("reader-view"),
  searchInput: document.getElementById("search-input"),
  listCount: document.getElementById("list-count"),
  workList: document.getElementById("work-list"),
  noResults: document.getElementById("no-results"),
  readerTitle: document.getElementById("reader-title"),
  readerAuthor: document.getElementById("reader-author"),
  readerMeta: document.getElementById("reader-meta"),
  readerBody: document.getElementById("reader-body"),
  attribution: document.getElementById("reader-attribution"),
  fontDec: document.getElementById("font-dec"),
  fontInc: document.getElementById("font-inc"),
  fontSizeLabel: document.getElementById("font-size-label"),
  bookmarkBtn: document.getElementById("bookmark-btn"),
  jumpBookmarkBtn: document.getElementById("jump-bookmark-btn")
};

function loadJson(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch (e) {
    return fallback;
  }
}
function saveJson(key, value) {
  try { localStorage.setItem(key, JSON.stringify(value)); } catch (e) { /* 保存できない環境では無視 */ }
}

const settings = Object.assign(
  { theme: null, fontSize: FONT_DEFAULT },
  loadJson(STORAGE_KEYS.settings, {})
);
let progress = loadJson(STORAGE_KEYS.progress, {});
let bookmarks = loadJson(STORAGE_KEYS.bookmarks, {});
let currentWork = null;
let saveTimer = null;

/* ---------- テーマ・文字サイズ ---------- */
function applyTheme() {
  const prefersDark = window.matchMedia("(prefers-color-scheme: dark)").matches;
  const theme = settings.theme || (prefersDark ? "dark" : "light");
  document.documentElement.dataset.theme = theme;
  els.themeBtn.textContent = theme === "dark" ? "☀️" : "🌙";
  document.querySelector('meta[name="theme-color"]')
    .setAttribute("content", theme === "dark" ? "#17181c" : "#f7f3ea");
}
function applyFontSize() {
  settings.fontSize = Math.min(FONT_MAX, Math.max(FONT_MIN, settings.fontSize));
  document.documentElement.style.setProperty("--reader-font-size", settings.fontSize + "px");
  els.fontSizeLabel.textContent = settings.fontSize + "px";
}
function persistSettings() { saveJson(STORAGE_KEYS.settings, settings); }

els.themeBtn.addEventListener("click", () => {
  const current = document.documentElement.dataset.theme;
  settings.theme = current === "dark" ? "light" : "dark";
  persistSettings();
  applyTheme();
});
els.fontDec.addEventListener("click", () => { settings.fontSize -= 1; applyFontSize(); persistSettings(); });
els.fontInc.addEventListener("click", () => { settings.fontSize += 1; applyFontSize(); persistSettings(); });

/* ---------- 本文レンダリング（ルビ・傍点） ---------- */
function escapeHtml(s) {
  return s.replace(/[&<>"']/g, (c) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  }[c]));
}
// 記法: ｜文字列《よみ》 / 漢字《よみ》 / *傍点* / <br> のみ許可
function renderInline(text) {
  let html = escapeHtml(text);
  html = html.replace(/&lt;br&gt;/g, "<br>");
  html = html.replace(/｜([^《]+)《([^》]+)》/g, "<ruby>$1<rt>$2</rt></ruby>");
  html = html.replace(/([一-龯々ヶヵ]+)《([^》]+)》/g, "<ruby>$1<rt>$2</rt></ruby>");
  html = html.replace(/\*([^*]+)\*/g, '<em class="boten">$1</em>');
  return html;
}
function plainTextLength(work) {
  return work.paragraphs.reduce((sum, p) => {
    const t = typeof p === "string" ? p : (p.h || p.sign || p.end || "");
    return sum + t.replace(/《[^》]*》/g, "").replace(/[｜*]/g, "").replace(/<br>/g, "").length;
  }, 0);
}

/* ---------- 一覧 ---------- */
function normalize(s) {
  return (s || "").toLowerCase().replace(/[\s　]/g, "");
}
function renderList() {
  const q = normalize(els.searchInput.value);
  const filtered = WORKS.filter((w) => {
    if (!q) return true;
    return [w.title, w.titleReading, w.author, w.authorReading]
      .some((f) => normalize(f).includes(q));
  });
  els.listCount.textContent = q
    ? filtered.length + "作品が見つかりました"
    : "収録作品 " + WORKS.length + "作品（試作）";
  els.noResults.classList.toggle("hidden", filtered.length > 0);
  els.workList.innerHTML = "";

  filtered.forEach((work) => {
    const p = progress[work.id];
    const ratio = p && typeof p.ratio === "number" ? p.ratio : 0;
    const pct = Math.round(ratio * 100);
    const hasBookmark = Boolean(bookmarks[work.id]);
    const chars = plainTextLength(work);

    const card = document.createElement("article");
    card.className = "work-card";
    card.innerHTML =
      "<h2>" + escapeHtml(work.title) + "</h2>" +
      '<p class="author">' + escapeHtml(work.author) + "</p>" +
      '<p class="meta">' + escapeHtml(work.orthography) + " ／ 約" + chars.toLocaleString("ja-JP") + "字" +
      (hasBookmark ? " ／ 🔖 しおりあり" : "") + "<br>初出：" + escapeHtml(work.firstPublication) + "</p>" +
      (ratio > 0
        ? '<div class="progress-track"><div class="progress-fill" style="width:' + pct + '%"></div></div>' +
          '<p class="progress-label">' + (pct >= 99 ? "読了" : pct + "% まで読んでいます") + "</p>"
        : "") +
      '<div class="card-actions">' +
      '<button type="button" class="primary-btn" data-open="' + work.id + '">' +
      (ratio > 0.01 && pct < 99 ? "続きから読む" : "読む") + "</button>" +
      (ratio > 0
        ? '<button type="button" class="ghost-btn" data-restart="' + work.id + '">最初から</button>'
        : "") +
      "</div>";
    els.workList.appendChild(card);
  });

  els.workList.querySelectorAll("[data-open]").forEach((btn) => {
    btn.addEventListener("click", () => openWork(btn.dataset.open, false));
  });
  els.workList.querySelectorAll("[data-restart]").forEach((btn) => {
    btn.addEventListener("click", () => openWork(btn.dataset.restart, true));
  });
}
els.searchInput.addEventListener("input", renderList);

/* ---------- リーダー ---------- */
function scrollRatio() {
  const max = document.documentElement.scrollHeight - window.innerHeight;
  if (max <= 0) return 0;
  return Math.min(1, Math.max(0, window.scrollY / max));
}
function scrollToRatio(ratio) {
  const max = document.documentElement.scrollHeight - window.innerHeight;
  window.scrollTo(0, Math.max(0, ratio * max));
}
function updateProgressBar() {
  els.progressBar.style.width = currentWork ? (scrollRatio() * 100) + "%" : "0";
}
function saveProgress() {
  if (!currentWork) return;
  progress[currentWork.id] = { ratio: scrollRatio(), updatedAt: Date.now() };
  saveJson(STORAGE_KEYS.progress, progress);
}
window.addEventListener("scroll", () => {
  if (!currentWork) return;
  updateProgressBar();
  clearTimeout(saveTimer);
  saveTimer = setTimeout(saveProgress, 250);
}, { passive: true });
window.addEventListener("pagehide", saveProgress);
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "hidden") saveProgress();
});

function updateBookmarkUi() {
  const has = currentWork && Boolean(bookmarks[currentWork.id]);
  els.bookmarkBtn.setAttribute("aria-pressed", has ? "true" : "false");
  els.bookmarkBtn.textContent = has ? "🔖 しおり済み" : "🔖 しおり";
  els.jumpBookmarkBtn.classList.toggle("hidden", !has);
}
els.bookmarkBtn.addEventListener("click", () => {
  if (!currentWork) return;
  if (bookmarks[currentWork.id]) {
    delete bookmarks[currentWork.id];
  } else {
    bookmarks[currentWork.id] = { ratio: scrollRatio(), updatedAt: Date.now() };
  }
  saveJson(STORAGE_KEYS.bookmarks, bookmarks);
  updateBookmarkUi();
});
els.jumpBookmarkBtn.addEventListener("click", () => {
  if (currentWork && bookmarks[currentWork.id]) {
    scrollToRatio(bookmarks[currentWork.id].ratio);
  }
});

function openWork(id, restart) {
  const work = WORKS.find((w) => w.id === id);
  if (!work) return;
  currentWork = work;

  els.readerTitle.textContent = work.title;
  els.readerAuthor.textContent = work.author;
  els.readerMeta.textContent =
    work.orthography + " ／ 初出：" + work.firstPublication;
  els.headerHeading.textContent = work.title;
  els.headerSub.textContent = work.author;

  els.readerBody.innerHTML = work.paragraphs.map((p) => {
    if (typeof p === "string") {
      const noIndent = p.startsWith("「") || p.startsWith("――");
      return '<p' + (noIndent ? ' class="no-indent"' : "") + ">" + renderInline(p) + "</p>";
    }
    if (p.h) return "<h3>" + escapeHtml(p.h) + "</h3>";
    if (p.sign) return '<p class="sign">' + renderInline(p.sign) + "</p>";
    if (p.end) return '<p class="end-mark">' + escapeHtml(p.end) + "</p>";
    return "";
  }).join("");

  els.attribution.innerHTML =
    "<h3>出典・底本</h3>" +
    "<p>本文は青空文庫の公式XHTML版をもとに転記しました（著作権の切れた作品）。</p>" +
    "<p>図書カード No." + escapeHtml(work.cardNo) + "：<a href=\"" + work.cardUrl +
      "\" target=\"_blank\" rel=\"noopener\">" + work.cardUrl + "</a></p>" +
    "<p>本文ファイル：<a href=\"" + work.sourceUrl +
      "\" target=\"_blank\" rel=\"noopener\">" + work.sourceUrl + "</a></p>" +
    "<p>底本：" + escapeHtml(work.baseText) + "</p>" +
    "<p>入力：" + escapeHtml(work.inputBy) + " ／ 校正：" + escapeHtml(work.proofBy) + "</p>" +
    (work.note ? "<p>" + escapeHtml(work.note) + "</p>" : "") +
    "<p>このファイルは、インターネットの図書館、青空文庫（https://www.aozora.gr.jp/）で作られました。入力、校正、制作にあたったのは、ボランティアの皆さんです。</p>";

  els.listView.classList.add("hidden");
  els.readerView.classList.remove("hidden");
  els.backBtn.classList.remove("hidden");
  updateBookmarkUi();
  document.title = work.title + "（" + work.author + "）｜青空リーダー";

  const saved = !restart && progress[work.id] ? progress[work.id].ratio : 0;
  requestAnimationFrame(() => {
    scrollToRatio(saved || 0);
    updateProgressBar();
  });
  if (location.hash !== "#" + work.id) {
    history.pushState({ workId: work.id }, "", "#" + work.id);
  }
}

function closeWork() {
  saveProgress();
  currentWork = null;
  els.readerView.classList.add("hidden");
  els.listView.classList.remove("hidden");
  els.backBtn.classList.add("hidden");
  els.headerHeading.textContent = "青空リーダー";
  els.headerSub.textContent = "青空文庫・スマホ用試作";
  document.title = "青空リーダー（試作）";
  els.progressBar.style.width = "0";
  renderList();
  window.scrollTo(0, 0);
}
els.backBtn.addEventListener("click", () => {
  if (location.hash) history.back();
  else closeWork();
});
window.addEventListener("popstate", () => {
  const id = location.hash.replace("#", "");
  if (id && WORKS.some((w) => w.id === id)) openWork(id, false);
  else if (currentWork) closeWork();
});

/* ---------- 初期化 ---------- */
applyTheme();
applyFontSize();
renderList();
const initialId = location.hash.replace("#", "");
if (initialId && WORKS.some((w) => w.id === initialId)) {
  openWork(initialId, false);
}

if ("serviceWorker" in navigator && location.protocol.startsWith("http")) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("sw.js").catch(() => { /* 試作のため失敗しても続行 */ });
  });
}
