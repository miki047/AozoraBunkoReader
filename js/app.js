"use strict";

/* 青空リーダー: 全作品検索・お気に入り・リーダー（カタログ data/catalog.json 駆動） */

const STORAGE_KEYS = {
  settings: "aozora-reader:settings",
  progress: "aozora-reader:progress",       // { [workId]: { ratio, updatedAt } }
  bookmarks: "aozora-reader:bookmarks",     // { [workId]: { ratio, updatedAt } }
  favorites: "aozora-reader:favorites",     // { [workId]: { snapshot, addedAt } } 別個保存
  textCacheMeta: "aozora-reader:text-cache-meta" // { [url]: { id, lastUsedAt } }
};
const FONT_MIN = 15;
const FONT_MAX = 26;
const FONT_DEFAULT = 18;
const PAGE_SIZE = 100;
const TEXT_CACHE_NAME = "aozora-texts-v1";
const TEXT_CACHE_LIMIT = 50; // 本文キャッシュの保存作品数上限（古いものから削除）
const TEXT_MIRROR_BASE = "https://raw.githubusercontent.com/aozorahack/aozorabunko_text/master/cards/";
const AOZORA_BASE = "https://www.aozora.gr.jp/cards/";

// 同梱3作品（js/works.js）: 数値ID → 旧ID
const BUNDLED_IDS = { 92: "kumo-no-ito", 43754: "chumon-no-oi-ryoriten", 424: "lemon" };
const LEGACY_HASH = { "kumo-no-ito": 92, "chumon-no-oi-ryoriten": 43754, "lemon": 424 };

// おすすめ（著名作品の図書カードID。カタログに無いIDはスキップ）
const RECOMMENDED_IDS = [
  789,   // 吾輩は猫である（夏目漱石）
  773,   // こころ（夏目漱石）
  752,   // 坊っちゃん（夏目漱石）
  43737, // 銀河鉄道の夜（宮沢賢治）
  92,    // 蜘蛛の糸（芥川龍之介）
  127,   // 羅生門（芥川龍之介）
  424,   // 檸檬（梶井基次郎）
  43754, // 注文の多い料理店（宮沢賢治）
  301,   // 人間失格（太宰治）
  1567   // 走れメロス（太宰治）
];

const els = {
  progressBar: document.getElementById("progress-bar"),
  backBtn: document.getElementById("back-btn"),
  headerHeading: document.getElementById("header-heading"),
  headerSub: document.getElementById("header-sub"),
  favBtn: document.getElementById("fav-btn"),
  favBtnStar: document.getElementById("fav-btn-star"),
  favBtnBadge: document.getElementById("fav-btn-badge"),
  searchView: document.getElementById("search-view"),
  favView: document.getElementById("fav-view"),
  readerView: document.getElementById("reader-view"),
  searchForm: document.getElementById("search-form"),
  titleInput: document.getElementById("title-input"),
  authorInput: document.getElementById("author-input"),
  charsPreset: document.getElementById("chars-preset"),
  charsMin: document.getElementById("chars-min"),
  charsMax: document.getElementById("chars-max"),
  searchClear: document.getElementById("search-clear"),
  catalogStatus: document.getElementById("catalog-status"),
  searchCount: document.getElementById("search-count"),
  homeSections: document.getElementById("home-sections"),
  recentSection: document.getElementById("recent-section"),
  recentList: document.getElementById("recent-list"),
  recommendedSection: document.getElementById("recommended-section"),
  recommendedList: document.getElementById("recommended-list"),
  homeGuide: document.getElementById("home-guide"),
  resultsSection: document.getElementById("results-section"),
  resultsList: document.getElementById("results-list"),
  noResults: document.getElementById("no-results"),
  moreBtn: document.getElementById("more-btn"),
  catalogMeta: document.getElementById("catalog-meta"),
  favCount: document.getElementById("fav-count"),
  favList: document.getElementById("fav-list"),
  favEmpty: document.getElementById("fav-empty"),
  readerTitle: document.getElementById("reader-title"),
  readerSubtitle: document.getElementById("reader-subtitle"),
  readerAuthor: document.getElementById("reader-author"),
  readerMeta: document.getElementById("reader-meta"),
  readerStatus: document.getElementById("reader-status"),
  readerBody: document.getElementById("reader-body"),
  attribution: document.getElementById("reader-attribution"),
  fontDec: document.getElementById("font-dec"),
  fontInc: document.getElementById("font-inc"),
  fontSizeLabel: document.getElementById("font-size-label"),
  readerFavBtn: document.getElementById("reader-fav-btn"),
  bookmarkBtn: document.getElementById("bookmark-btn"),
  jumpBookmarkBtn: document.getElementById("jump-bookmark-btn"),
  readerToolbar: document.getElementById("reader-toolbar"),
  toolbarFab: document.getElementById("toolbar-fab")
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
function escapeHtml(s) {
  return String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  }[c]));
}

/* ---------- 状態 ---------- */
const settings = Object.assign(
  { theme: null, fontSize: FONT_DEFAULT },
  loadJson(STORAGE_KEYS.settings, {})
);
let progress = loadJson(STORAGE_KEYS.progress, {});
let bookmarks = loadJson(STORAGE_KEYS.bookmarks, {});
let favorites = loadJson(STORAGE_KEYS.favorites, {});
if (!favorites || typeof favorites !== "object" || Array.isArray(favorites)) favorites = {};

let catalog = null;            // { works: [], byId: Map, total, generatedAt, ... }
let catalogState = "loading";  // loading | ready | error
let currentView = "search";    // search | fav | reader
let lastListRoute = "#/";      // リーダーから戻る先
let currentWork = null;        // リーダー表示中の作品情報
let readerReady = false;       // 本文描画＋スクロール復元が済んだか（進捗保存の可否）
let readerToken = 0;           // 非同期読み込みの競合防止
let pendingRestartId = null;
let saveTimer = null;
let searchResults = [];
let searchShown = PAGE_SIZE;
let lastSearchKey = null;
let readerWaitingCatalog = false;
const listScrollY = { search: 0, fav: 0 };

/* 旧ID（kumo-no-ito等）の進捗・しおりを数値IDへ移行 */
function migrateLegacyStorage() {
  let changed = false;
  Object.keys(LEGACY_HASH).forEach((oldId) => {
    const newId = String(LEGACY_HASH[oldId]);
    [progress, bookmarks].forEach((store) => {
      if (store[oldId]) {
        if (!store[newId]) store[newId] = store[oldId];
        delete store[oldId];
        changed = true;
      }
    });
  });
  if (changed) {
    saveJson(STORAGE_KEYS.progress, progress);
    saveJson(STORAGE_KEYS.bookmarks, bookmarks);
  }
}

