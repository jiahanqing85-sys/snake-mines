// 坦克是没有后视镜的（原 表情大作战 / 贪吃蛇 · 地雷小队） —— Service Worker（离线缓存 + 更新自愈）
// 策略：页面（HTML / 导航）网络优先——每次打开都先拿线上最新版本，并校验内容完整（必须读到 </html>）后才写入缓存；
//       离线时才回退到缓存，且回退前同样校验缓存完整（防止截断的旧缓存让手机主屏幕图标卡在载入 0%）；
//       静态资源（图标 / logo / manifest）缓存优先并在后台更新。
// 注意：缓存写入全部用 waitUntil 绑定生命周期、并用内存缓冲后再写，避免 iOS 在克隆流式响应/写缓存途中挂起 SW 导致缓存文件不完整。
const CACHE = 'snake-squad-pwa-v136'; // v136: loading self-heal watchdog + integrity-checked HTML cache + buffered cache writes (merged with v135 爆破鬼才不扣兵)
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
    caches.open(CACHE).then((c) =>
      // 逐个抓取并缓存：单个资源失败不影响整体安装；使用 reload 绕过 HTTP 缓存拿到最新文件
      Promise.all(ASSETS.map((u) =>
        fetch(new Request(u, { cache: 'reload' })).then((res) => {
          if (res && res.ok) return c.put(u, res);
        }).catch(() => {})
      ))
    ).then(() => self.skipWaiting())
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
function isHtmlRequest(req, url) {
  if (req.mode === 'navigate') return true;
  const p = url.pathname.toLowerCase();
  return p.endsWith('.html') || p.endsWith('.htm') || p === '/' || p.endsWith('/');
}
function htmlComplete(text) {
  return typeof text === 'string' && text.length > 50000 && /<\/html>\s*$/i.test(text);
}
function htmlResponse(text) {
  return new Response(text, {
    status: 200,
    headers: { 'Content-Type': 'text/html; charset=utf-8' }
  });
}
// 网络优先：最多尝试 2 次，只有内容完整（以 </html> 结尾）才采用；避免把截断的响应交给页面或写进缓存
async function fetchFreshHtml(url) {
  let lastText = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const res = await fetch(url, { cache: 'no-store' });
      if (!res || !res.ok) continue;
      const text = await res.text();
      if (htmlComplete(text)) return { text, complete: true };
      lastText = text;
    } catch (err) { /* 网络失败：重试一次 */ }
  }
  return { text: lastText, complete: false };
}
// 离线回退：依次检查请求对应缓存、index.html、snake-mines.html，只有完整 HTML 才使用
async function cachedCompleteHtml(req) {
  const cands = [req, './index.html', './snake-mines.html'];
  for (const c of cands) {
    try {
      const hit = await caches.match(c, { ignoreSearch: true });
      if (!hit) continue;
      const text = await hit.text();
      if (htmlComplete(text)) return text;
    } catch (err) { /* ignore */ }
  }
  return null;
}

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  if (isPageRequest(req, url)) {
    const work = (async () => {
      if (isHtmlRequest(req, url)) {
        const fresh = await fetchFreshHtml(url.href);
        if (fresh.complete) {
          try {
            const c = await caches.open(CACHE);
            await c.put(req, htmlResponse(fresh.text));
          } catch (err) { /* 写缓存失败不影响本次返回 */ }
          return htmlResponse(fresh.text);
        }
        const cached = await cachedCompleteHtml(req);
        if (cached) return htmlResponse(cached);
        if (fresh.text) return htmlResponse(fresh.text); // 网络内容不完整且没有可用缓存：仍交给页面（页面自带自愈看门狗）
        return new Response('当前处于离线状态', { status: 503, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
      }
      // manifest 等页面型小文件：网络优先（no-store），失败回退缓存
      try {
        const res = await fetch(url.href, { cache: 'no-store' });
        if (res && res.ok) {
          const type = res.headers.get('content-type') || 'application/octet-stream';
          const buf = await res.arrayBuffer();
          const stored = new Response(buf, { status: 200, headers: { 'Content-Type': type } });
          try { const c = await caches.open(CACHE); await c.put(req, stored.clone()); } catch (err) { /* ignore */ }
          return stored;
        }
      } catch (err) { /* fallback */ }
      const hit = await caches.match(req, { ignoreSearch: true }).catch(() => null);
      return hit || new Response('', { status: 503 });
    })();
    e.respondWith(work);
    e.waitUntil(work.then(() => {}, () => {})); // 保持 SW 存活直到缓存写入完成
    return;
  }

  // 其它静态资源：缓存优先 + 后台更新；离线直接返回缓存
  const cachedP = caches.match(req).catch(() => null);
  const netP = fetch(req).then(async (res) => {
    if (res && res.ok && res.type === 'basic') {
      try {
        const type = res.headers.get('content-type') || 'application/octet-stream';
        const buf = await res.arrayBuffer();
        const stored = new Response(buf, { status: res.status, statusText: res.statusText, headers: { 'Content-Type': type } });
        const c = await caches.open(CACHE);
        await c.put(req, stored);
        return new Response(buf, { status: res.status, statusText: res.statusText, headers: { 'Content-Type': type } });
      } catch (err) { return res; }
    }
    return res;
  }).catch(() => null);
  const work = (async () => {
    const hit = await cachedP;
    if (hit) return hit;
    const netRes = await netP;
    if (netRes) return netRes;
    return new Response('当前处于离线状态', { status: 503, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
  })();
  e.respondWith(work);
  e.waitUntil(netP.then(() => {}, () => {}));
});
