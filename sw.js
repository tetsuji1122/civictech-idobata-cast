/**
 * シビックテック井戸端キャスト - Service Worker
 * Version: v1
 */

const CACHE_VERSION = 'v1';
const STATIC_CACHE = 'idobata-static-' + CACHE_VERSION;
const DATA_CACHE = 'idobata-data-' + CACHE_VERSION;
const DYNAMIC_CACHE = 'idobata-dynamic-' + CACHE_VERSION;
const CDN_CACHE = 'idobata-cdn-' + CACHE_VERSION;

// 動的キャッシュの最大保持件数
const MAX_DYNAMIC_ITEMS = 40;

// 事前キャッシュする App Shell リソース
const STATIC_ASSETS = [
  './',
  './index.html',
  './episodes.html',
  './episode-detail.html',
  './search.html',
  './about.html',
  './countdowntimer.html',
  './manifest.webmanifest',
  './css/style.css',
  './css/episodes.css',
  './css/episode-detail.css',
  './css/search.css',
  './css/about.css',
  './js/config.js',
  './js/utils.js',
  './js/index.js',
  './js/episodes.js',
  './js/episode-detail.js',
  './js/search.js',
  './js/about.js',
  './img/logo.png',
  './img/keyvisual.png',
  './img/icon-192.png',
  './img/icon-512.png',
  './img/apple-touch-icon.png',
  './img/cast_ishii.png',
  './img/cast_ohta.png',
  './img/cast_omata.png'
];

async function limitCacheSize(cacheName, maxItems) {
  try {
    const cache = await caches.open(cacheName);
    const keys = await cache.keys();
    if (keys.length > maxItems) {
      await cache.delete(keys[0]);
      await limitCacheSize(cacheName, maxItems);
    }
  } catch (err) {
    console.warn('[SW] limitCacheSize failed:', err);
  }
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    Promise.all([
      caches.open(STATIC_CACHE).then((cache) => cache.addAll(STATIC_ASSETS)),
      caches.open(DATA_CACHE).then((cache) => cache.add('./data/episodes.json'))
    ]).then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  const currentCaches = [STATIC_CACHE, DATA_CACHE, DYNAMIC_CACHE, CDN_CACHE];
  event.waitUntil(
    caches.keys().then((cacheNames) => {
      return Promise.all(
        cacheNames.map((name) => {
          if (name.startsWith('idobata-') && !currentCaches.includes(name)) {
            console.log('[SW] Deleting old cache:', name);
            return caches.delete(name);
          }
        })
      );
    }).then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  if (!url.protocol.startsWith('http')) return;

  // 1. Spotify / Anchor はキャッシュ対象外
  if (
    url.hostname.includes('spotify.com') ||
    url.hostname.includes('anchor.fm') ||
    url.hostname.includes('spotifycdn.com')
  ) {
    return;
  }

  // 2. data/episodes.json: Network First (?t= クエリ無視)
  if (url.pathname.endsWith('/data/episodes.json')) {
    event.respondWith(
      (async () => {
        try {
          const networkResponse = await fetch(request);
          if (networkResponse && networkResponse.ok) {
            const cache = await caches.open(DATA_CACHE);
            cache.put(request, networkResponse.clone());
          }
          return networkResponse;
        } catch (error) {
          const cachedResponse = await caches.match(request, {
            cacheName: DATA_CACHE,
            ignoreSearch: true
          });
          if (cachedResponse) return cachedResponse;

          const fallback = await caches.match('./data/episodes.json', { cacheName: DATA_CACHE });
          if (fallback) return fallback;
          throw error;
        }
      })()
    );
    return;
  }

  // 3. transcripts & search-index: Network First + 動的キャッシュ (上限管理)
  if (
    url.pathname.includes('/data/transcripts/') ||
    url.pathname.includes('/data/search-index-') ||
    url.pathname.includes('/data/word-chronology.json')
  ) {
    event.respondWith(
      (async () => {
        try {
          const networkResponse = await fetch(request);
          if (networkResponse && networkResponse.ok) {
            const cache = await caches.open(DYNAMIC_CACHE);
            cache.put(request, networkResponse.clone());
            limitCacheSize(DYNAMIC_CACHE, MAX_DYNAMIC_ITEMS);
          }
          return networkResponse;
        } catch (error) {
          const cached = await caches.match(request, {
            cacheName: DYNAMIC_CACHE,
            ignoreSearch: true
          });
          if (cached) return cached;
          throw error;
        }
      })()
    );
    return;
  }

  // 4. CDN リソース: Stale-While-Revalidate
  const isCdn =
    url.hostname.includes('jsdelivr.net') ||
    url.hostname.includes('fonts.googleapis.com') ||
    url.hostname.includes('fonts.gstatic.com');

  if (isCdn) {
    event.respondWith(
      (async () => {
        const cache = await caches.open(CDN_CACHE);
        const cachedResponse = await cache.match(request);
        const fetchPromise = fetch(request).then((networkResponse) => {
          if (networkResponse && (networkResponse.ok || networkResponse.type === 'opaque')) {
            cache.put(request, networkResponse.clone());
          }
          return networkResponse;
        }).catch(() => null);

        return cachedResponse || fetchPromise;
      })()
    );
    return;
  }

  // 5. HTML / ナビゲーション: Network First
  const isHtml =
    request.mode === 'navigate' ||
    url.pathname.endsWith('.html') ||
    url.pathname.endsWith('/');

  if (isHtml) {
    event.respondWith(
      (async () => {
        try {
          const networkResponse = await fetch(request);
          if (networkResponse && networkResponse.ok) {
            const cache = await caches.open(STATIC_CACHE);
            cache.put(request, networkResponse.clone());
          }
          return networkResponse;
        } catch (error) {
          const cached = await caches.match(request, {
            cacheName: STATIC_CACHE,
            ignoreSearch: true
          });
          if (cached) return cached;
          return caches.match('./index.html', { cacheName: STATIC_CACHE });
        }
      })()
    );
    return;
  }

  // 6. ローカル静的アセット (CSS/JS/画像等): Cache First
  event.respondWith(
    (async () => {
      const cachedResponse = await caches.match(request, {
        cacheName: STATIC_CACHE,
        ignoreSearch: true
      });
      if (cachedResponse) return cachedResponse;

      try {
        const networkResponse = await fetch(request);
        if (networkResponse && networkResponse.ok) {
          const cache = await caches.open(STATIC_CACHE);
          cache.put(request, networkResponse.clone());
        }
        return networkResponse;
      } catch (error) {
        return new Response('Resource unavailable offline', {
          status: 503,
          statusText: 'Service Unavailable'
        });
      }
    })()
  );
});