/* ---------- テーマ・文字サイズ ---------- */
function applyTheme() {
  const prefersDark = window.matchMedia("(prefers-color-scheme: dark)").matches;
  const theme = settings.theme || (prefersDark ? "dark" : "light");
  document.documentElement.dataset.theme = theme;
  document.querySelectorAll(".theme-toggle").forEach((btn) => {
    const inToolbar = btn.classList.contains("tool-btn");
    btn.textContent = inToolbar
      ? (theme === "dark" ? "☀️" : "🌙")
      : (theme === "dark" ? "☀️ ライトモード" : "🌙 ダークモード");
    btn.setAttribute("aria-pressed", theme === "dark" ? "true" : "false");
  });
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute("content", theme === "dark" ? "#17181c" : "#f7f3ea");
}
function applyFontSize() {
  settings.fontSize = Math.min(FONT_MAX, Math.max(FONT_MIN, settings.fontSize));
  document.documentElement.style.setProperty("--reader-font-size", settings.fontSize + "px");
  els.fontSizeLabel.textContent = settings.fontSize + "px";
}
function persistSettings() { saveJson(STORAGE_KEYS.settings, settings); }

document.querySelectorAll(".theme-toggle").forEach((btn) => {
  btn.addEventListener("click", () => {
    settings.theme = document.documentElement.dataset.theme === "dark" ? "light" : "dark";
    persistSettings();
    applyTheme();
  });
});
els.fontDec.addEventListener("click", () => { settings.fontSize -= 1; applyFontSize(); persistSettings(); });
els.fontInc.addEventListener("click", () => { settings.fontSize += 1; applyFontSize(); persistSettings(); });

/* ---------- 検索用の正規化 ---------- */
// 小文字化・空白除去・カタカナ→ひらがな
function normalizeText(s) {
  return String(s || "")
    .toLowerCase()
    .replace(/[\s　]+/g, "")
    .replace(/[ァ-ヶ]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0x60));
}

