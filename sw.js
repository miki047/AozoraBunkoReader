"use strict";
/*
 * PWA Service Worker
 * - アプリシェル: precache + stale-while-revalidate
 * - data/catalog.json: stale-while-revalidate（ランタイムキャッシュ）
 * - クロスオリジン（本文ミラー raw.githubusercontent.com 等）: 素通し
 *   （本文キャッシュはアプリ側 Cache Storage "aozora-texts-v1" が担当）
 */
const CACHE_NAME = "aozora-reader-v4";
const TEXT_CACHE_NAME = "aozora-texts-v1"; // アプリ側の本文キャッシュ（削除しない）
const ASSETS = [
  "./",
  "./index.html",
  "./styles.css",
  "./js/works.js",
  "./js/app.js",
  "./manifest.webmanifest",
  "./icons/icon.svg"
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then((cache) => cache.addAll(ASSETS))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(
        keys
          .filter((k) => k !== CACHE_NAME && k !== TEXT_CACHE_NAME)
          .map((k) => caches.delete(k))
      ))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (event) => {
  const url = new URL(event.request.url);
  if (event.request.method !== "GET") return;
  if (url.origin !== self.location.origin) return; // クロスオリジンは素通し

  event.respondWith(
    caches.open(CACHE_NAME).then((cache) =>
      cache.match(event.request, { ignoreSearch: true }).then((cached) => {
        const network = fetch(event.request).then((res) => {
          if (res.ok) {
            cache.put(event.request, res.clone()).catch(() => { /* 保存失敗は無視 */ });
          }
          return res;
        }).catch(() => {
          if (cached) return cached;
          // オフラインで未キャッシュのページ遷移はシェルを返す
          if (event.request.mode === "navigate") {
            return cache.match("./index.html");
          }
          throw new Error("offline");
        });
        // stale-while-revalidate: キャッシュがあれば即返し、裏で更新
        return cached || network;
      })
    )
  );
});
