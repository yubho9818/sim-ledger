/*!
 * 심동섭 가계부 — Service Worker (오프라인 캐싱 v2.0.1)
 * ------------------------------------------------------------
 * · 같은 출처의 GET 요청만 캐시한다. (Apps Script 웹훅 POST/GET 은 그대로 네트워크로 보냄)
 * · Stale-While-Revalidate: 캐시로 바로 보여 주고, 뒤에서 새 파일을 받아 다음에 반영한다.
 */
const CACHE_NAME = 'sim-ledger-v2.0.1';
const PRECACHE_URLS = [
  './',
  './index.html',
  './styles.css',
  './parser.js',
  './app.js',
  './manifest.json',
  './icon-192.png',
  './icon-512.png',
  './apple-touch-icon.png'
];

self.addEventListener('install', function (event) {
  event.waitUntil(
    caches.open(CACHE_NAME).then(function (cache) {
      return cache.addAll(PRECACHE_URLS).catch(function () {
        // 일부 파일이 없어도 설치 자체는 계속 진행
        return Promise.all(PRECACHE_URLS.map(function (url) {
          return cache.add(url).catch(function () {});
        }));
      });
    }).then(function () { return self.skipWaiting(); })
  );
});

self.addEventListener('activate', function (event) {
  event.waitUntil(
    caches.keys().then(function (keys) {
      return Promise.all(keys.map(function (key) {
        if (key !== CACHE_NAME) return caches.delete(key);
        return null;
      }));
    }).then(function () { return self.clients.claim(); })
  );
});

self.addEventListener('fetch', function (event) {
  const req = event.request;
  if (req.method !== 'GET') return; // POST(웹훅)는 건드리지 않음

  let url;
  try { url = new URL(req.url); } catch (e) { return; }
  if (url.origin !== self.location.origin) return; // Apps Script 등 외부 요청은 그대로 통과

  event.respondWith(
    caches.open(CACHE_NAME).then(function (cache) {
      return cache.match(req, { ignoreSearch: false }).then(function (cached) {
        const networkFetch = fetch(req).then(function (res) {
          if (res && res.ok && res.type === 'basic') {
            cache.put(req, res.clone()).catch(function () {});
          }
          return res;
        }).catch(function () {
          if (cached) return cached;
          // 페이지 이동 중 오프라인이면 index.html 캐시로 대체
          if (req.mode === 'navigate') {
            return cache.match('./index.html').then(function (fallback) {
              return fallback || new Response('오프라인 상태예요. 인터넷에 연결한 뒤 다시 열어 주세요.', {
                status: 503, headers: { 'Content-Type': 'text/plain; charset=utf-8' }
              });
            });
          }
          return new Response('오프라인', { status: 503 });
        });
        return cached || networkFetch;
      });
    })
  );
});