/* ---------- 同梱作品のメタ情報 ---------- */
function bundledWork(id) {
  const legacyId = BUNDLED_IDS[id];
  if (!legacyId || typeof WORKS === "undefined") return null;
  return WORKS.find((w) => w.id === legacyId) || null;
}
function plainTextLength(work) {
  return work.paragraphs.reduce((sum, p) => {
    const t = typeof p === "string" ? p : (p.h || p.sign || p.end || "");
    return sum + t.replace(/《[^》]*》/g, "").replace(/[｜*]/g, "").replace(/<br>/g, "").length;
  }, 0);
}
// カタログ未読込でも使えるよう、同梱作品からカード用情報を組み立てる
function bundledMeta(id) {
  const w = bundledWork(id);
  if (!w) return null;
  const cardPerson = (w.cardUrl.match(/cards\/([^/]+)\//) || [])[1] || null;
  const xhtmlPath = w.sourceUrl.replace(/^https:\/\/www\.aozora\.gr\.jp\/cards\//, "");
  return {
    id: id,
    title: w.title,
    subtitle: "",
    authorsDisplay: w.author,
    chars: plainTextLength(w),
    ortho: w.orthography,
    copyright: 0,
    textPath: null,
    cardPerson: cardPerson,
    firstPublication: w.firstPublication,
    xhtmlPath: xhtmlPath === w.sourceUrl ? null : xhtmlPath
  };
}

/* ---------- URL組み立て ---------- */
function cardUrl(work) {
  if (!work || !work.cardPerson) return null;
  return AOZORA_BASE + encodeURIComponent(work.cardPerson) + "/card" + work.id + ".html";
}
function xhtmlUrl(work) {
  if (!work || !work.xhtmlPath) return null;
  return AOZORA_BASE + String(work.xhtmlPath).split("/").map(encodeURIComponent).join("/");
}
function textUrl(work) {
  if (!work || !work.textPath) return null;
  const parts = String(work.textPath).split("/");
  const person = parts[0];
  const basename = parts[parts.length - 1];
  return TEXT_MIRROR_BASE + encodeURIComponent(person) + "/files/" +
    encodeURIComponent(basename) + "/" + encodeURIComponent(basename) + ".txt";
}
function textPathPerson(work) {
  return work && work.textPath ? String(work.textPath).split("/")[0] : null;
}

/* ---------- お気に入り（別個保存） ---------- */
function isFavorite(id) {
  return Boolean(favorites[String(id)]);
}
function snapshotOf(work) {
  return {
    id: work.id,
    title: work.title,
    subtitle: work.subtitle || "",
    authorsDisplay: work.authorsDisplay || "",
    chars: typeof work.chars === "number" ? work.chars : null,
    ortho: work.ortho || "",
    copyright: work.copyright ? 1 : 0,
    textPath: work.textPath || null,
    cardPerson: work.cardPerson || null,
    firstPublication: work.firstPublication || "",
    xhtmlPath: work.xhtmlPath || null
  };
}
function toggleFavorite(work) {
  const key = String(work.id);
  if (favorites[key]) {
    delete favorites[key];
  } else {
    favorites[key] = { snapshot: snapshotOf(work), addedAt: Date.now() };
  }
  saveJson(STORAGE_KEYS.favorites, favorites);
  updateFavHeader();
  updateReaderFavBtn();
  if (currentView === "fav") renderFavorites();
  else if (currentView === "search") renderSearchView();
}
function updateFavHeader() {
  const count = Object.keys(favorites).length;
  els.favBtnStar.textContent = currentView === "fav" ? "★" : "☆";
  els.favBtnBadge.textContent = count > 99 ? "99+" : String(count);
  els.favBtnBadge.classList.toggle("hidden", count === 0);
  els.favBtn.setAttribute("aria-label",
    "お気に入り一覧" + (count ? "（" + count + "作品）" : ""));
}
function updateReaderFavBtn() {
  const fav = currentWork ? isFavorite(currentWork.id) : false;
  els.readerFavBtn.textContent = fav ? "★" : "☆";
  els.readerFavBtn.setAttribute("aria-pressed", fav ? "true" : "false");
  els.readerFavBtn.setAttribute("aria-label", fav ? "お気に入りから外す" : "お気に入りに追加");
}
els.favBtn.addEventListener("click", () => { location.hash = "#/fav"; });
els.readerFavBtn.addEventListener("click", () => {
  if (currentWork) toggleFavorite(currentWork);
});

/* ---------- カタログ ---------- */
const ROLE_SUFFIX = { "著者": "", "翻訳者": "（訳）", "校訂者": "（校訂）", "編者": "（編）", "その他": "" };

function normalizeCatalogWork(row, people, orthoList, roleList) {
  const authors = (row[7] || []).map((pair) => {
    const person = people[pair[0]] || ["", ""];
    const role = roleList[pair[1]] || "その他";
    return { personId: pair[0], name: person[0] || "", reading: person[1] || "", role: role };
  });
  const authorsDisplay = authors
    .map((a) => a.name + (ROLE_SUFFIX[a.role] || ""))
    .filter(Boolean)
    .join("、");
  return {
    id: row[0],
    title: row[1] || "",
    titleReading: row[2] || "",
    subtitle: row[3] || "",
    ortho: orthoList[row[4]] || "",
    copyright: row[5] ? 1 : 0,
    chars: typeof row[6] === "number" ? row[6] : null,
    authors: authors,
    authorsDisplay: authorsDisplay,
    textPath: row[8] || null,
    cardPerson: row[9] || null,
    firstPublication: row[10] || "",
    xhtmlPath: row[11] || null,
    titleNorm: normalizeText((row[1] || "") + " " + (row[2] || "") + " " + (row[3] || "")),
    authorNorm: normalizeText(authors.map((a) => a.name + " " + a.reading).join(" "))
  };
}

async function loadCatalog() {
  catalogState = "loading";
  renderCatalogStatus();
  try {
    const res = await fetch("data/catalog.json");
    if (!res.ok) throw new Error("HTTP " + res.status);
    const data = await res.json();
    const people = data.people || {};
    const orthoList = data.ortho || [];
    const roleList = data.roles || [];
    const works = (data.works || []).map((row) =>
      normalizeCatalogWork(row, people, orthoList, roleList));
    const byId = new Map();
    works.forEach((w) => byId.set(w.id, w));
    catalog = {
      works: works,
      byId: byId,
      total: works.length,
      generatedAt: data.generatedAt || "",
      catalogSource: data.catalogSource || ""
    };
    catalogState = "ready";
  } catch (e) {
    catalog = null;
    catalogState = "error";
  }
  renderCatalogStatus();
  renderCatalogMeta();
  if (currentView === "search") renderSearchView();
  else if (currentView === "reader" && readerWaitingCatalog && currentWork) {
    openReader(currentWork.id); // カタログ待ちだったリーダーを再試行
  }
}

function renderCatalogStatus() {
  if (catalogState === "loading") {
    els.catalogStatus.innerHTML = '<span class="spinner" aria-hidden="true"></span>作品カタログを読み込んでいます…';
    els.catalogStatus.classList.remove("hidden");
  } else if (catalogState === "error") {
    els.catalogStatus.innerHTML =
      "作品カタログを読み込めませんでした。通信環境を確認してください。" +
      '<br><button type="button" class="ghost-btn" id="catalog-retry">再試行</button>';
    els.catalogStatus.classList.remove("hidden");
    const retry = document.getElementById("catalog-retry");
    if (retry) retry.addEventListener("click", loadCatalog);
  } else {
    els.catalogStatus.classList.add("hidden");
    els.catalogStatus.innerHTML = "";
  }
}
function renderCatalogMeta() {
  if (!catalog) { els.catalogMeta.textContent = ""; return; }
  const parts = ["収録 " + catalog.total.toLocaleString("ja-JP") + " 作品"];
  if (catalog.generatedAt) parts.push("カタログ生成: " + catalog.generatedAt);
  els.catalogMeta.textContent = parts.join(" ／ ");
}

// 作品情報の解決: カタログ → お気に入りsnapshot → 同梱メタ
function resolveWork(id) {
  if (catalog && catalog.byId.has(id)) return catalog.byId.get(id);
  const fav = favorites[String(id)];
  if (fav && fav.snapshot) return fav.snapshot;
  return bundledMeta(id);
}
function hasReadableText(work) {
  return Boolean(work && (work.textPath || bundledWork(work.id)));
}

/* ---------- 作品カード ---------- */
function charsLabel(work) {
  return typeof work.chars === "number"
    ? "約" + work.chars.toLocaleString("ja-JP") + "字"
    : "文字数不明";
}
function cardHtml(work) {
  const p = progress[String(work.id)];
  const ratio = p && typeof p.ratio === "number" ? p.ratio : 0;
  const pct = Math.round(ratio * 100);
  const hasBookmark = Boolean(bookmarks[String(work.id)]);
  const fav = isFavorite(work.id);
  const readable = hasReadableText(work);
  const metaParts = [charsLabel(work)];
  if (work.ortho) metaParts.push(escapeHtml(work.ortho));
  if (hasBookmark) metaParts.push("🔖 しおりあり");
  return '<article class="work-card">' +
    '<button type="button" class="card-fav-btn" data-action="fav" data-id="' + work.id + '"' +
      ' aria-pressed="' + (fav ? "true" : "false") + '"' +
      ' aria-label="' + (fav ? "お気に入りから外す" : "お気に入りに追加") + '">' +
      (fav ? "★" : "☆") + "</button>" +
    "<h3>" + escapeHtml(work.title) + "</h3>" +
    (work.subtitle ? '<p class="subtitle">' + escapeHtml(work.subtitle) + "</p>" : "") +
    '<p class="author">' + escapeHtml(work.authorsDisplay || "") + "</p>" +
    '<p class="meta">' + metaParts.join(" ／ ") +
      (work.copyright ? ' <span class="badge-copyright">著作権あり</span>' : "") + "</p>" +
    (readable ? "" : '<p class="card-note">本文は公式サイトで読めます</p>') +
    (ratio > 0
      ? '<div class="progress-track"><div class="progress-fill" style="width:' + pct + '%"></div></div>' +
        '<p class="progress-label">' + (pct >= 99 ? "読了" : pct + "% まで読んでいます") + "</p>"
      : "") +
    '<div class="card-actions">' +
      '<button type="button" class="primary-btn" data-action="read" data-id="' + work.id + '">' +
        (ratio > 0.01 && pct < 99 ? "続きから読む" : "読む") + "</button>" +
      (ratio > 0
        ? '<button type="button" class="ghost-btn" data-action="restart" data-id="' + work.id + '">最初から</button>'
        : "") +
    "</div></article>";
}
function renderCards(container, works) {
  container.innerHTML = works.map(cardHtml).join("");
}
// カード内ボタンのイベント委譲
function handleCardClick(event) {
  const btn = event.target.closest ? event.target.closest("[data-action]") : null;
  if (!btn) return;
  const id = Number(btn.dataset.id);
  if (!id) return;
  if (btn.dataset.action === "read") {
    location.hash = "#/read/" + id;
  } else if (btn.dataset.action === "restart") {
    pendingRestartId = id;
    if (location.hash === "#/read/" + id) openReader(id);
    else location.hash = "#/read/" + id;
  } else if (btn.dataset.action === "fav") {
    const work = resolveWork(id);
    if (work) toggleFavorite(work);
  }
}
[els.recentList, els.recommendedList, els.resultsList, els.favList].forEach((c) => {
  c.addEventListener("click", handleCardClick);
});

/* ---------- 検索 ---------- */
function searchConditions() {
  const minRaw = els.charsMin.value === "" ? null : Number(els.charsMin.value);
  const maxRaw = els.charsMax.value === "" ? null : Number(els.charsMax.value);
  let min = Number.isFinite(minRaw) ? minRaw : null;
  let max = Number.isFinite(maxRaw) ? maxRaw : null;
  if (min !== null && max !== null && min > max) { const t = min; min = max; max = t; }
  return {
    title: normalizeText(els.titleInput.value),
    author: normalizeText(els.authorInput.value),
    min: min,
    max: max
  };
}
function hasConditions(cond) {
  return Boolean(cond.title || cond.author || cond.min !== null || cond.max !== null);
}
function filterWorks(cond) {
  if (!catalog) return [];
  return catalog.works.filter((w) => {
    if (cond.title && !w.titleNorm.includes(cond.title)) return false;
    if (cond.author && !w.authorNorm.includes(cond.author)) return false;
    if (cond.min !== null || cond.max !== null) {
      if (typeof w.chars !== "number") return false; // 文字数不明は絞込み時に除外
      if (cond.min !== null && w.chars < cond.min) return false;
      if (cond.max !== null && w.chars > cond.max) return false;
    }
    return true;
  });
}

function renderSearchView() {
  if (currentView !== "search") return;
  const cond = searchConditions();
  const searching = hasConditions(cond);
  els.searchClear.classList.toggle("hidden", !searching);
  els.homeSections.classList.toggle("hidden", searching);
  els.resultsSection.classList.toggle("hidden", !searching);

  if (searching) {
    if (catalogState === "loading") {
      els.searchCount.textContent = "カタログを読み込んでいます…";
      els.resultsList.innerHTML = "";
      els.noResults.classList.add("hidden");
      els.moreBtn.classList.add("hidden");
      return;
    }
    if (catalogState === "error") {
      els.searchCount.textContent = "カタログを読み込めないため検索できません。";
      els.resultsList.innerHTML = "";
      els.noResults.classList.add("hidden");
      els.moreBtn.classList.add("hidden");
      return;
    }
    searchResults = filterWorks(cond);
    const key = [cond.title, cond.author, cond.min, cond.max].join("|");
    if (key !== lastSearchKey) { lastSearchKey = key; searchShown = PAGE_SIZE; }
    els.searchCount.textContent =
      searchResults.length.toLocaleString("ja-JP") + "作品が見つかりました（全" +
      catalog.total.toLocaleString("ja-JP") + "作品中）";
    renderCards(els.resultsList, searchResults.slice(0, searchShown));
    els.noResults.classList.toggle("hidden", searchResults.length > 0);
    const remaining = searchResults.length - searchShown;
    els.moreBtn.classList.toggle("hidden", remaining <= 0);
    if (remaining > 0) {
      els.moreBtn.textContent = "もっと見る（残り" + remaining.toLocaleString("ja-JP") + "作品）";
    }
    return;
  }

  // 初期表示: 最近読んだ＋おすすめ＋案内（全件は描画しない）
  els.searchCount.textContent = catalog
    ? "全" + catalog.total.toLocaleString("ja-JP") + "作品から探せます"
    : "";

  const recent = Object.keys(progress)
    .map((id) => ({ id: Number(id), updatedAt: (progress[id] && progress[id].updatedAt) || 0 }))
    .filter((e) => e.id)
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .map((e) => resolveWork(e.id))
    .filter(Boolean)
    .slice(0, 10);
  els.recentSection.classList.toggle("hidden", recent.length === 0);
  renderCards(els.recentList, recent);

  let recommended = [];
  let recommendedHeading = "おすすめ";
  if (catalog) {
    recommended = RECOMMENDED_IDS.map((id) => catalog.byId.get(id)).filter(Boolean);
  } else if (catalogState === "error") {
    // カタログが読めないときは同梱作品だけでも読めるようにする
    recommended = Object.keys(BUNDLED_IDS).map((id) => bundledMeta(Number(id))).filter(Boolean);
    recommendedHeading = "同梱作品";
  }
  document.getElementById("recommended-heading").textContent = recommendedHeading;
  els.recommendedSection.classList.toggle("hidden", recommended.length === 0);
  renderCards(els.recommendedList, recommended);

  els.homeGuide.textContent = catalog
    ? "書籍名・著者名・文字数で絞り込んで検索できます。☆をタップするとお気に入りに保存され、右上の星からいつでも開けます。"
    : "";
}

let searchDebounce = null;
function onSearchInput() {
  clearTimeout(searchDebounce);
  searchDebounce = setTimeout(() => {
    searchShown = PAGE_SIZE;
    renderSearchView();
  }, 200);
}
els.titleInput.addEventListener("input", onSearchInput);
els.authorInput.addEventListener("input", onSearchInput);
els.charsMin.addEventListener("input", () => { els.charsPreset.value = "custom"; onSearchInput(); });
els.charsMax.addEventListener("input", () => { els.charsPreset.value = "custom"; onSearchInput(); });
els.charsPreset.addEventListener("change", () => {
  const v = els.charsPreset.value;
  if (v && v !== "custom") {
    const parts = v.split("-");
    els.charsMin.value = parts[0] && parts[0] !== "0" ? parts[0] : "";
    els.charsMax.value = parts[1] ? parts[1] : "";
  } else if (v === "") {
    els.charsMin.value = "";
    els.charsMax.value = "";
  }
  searchShown = PAGE_SIZE;
  renderSearchView();
});
els.searchClear.addEventListener("click", () => {
  els.titleInput.value = "";
  els.authorInput.value = "";
  els.charsPreset.value = "";
  els.charsMin.value = "";
  els.charsMax.value = "";
  searchShown = PAGE_SIZE;
  renderSearchView();
});
els.searchForm.addEventListener("submit", (e) => e.preventDefault());
els.moreBtn.addEventListener("click", () => {
  searchShown += PAGE_SIZE;
  renderSearchView();
});

/* ---------- お気に入り画面 ---------- */
// カタログ未読込でも snapshot から表示できる
function renderFavorites() {
  const entries = Object.keys(favorites)
    .map((id) => favorites[id])
    .filter((e) => e && e.snapshot)
    .sort((a, b) => (b.addedAt || 0) - (a.addedAt || 0));
  els.favCount.textContent = entries.length
    ? entries.length.toLocaleString("ja-JP") + "作品"
    : "";
  els.favEmpty.classList.toggle("hidden", entries.length > 0);
  renderCards(els.favList, entries.map((e) => {
    // カタログがあれば最新の書誌情報で上書き表示
    return (catalog && catalog.byId.get(e.snapshot.id)) || e.snapshot;
  }));
}

/* ---------- 青空文庫テキスト記法パーサ ---------- */
function decodeText(buffer) {
  const sjis = new TextDecoder("shift_jis").decode(buffer);
  const replacements = (sjis.match(/\uFFFD/g) || []).length;
  if (replacements > 20 && replacements / Math.max(1, sjis.length) > 0.005) {
    const utf8 = new TextDecoder("utf-8").decode(buffer);
    const utf8Replacements = (utf8.match(/\uFFFD/g) || []).length;
    if (utf8Replacements < replacements) return utf8;
  }
  return sjis;
}

function kanjiNumber(s) {
  const digits = { "〇": 0, "一": 1, "二": 2, "三": 3, "四": 4, "五": 5, "六": 6, "七": 7, "八": 8, "九": 9, "十": 10 };
  if (/^[0-9０-９]+$/.test(s)) {
    return parseInt(s.replace(/[０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xFEE0)), 10);
  }
  if (s === "十") return 10;
  const m = s.match(/^([一二三四五六七八九])?十([一二三四五六七八九])?$/);
  if (m) return (m[1] ? digits[m[1]] : 1) * 10 + (m[2] ? digits[m[2]] : 0);
  return digits[s] != null ? digits[s] : null;
}

// ルビ・傍点などのインライン記法（入力はエスケープ済み文字列）
function renderAozoraInline(escaped) {
  let s = escaped;
  // 傍点・傍線など: ［＃「X」に傍点］を直前のXに適用（ルビ処理より先に行う）
  // 直前テキストを書き換えるため、replaceではなく手動スキャンで処理する
  let m;
  const botenRe = /［＃「([^」]+)」(?:の左)?に([^］]*?(?:傍点|傍線|波線|鎖線|破線))］/;
  while ((m = s.match(botenRe))) {
    const before = s.slice(0, m.index);
    const after = s.slice(m.index + m[0].length);
    const target = m[1];
    const idx = before.lastIndexOf(target);
    if (idx < 0) { s = before + after; continue; }
    const cls = m[2].indexOf("傍点") >= 0 ? "boten" : "underline";
    // Xの直後にルビ《よみ》が続く場合はルビごと包む
    const afterTarget = before.slice(idx + target.length);
    const ruby = afterTarget.match(/^《[^》]+》/);
    const inner = target + (ruby ? ruby[0] : "");
    const rest = ruby ? afterTarget.slice(ruby[0].length) : afterTarget;
    s = before.slice(0, idx) + '<em class="' + cls + '">' + inner + "</em>" + rest + after;
  }
  // 範囲指定の傍点・傍線・太字・斜体
  s = s.replace(/［＃(?:左に)?(?:傍点|白ゴマ傍点|丸傍点|二重丸傍点|蛇の目傍点|ばつ傍点)］/g, '<em class="boten">');
  s = s.replace(/［＃(?:左に)?(?:傍点|白ゴマ傍点|丸傍点|二重丸傍点|蛇の目傍点|ばつ傍点)終わり］/g, "</em>");
  s = s.replace(/［＃(?:傍線|二重傍線|波線|鎖線|破線)］/g, '<em class="underline">');
  s = s.replace(/［＃(?:傍線|二重傍線|波線|鎖線|破線)終わり］/g, "</em>");
  const boldRe = /［＃「([^」]+)」は太字］/;
  while ((m = s.match(boldRe))) {
    const before = s.slice(0, m.index);
    const after = s.slice(m.index + m[0].length);
    const idx = before.lastIndexOf(m[1]);
    if (idx < 0) { s = before + after; continue; }
    s = before.slice(0, idx) + "<strong>" + m[1] + "</strong>" +
      before.slice(idx + m[1].length) + after;
  }
  s = s.replace(/［＃太字］/g, "<strong>").replace(/［＃太字終わり］/g, "</strong>");
  s = s.replace(/［＃斜体］/g, "<em>").replace(/［＃斜体終わり］/g, "</em>");
  // 外字 ※［＃…］は※を残す。その他の注記は除去
  s = s.replace(/［＃[^］]*］/g, "");
  // ルビ: ｜X《よみ》 / 漢字《よみ》
  s = s.replace(/｜([^《]+)《([^》]+)》/g, "<ruby>$1<rt>$2</rt></ruby>");
  s = s.replace(/([一-龯々ヶヵ〇]+)《([^》]+)》/g, "<ruby>$1<rt>$2</rt></ruby>");
  return s;
}

/*
 * 青空文庫テキスト → { html, credits: { baseText, inputBy, proofBy } }
 * person: 挿絵URL組み立て用の人物ID（textPathのperson）
 */
function parseAozoraText(raw, person) {
  let text = String(raw || "").replace(/\r\n?/g, "\n");

  // ヘッダ除去: 【テキスト中に現れる記号について】ブロック（2つ目の --- 区切りまで）
  const lines = text.split("\n");
  const dashIdx = [];
  lines.forEach((line, i) => { if (/^-{5,}\s*$/.test(line)) dashIdx.push(i); });
  if (dashIdx.length >= 2) {
    const headerBlock = lines.slice(dashIdx[0], dashIdx[1]).join("\n");
    if (headerBlock.indexOf("【テキスト中に現れる記号について】") >= 0) {
      text = lines.slice(dashIdx[1] + 1).join("\n");
    }
  }

  // フッタ除去: 底本：以降。底本/入力/校正は出典表示用に抽出
  const credits = { baseText: "", inputBy: "", proofBy: "" };
  const footerMatch = text.match(/\n底本[：:]/);
  if (footerMatch) {
    const footer = text.slice(footerMatch.index + 1);
    text = text.slice(0, footerMatch.index);
    footer.split("\n").forEach((line) => {
      let m;
      if (!credits.baseText && (m = line.match(/^底本[：:]\s*(.+)$/))) credits.baseText = m[1].trim();
      else if (!credits.inputBy && (m = line.match(/^入力[：:]\s*(.+)$/))) credits.inputBy = m[1].trim();
      else if (!credits.proofBy && (m = line.match(/^校正[：:]\s*(.+)$/))) credits.proofBy = m[1].trim();
    });
  }

  const htmlParts = [];
  let indentEm = 0;       // ここから○字下げ の状態
  let alignClass = "";    // ここから地付き／中央揃え等の状態
  let paragraph = null;   // { lines: [], classes: Set, style }

  function flushParagraph() {
    if (!paragraph) return;
    const body = paragraph.lines.join("<br>");
    if (body.replace(/<[^>]+>/g, "").trim() || body.indexOf("<img") >= 0) {
      const cls = Array.from(paragraph.classes).join(" ");
      htmlParts.push("<p" + (cls ? ' class="' + cls + '"' : "") +
        (paragraph.style ? ' style="' + paragraph.style + '"' : "") + ">" + body + "</p>");
    }
    paragraph = null;
  }
  function startParagraph(classes, style) {
    flushParagraph();
    paragraph = { lines: [], classes: new Set(classes), style: style || "" };
  }
  function currentBlockStyle() {
    const classes = [];
    let style = "";
    if (alignClass) classes.push(alignClass);
    if (indentEm > 0) {
      classes.push("no-indent");
      style = "padding-left:" + Math.min(indentEm, 8) + "em";
    }
    return { classes: classes, style: style };
  }

  text.split("\n").forEach((rawLine) => {
    let line = rawLine.replace(/\s+$/, "");

    // 改ページ
    if (line.indexOf("［＃改ページ］") >= 0) {
      const rest = line.replace(/［＃改ページ］/g, "").trim();
      flushParagraph();
      htmlParts.push('<hr class="page-break">');
      if (!rest) return;
      line = rest;
    }

    // 挿絵・図
    const fig = line.match(/［＃(?:「([^」]*)」のキャプション付きの)?(?:挿絵|図)（([^）]+)）入る］/);
    if (fig && person) {
      flushParagraph();
      const caption = fig[1] || "";
      const file = fig[2].trim();
      const src = AOZORA_BASE + encodeURIComponent(person) + "/files/" +
        file.split("/").map(encodeURIComponent).join("/");
      htmlParts.push('<figure class="aozora-figure"><img class="aozora-fig" loading="lazy" src="' +
        escapeHtml(src) + '" alt="' + escapeHtml(caption || "挿絵") + '">' +
        (caption ? "<figcaption>" + escapeHtml(caption) + "</figcaption>" : "") + "</figure>");
      line = line.replace(fig[0], "").trim();
      if (!line) return;
    }

    // 見出し（大/中/小）
    let heading = line.match(/［＃「([^」]+)」は(大|中|小)見出し］/);
    if (!heading) {
      const m = line.match(/［＃(大|中|小)見出し］([\s\S]*?)［＃\1見出し終わり］/);
      if (m) heading = [m[0], m[2], m[1]];
    }
    if (heading) {
      flushParagraph();
      const tag = heading[2] === "小" ? "h4" : "h3";
      const cls = heading[2] === "大" ? ' class="heading-large"' : "";
      htmlParts.push("<" + tag + cls + ">" +
        renderAozoraInline(escapeHtml(heading[1].trim())) + "</" + tag + ">");
      line = line.replace(heading[0], "").trim();
      if (!line) return;
    }

    // ブロック注記（字下げ・地付き・中央揃え）の開始/終了
    let m;
    if ((m = line.match(/［＃ここから([0-9０-９一二三四五六七八九十]+)字下げ］/))) {
      flushParagraph();
      indentEm = kanjiNumber(m[1]) || 2;
      line = line.replace(m[0], "");
      if (!line.trim()) return;
    }
    if (line.indexOf("［＃ここで字下げ終わり］") >= 0) {
      flushParagraph();
      indentEm = 0;
      line = line.replace(/［＃ここで字下げ終わり］/g, "");
      if (!line.trim()) return;
    }
    if (/［＃ここから(?:地付き|地から[0-9０-９一二三四五六七八九十]+字上げ)］/.test(line)) {
      flushParagraph();
      alignClass = "align-right";
      line = line.replace(/［＃ここから(?:地付き|地から[0-9０-９一二三四五六七八九十]+字上げ)］/g, "");
      if (!line.trim()) return;
    }
    if (/［＃ここから中央揃え］/.test(line)) {
      flushParagraph();
      alignClass = "align-center";
      line = line.replace(/［＃ここから中央揃え］/g, "");
      if (!line.trim()) return;
    }
    if (/［＃ここで(?:地付き|字上げ|中央揃え)終わり］/.test(line)) {
      flushParagraph();
      alignClass = "";
      line = line.replace(/［＃ここで(?:地付き|字上げ|中央揃え)終わり］/g, "");
      if (!line.trim()) return;
    }

    if (!line.trim()) { flushParagraph(); return; } // 空行＝段落区切り

    // 行単位の字下げ・地付き・地から○字上げ・中央揃え
    const block = currentBlockStyle();
    let lineIndent = null;
    if ((m = line.match(/^［＃([0-9０-９一二三四五六七八九十]+)字下げ］/))) {
      lineIndent = kanjiNumber(m[1]) || 2;
      line = line.slice(m[0].length);
    } else if (/^［＃(?:地付き|地から[0-9０-９一二三四五六七八九十]+字上げ)］/.test(line)) {
      block.classes.push("align-right");
      line = line.replace(/^［＃(?:地付き|地から[0-9０-９一二三四五六七八九十]+字上げ)］/, "");
    } else if (/^［＃中央揃え］/.test(line)) {
      block.classes.push("align-center");
      line = line.replace(/^［＃中央揃え］/, "");
    }
    if (lineIndent !== null) {
      block.classes.push("no-indent");
      // 字下げ行は中央寄せ寄りに（左余白を付けて寄せる）
      block.style = "padding-left:" + Math.min(lineIndent + 2, 10) + "em";
    }

    // 段落の開始判定: 字下げ（全角空白）・「で始まる行は新しい段落、
    // それ以外の連続行（詩など）は同じ段落内で<br>接続
    const startsParagraph = /^[　「]/.test(line) || lineIndent !== null ||
      block.classes.length > 0;
    const cleanLine = line.replace(/^　+/, "");
    const noIndent = /^[「――（]/.test(cleanLine);
    if (noIndent && block.classes.indexOf("align-right") < 0 &&
        block.classes.indexOf("align-center") < 0) {
      block.classes.push("no-indent");
    }
    const html = renderAozoraInline(escapeHtml(cleanLine));
    if (!html.replace(/<[^>]+>/g, "").trim() && html.indexOf("<em") < 0) {
      return; // 注記だけの行
    }
    if (startsParagraph || !paragraph) {
      startParagraph(block.classes, block.style);
    }
    paragraph.lines.push(html);
  });
  flushParagraph();

  return { html: htmlParts.join("\n"), credits: credits };
}

// 同梱作品のインライン記法: ｜X《よみ》 / 漢字《よみ》 / *傍点* / <br>
function renderBundledInline(text) {
  let html = escapeHtml(text);
  html = html.replace(/&lt;br&gt;/g, "<br>");
  html = html.replace(/｜([^《]+)《([^》]+)》/g, "<ruby>$1<rt>$2</rt></ruby>");
  html = html.replace(/([一-龯々ヶヵ]+)《([^》]+)》/g, "<ruby>$1<rt>$2</rt></ruby>");
  html = html.replace(/\*([^*]+)\*/g, '<em class="boten">$1</em>');
  return html;
}
function renderBundledBody(work) {
  return work.paragraphs.map((p) => {
    if (typeof p === "string") {
      const noIndent = p.startsWith("「") || p.startsWith("――");
      return "<p" + (noIndent ? ' class="no-indent"' : "") + ">" + renderBundledInline(p) + "</p>";
    }
    if (p.h) return "<h3>" + escapeHtml(p.h) + "</h3>";
    if (p.sign) return '<p class="sign">' + renderBundledInline(p.sign) + "</p>";
    if (p.end) return '<p class="end-mark">' + escapeHtml(p.end) + "</p>";
    return "";
  }).join("\n");
}

/* ---------- 本文取得（Cache Storage: キャッシュ優先・上限50作品） ---------- */
async function pruneTextCache(cache) {
  const meta = loadJson(STORAGE_KEYS.textCacheMeta, {});
  const urls = Object.keys(meta).sort((a, b) =>
    ((meta[a] && meta[a].lastUsedAt) || 0) - ((meta[b] && meta[b].lastUsedAt) || 0));
  let changed = false;
  while (urls.length > TEXT_CACHE_LIMIT) {
    const oldest = urls.shift();
    try { await cache.delete(oldest); } catch (e) { /* 無視 */ }
    delete meta[oldest];
    changed = true;
  }
  if (changed) saveJson(STORAGE_KEYS.textCacheMeta, meta);
}
function touchTextCacheMeta(url, id) {
  const meta = loadJson(STORAGE_KEYS.textCacheMeta, {});
  meta[url] = { id: id, lastUsedAt: Date.now() };
  saveJson(STORAGE_KEYS.textCacheMeta, meta);
}

async function fetchWorkText(work) {
  const url = textUrl(work);
  let cache = null;
  if ("caches" in window) {
    try { cache = await caches.open(TEXT_CACHE_NAME); } catch (e) { cache = null; }
  }
  if (cache) {
    try {
      const cached = await cache.match(url);
      if (cached) {
        touchTextCacheMeta(url, work.id);
        return { buffer: await cached.arrayBuffer(), url: url, fromCache: true };
      }
    } catch (e) { /* キャッシュ読込失敗時はネットワークへ */ }
  }
  const res = await fetch(url);
  if (!res.ok) throw new Error("HTTP " + res.status);
  if (cache) {
    try {
      await cache.put(url, res.clone());
      touchTextCacheMeta(url, work.id);
      await pruneTextCache(cache);
    } catch (e) { /* 保存できなくても表示は続行 */ }
  }
  return { buffer: await res.arrayBuffer(), url: url, fromCache: false };
}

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
  els.progressBar.style.width =
    currentView === "reader" && currentWork ? (scrollRatio() * 100) + "%" : "0";
}
function saveProgress() {
  if (currentView !== "reader" || !currentWork || !readerReady) return;
  progress[String(currentWork.id)] = { ratio: scrollRatio(), updatedAt: Date.now() };
  saveJson(STORAGE_KEYS.progress, progress);
}
window.addEventListener("scroll", () => {
  if (currentView !== "reader") return;
  updateProgressBar();
  clearTimeout(saveTimer);
  saveTimer = setTimeout(saveProgress, 250);
}, { passive: true });
window.addEventListener("pagehide", saveProgress);
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "hidden") saveProgress();
});

