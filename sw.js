/* 우리집 AI — 서비스워커
   역할: 앱 화면 파일을 기기에 저장해 두어, 홈 화면에서 바로 열리게 합니다.
   - 온라인이면 항상 최신 파일을 받아 오고(서버에 새 버전을 올리면 다음 실행 때 자동 반영),
   - 느리거나 오프라인이면 저장해 둔 파일로 엽니다.
   - Claude API 호출(다른 도메인)은 전혀 건드리지 않습니다. */
'use strict';

const CACHE = 'family-ai-shell-v2';   // 파일 구성이 바뀌면 숫자를 올립니다
const SHELL = [
  './',
  'index.html',
  'app.css',
  'app.js',
  'vendor/marked.umd.js',
  'vendor/purify.min.js',
  'manifest.webmanifest',
  'icons/icon-192.png',
  'icons/icon-512.png',
  'icons/apple-touch-icon.png',
];
const NETWORK_WAIT_MS = 3000;

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE)
      .then((cache) => cache.addAll(SHELL.map((u) => new Request(u, { cache: 'no-cache' }))))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;   // API 등 외부 요청은 그대로 통과

  event.respondWith((async () => {
    const cache = await caches.open(CACHE);
    const fresh = fetch(req.url, { cache: 'no-cache', credentials: 'same-origin' })
      .then((res) => {
        if (res && res.ok) cache.put(req.url, res.clone());
        return res;
      });
    event.waitUntil(fresh.catch(() => {}));           // 늦게 도착해도 저장은 끝까지

    const timeout = new Promise((resolve) => setTimeout(() => resolve(null), NETWORK_WAIT_MS));
    try {
      const res = await Promise.race([fresh, timeout]);
      if (res && res.ok) return res;
    } catch { /* 오프라인 */ }

    const cached = await cache.match(req.url, { ignoreSearch: true }) || await cache.match('index.html');
    if (cached) return cached;
    try { return await fresh; } catch {
      return new Response('오프라인 상태예요. 인터넷에 연결한 뒤 다시 열어 주세요.', {
        status: 503, headers: { 'content-type': 'text/plain; charset=utf-8' },
      });
    }
  })());
});
