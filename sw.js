// 表情大作战（原 贪吃蛇 · 地雷小队） —— Service Worker（离线缓存，让游戏加为手机应用后可离线游玩）
// 策略：页面（HTML / 导航 / manifest）网络优先 —— 每次打开都先拿线上最新版本，离线时才回退到缓存；
//       静态资源（图标 / logo）缓存优先并在后台更新。
const CACHE = 'snake-squad-pwa-v77'; // v77: victory 2.5s squad cheer before plane; boss-death 0.8s full-screen FX; plane never flies backwards; emoji icons for level-up cards; ad revive (1/chapter) + ad life restore (3/chapter); level-up adjutant card is a direct random hero pick (no sub-panel); sharpshooter adjutant = auto-snipe nearest enemy every 3s for 1 dmg; volcano lava sea floods top/bottom 0-3 by score in 3-1 (3 at boss), inherits 3 and floods left/right 0-2 by score in 3-2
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

self.addEventListener('message', (e) => {
  if (e.data && e.data.type === 'SKIP_WAITING') self.skipWaiting();
});

function isPageRequest(req, url) {
  if (req.mode === 'navigate') return true;
  const p = url.pathname.toLowerCase();
  return p.endsWith('.html') || p === '/' || p.endsWith('/') || p.endsWith('.webmanifest');
}

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  if (isPageRequest(req, url)) {
    // 页面：网络优先（no-store 绕过 HTTP 缓存，确保拿到最新版本）；离线时回退到缓存
    e.respondWith(
      fetch(url.href, { cache: 'no-store' }).then((res) => {
        if (res && res.ok) {
          const clone = res.clone();
          caches.open(CACHE).then((c) => c.put(req, clone)).catch(() => {});
        }
        return res;
      }).catch(() =>
        caches.match(req, { ignoreSearch: true }).then((hit) =>
          hit || caches.match('./snake-mines.html') || caches.match('./index.html') ||
          new Response('当前处于离线状态', { status: 503, headers: { 'Content-Type': 'text/plain; charset=utf-8' } })
        )
      )
    );
    return;
  }

  // 其它静态资源：缓存优先 + 后台更新；离线直接返回缓存
  e.respondWith(
    caches.match(req).then((hit) => {
      const net = fetch(req).then((res) => {
        if (res && res.ok && res.type === 'basic') {
          const clone = res.clone();
          caches.open(CACHE).then((c) => c.put(req, clone)).catch(() => {});
        }
        return res;
      }).catch(() =>
        hit || new Response('当前处于离线状态', { status: 503, headers: { 'Content-Type': 'text/plain; charset=utf-8' } })
      );
      return hit || net;
    })
  );
});