function updateBookmarkUi() {
  const has = currentWork && Boolean(bookmarks[String(currentWork.id)]);
  els.bookmarkBtn.setAttribute("aria-pressed", has ? "true" : "false");
  els.bookmarkBtn.textContent = has ? "🔖 しおり済み" : "🔖 しおり";
  els.jumpBookmarkBtn.classList.toggle("hidden", !has);
}
els.bookmarkBtn.addEventListener("click", () => {
  if (!currentWork) return;
  const key = String(currentWork.id);
  if (bookmarks[key]) delete bookmarks[key];
  else bookmarks[key] = { ratio: scrollRatio(), updatedAt: Date.now() };
  saveJson(STORAGE_KEYS.bookmarks, bookmarks);
  updateBookmarkUi();
});
els.jumpBookmarkBtn.addEventListener("click", () => {
  if (currentWork && bookmarks[String(currentWork.id)]) {
    scrollToRatio(bookmarks[String(currentWork.id)].ratio);
  }
});

/* 読書中はツールバーを固定せず、右下のAaボタンで開閉する */
function setToolbarOpen(open) {
  els.readerToolbar.classList.toggle("toolbar-open", open);
  els.toolbarFab.setAttribute("aria-expanded", open ? "true" : "false");
  els.toolbarFab.setAttribute("aria-label", open ? "読書設定を閉じる" : "読書設定を開く");
}
els.toolbarFab.addEventListener("click", () => {
  setToolbarOpen(!els.readerToolbar.classList.contains("toolbar-open"));
});
els.readerBody.addEventListener("click", (e) => {
  if (e.target.closest("a, button")) return;
  if (els.readerToolbar.classList.contains("toolbar-open")) setToolbarOpen(false);
});

