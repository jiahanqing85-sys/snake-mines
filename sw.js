// 表情大作战（原 贪吃蛇 · 地雷小队） —— Service Worker（离线缓存，让游戏加为手机应用后可离线游玩）
const CACHE = 'snake-squad-pwa-v45'; // v45: 3 map chapters (boss1=50%, boss2=clear) with chests(gold+diamond); heroes unlock by 5 diamonds; new Clash-style home with chapter/arena tabs; endless = arena map + rank rating; forced tutorial flow + temporary skip-tutorial button
const ASSETS = [
  './snake-mines.html',
  './index.html',
  './manifest.webmanifest',
  './icon-192.png',
  './icon-512.png',
  './apple-touch-icon.png',
  './favicon-64.png',
  './logo.svg',
  './logo.png',
];

self.addEventListener('install', (e) => {
  e.waitUntil(
    caches.open(CACHE)
      .then((c) => c.addAll(ASSETS))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

// 缓存优先：命中缓存直接返回（离线可玩）；未命中则走网络并顺手缓存；
// 离线时页面导航回退到缓存的游戏页面。
self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  e.respondWith(
    caches.match(req, { ignoreSearch: true }).then((hit) => {
      if (hit) return hit;
      return fetch(req).then((res) => {
        if (res && res.ok && res.type === 'basic') {
          const clone = res.clone();
          caches.open(CACHE).then((c) => c.put(req, clone));
        }
        return res;
      }).catch(() => {
        if (req.mode === 'navigate') return caches.match('./snake-mines.html');
        return new Response('当前处于离线状态', { status: 503, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
      });
    })
  );
});