function readerMetaText(work) {
  const parts = [];
  if (work.ortho) parts.push(work.ortho);
  parts.push(typeof work.chars === "number"
    ? "約" + work.chars.toLocaleString("ja-JP") + "字（推定）"
    : "文字数不明");
  if (work.firstPublication) parts.push("初出：" + work.firstPublication);
  if (work.copyright) parts.push("著作権あり");
  return parts.join(" ／ ");
}

function officialLinksHtml(work) {
  const links = [];
  const card = cardUrl(work);
  const xhtml = xhtmlUrl(work);
  if (card) links.push('<a href="' + escapeHtml(card) + '" target="_blank" rel="noopener">図書カード</a>');
  if (xhtml) links.push('<a href="' + escapeHtml(xhtml) + '" target="_blank" rel="noopener">公式XHTML版</a>');
  return links.join(" ／ ");
}

function renderAttribution(work, source) {
  // source: { kind: "bundled"|"mirror"|"none", url, credits }
  const bundled = bundledWork(work.id);
  const credits = (source && source.credits) || {};
  const baseText = credits.baseText || (bundled ? bundled.baseText : "");
  const inputBy = credits.inputBy || (bundled ? bundled.inputBy : "");
  const proofBy = credits.proofBy || (bundled ? bundled.proofBy : "");
  let html = "<h3>出典・底本</h3>";
  const card = cardUrl(work);
  if (card) {
    html += '<p>図書カード No.' + work.id + '：<a href="' + escapeHtml(card) +
      '" target="_blank" rel="noopener">' + escapeHtml(card) + "</a></p>";
  }
  if (source && source.kind === "bundled" && bundled) {
    html += '<p>本文は青空文庫の公式XHTML版をもとに転記し、アプリに同梱しています：<a href="' +
      escapeHtml(bundled.sourceUrl) + '" target="_blank" rel="noopener">' +
      escapeHtml(bundled.sourceUrl) + "</a></p>";
  } else if (source && source.kind === "mirror" && source.url) {
    html += '<p>本文取得元（青空文庫テキストのミラー）：<a href="' + escapeHtml(source.url) +
      '" target="_blank" rel="noopener">' + escapeHtml(source.url) + "</a></p>";
  }
  if (baseText) html += "<p>底本：" + escapeHtml(baseText) + "</p>";
  if (inputBy) html += "<p>入力：" + escapeHtml(inputBy) + "</p>";
  if (proofBy) html += "<p>校正：" + escapeHtml(proofBy) + "</p>";
  if (bundled && bundled.note) html += "<p>" + escapeHtml(bundled.note) + "</p>";
  if (work.copyright) {
    html += "<p>この作品は著作権が存続しています。取り扱いにご注意ください。</p>";
  }
  html += "<p>書誌データは青空文庫カタログ（CC BY 4.0）をもとにしています。文字数は推定値です。</p>";
  html += "<p>このファイルは、インターネットの図書館、青空文庫（https://www.aozora.gr.jp/）で作られました。入力、校正、制作にあたったのは、ボランティアの皆さんです。</p>";
  els.attribution.innerHTML = html;
  els.attribution.classList.remove("hidden");
}

function setReaderStatus(html) {
  if (!html) {
    els.readerStatus.classList.add("hidden");
    els.readerStatus.innerHTML = "";
    return;
  }
  els.readerStatus.innerHTML = html;
  els.readerStatus.classList.remove("hidden");
}

function finishReaderRender(work, restart) {
  readerReady = true;
  const saved = !restart && progress[String(work.id)]
    ? progress[String(work.id)].ratio : 0;
  requestAnimationFrame(() => {
    scrollToRatio(saved || 0);
    updateProgressBar();
  });
  // 挿絵の読み込み失敗時は注記に差し替える
  els.readerBody.querySelectorAll("img.aozora-fig").forEach((img) => {
    const showNote = () => {
      const note = document.createElement("span");
      note.className = "figure-note";
      note.textContent = "（挿絵を読み込めませんでした）";
      if (img.parentNode) img.parentNode.replaceChild(note, img);
    };
    img.addEventListener("error", showNote);
    if (img.complete && img.naturalWidth === 0) showNote();
  });
}

async function openReader(id) {
  const token = ++readerToken;
  const restart = pendingRestartId === id;
  if (restart) pendingRestartId = null;
  readerReady = false;

  const work = resolveWork(id);
  readerWaitingCatalog = !work && catalogState === "loading";
  if (!work) {
    currentWork = { id: id, title: "作品", authorsDisplay: "" };
    els.readerTitle.textContent = "作品";
    els.readerSubtitle.classList.add("hidden");
    els.readerAuthor.textContent = "";
    els.readerMeta.textContent = "";
    els.readerBody.innerHTML = "";
    els.attribution.classList.add("hidden");
    updateReaderFavBtn();
    updateBookmarkUi();
    if (catalogState === "loading") {
      setReaderStatus('<span class="spinner" aria-hidden="true"></span>作品カタログを読み込んでいます…');
    } else if (catalogState === "error") {
      setReaderStatus("作品カタログを読み込めませんでした。" +
        '<br><button type="button" class="ghost-btn" id="reader-catalog-retry">再試行</button>');
      const retry = document.getElementById("reader-catalog-retry");
      if (retry) retry.addEventListener("click", loadCatalog);
    } else {
      setReaderStatus("この作品はカタログに見つかりませんでした。" +
        '<br><a href="#/">検索画面へ戻る</a>');
    }
    return;
  }

  currentWork = work;
  els.headerHeading.textContent = work.title;
  els.headerSub.textContent = work.authorsDisplay || "";
  els.readerTitle.textContent = work.title;
  els.readerSubtitle.textContent = work.subtitle || "";
  els.readerSubtitle.classList.toggle("hidden", !work.subtitle);
  els.readerAuthor.textContent = work.authorsDisplay || "";
  els.readerMeta.textContent = readerMetaText(work);
  document.title = work.title + "（" + (work.authorsDisplay || "") + "）｜青空リーダー";
  updateReaderFavBtn();
  updateBookmarkUi();

  const bundled = bundledWork(id);
  if (bundled) {
    setReaderStatus("");
    els.readerBody.innerHTML = renderBundledBody(bundled);
    renderAttribution(work, { kind: "bundled" });
    finishReaderRender(work, restart);
    return;
  }

  if (!work.textPath) {
    els.readerBody.innerHTML = "";
    const links = officialLinksHtml(work);
    setReaderStatus("この作品の本文はまだアプリ内で読めません。" +
      (links ? "<br>公式サイトで読めます：" + links : ""));
    renderAttribution(work, { kind: "none" });
    readerReady = true;
    window.scrollTo(0, 0);
    updateProgressBar();
    return;
  }

  els.readerBody.innerHTML = "";
  els.attribution.classList.add("hidden");
  setReaderStatus('<span class="spinner" aria-hidden="true"></span>本文を読み込んでいます…');
  window.scrollTo(0, 0);
  try {
    const result = await fetchWorkText(work);
    if (token !== readerToken) return; // 別の作品へ移動済み
    const parsed = parseAozoraText(decodeText(result.buffer), textPathPerson(work));
    setReaderStatus("");
    els.readerBody.innerHTML = parsed.html;
    renderAttribution(work, { kind: "mirror", url: result.url, credits: parsed.credits });
    finishReaderRender(work, restart);
  } catch (e) {
    if (token !== readerToken) return;
    const links = officialLinksHtml(work);
    setReaderStatus("本文を読み込めませんでした。通信環境を確認してください。" +
      '<br><button type="button" class="ghost-btn" id="reader-retry">再試行</button>' +
      (links ? "<br>公式サイト：" + links : ""));
    const retry = document.getElementById("reader-retry");
    if (retry) retry.addEventListener("click", () => openReader(id));
    renderAttribution(work, { kind: "none" });
  }
}

/* ---------- ルーティング ---------- */
function showView(view) {
  if ((currentView === "search" || currentView === "fav") && view !== currentView) {
    listScrollY[currentView] = window.scrollY;
  }
  currentView = view;
  els.searchView.classList.toggle("hidden", view !== "search");
  els.favView.classList.toggle("hidden", view !== "fav");
  els.readerView.classList.toggle("hidden", view !== "reader");
  els.backBtn.classList.toggle("hidden", view === "search");
  els.toolbarFab.classList.toggle("hidden", view !== "reader");
  setToolbarOpen(false);
  if (view === "search") {
    els.headerHeading.textContent = "青空リーダー";
    els.headerSub.textContent = "青空文庫・全作品検索";
    document.title = "青空リーダー";
  } else if (view === "fav") {
    els.headerHeading.textContent = "お気に入り";
    els.headerSub.textContent = "☆で保存した作品";
    document.title = "お気に入り｜青空リーダー";
  }
  updateFavHeader();
  updateProgressBar();
}

function route() {
  const hash = location.hash || "#/";
  // 旧ハッシュ（#kumo-no-ito等）を新形式へ移行
  const legacy = hash.replace(/^#/, "");
  if (Object.prototype.hasOwnProperty.call(LEGACY_HASH, legacy)) {
    history.replaceState(null, "", "#/read/" + LEGACY_HASH[legacy]);
    route();
    return;
  }
  const readMatch = hash.match(/^#\/read\/(\d+)$/);
  if (readMatch) {
    if (currentView !== "reader") {
      lastListRoute = currentView === "fav" ? "#/fav" : "#/";
    }
    if (currentView === "reader") saveProgress();
    showView("reader");
    openReader(Number(readMatch[1]));
    return;
  }
  if (hash === "#/fav") {
    saveProgress();
    readerToken++;
    currentWork = null;
    readerReady = false;
    showView("fav");
    renderFavorites();
    window.scrollTo(0, listScrollY.fav || 0);
    return;
  }
  // #/ および不明なハッシュは検索（トップ）
  saveProgress();
  readerToken++;
  currentWork = null;
  readerReady = false;
  showView("search");
  renderSearchView();
  window.scrollTo(0, listScrollY.search || 0);
}
window.addEventListener("hashchange", route);
els.backBtn.addEventListener("click", () => {
  location.hash = currentView === "reader" ? lastListRoute : "#/";
});

/* ---------- 初期化 ---------- */
migrateLegacyStorage();
applyTheme();
applyFontSize();
updateFavHeader();
route();
loadCatalog();

if ("serviceWorker" in navigator && location.protocol.startsWith("http")) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("sw.js").catch(() => { /* 失敗しても続行 */ });
  });
}
