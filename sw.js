// 坦克是没有后视镜的（原 表情大作战 / 贪吃蛇 · 地雷小队） —— Service Worker（离线缓存 + 更新自愈）
// 策略：页面（HTML / 导航）网络优先——每次打开都先拿线上最新版本，并校验内容完整（必须读到 </html>）后才写入缓存；
//       离线时才回退到缓存，且回退前同样校验缓存完整（防止截断的旧缓存让手机主屏幕图标卡在载入 0%）；
//       另外保留一份「最近一次完整可用的页面」备份缓存（snake-squad-shell-backup，任何版本都不删除），
//       即使版本缓存损坏/被系统清理，断网时也能离线打开游戏。
//       静态资源（图标 / logo / manifest）缓存优先并在后台更新。
// 注意：缓存写入全部用 waitUntil 绑定生命周期、并用内存缓冲后再写，避免 iOS 在克隆流式响应/写缓存途中挂起 SW 导致缓存文件不完整。
const CACHE = 'snake-squad-pwa-v137'; // v137: network-aware non-destructive load self-heal + persistent shell backup cache
const BACKUP_CACHE = 'snake-squad-shell-backup'; // 最近一次完整页面备份（activate 时不删除）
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
// 保存完整页面：版本缓存（按请求 URL）+ 备份缓存（固定 key，永不随版本删除）
async function saveHtml(req, text) {
  const resp = htmlResponse(text);
  try { const c = await caches.open(CACHE); await c.put(req, resp.clone()); } catch (err) { /* ignore */ }
  try { const bk = await caches.open(BACKUP_CACHE); await bk.put('./index.html', resp); } catch (err) { /* ignore */ }
}

self.addEventListener('install', (e) => {
  e.waitUntil((async () => {
    try {
      const c = await caches.open(CACHE);
      // 逐个抓取并缓存：单个资源失败不影响整体安装；使用 reload 绕过 HTTP 缓存拿到最新文件
      await Promise.all(ASSETS.map(async (u) => {
        try {
          const res = await fetch(new Request(u, { cache: 'reload' }));
          if (!res || !res.ok) return;
          if (/\.html?$/i.test(u)) {
            // HTML 必须完整（读到 </html>）才写入缓存
            const text = await res.text();
            if (!htmlComplete(text)) return;
            await saveHtml(u, text);
          } else {
            await c.put(u, res);
          }
        } catch (err) { /* ignore */ }
      }));
    } catch (err) { /* ignore */ }
    return self.skipWaiting();
  })());
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE && k !== BACKUP_CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('message', (e) => {
  if (e.data && e.data.type === 'SKIP_WAITING') self.skipWaiting();
});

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
// 离线回退：依次检查 版本缓存 → 备份缓存 → index.html / snake-mines.html，只有完整 HTML 才使用
async function cachedCompleteHtml(req) {
  const names = [CACHE, BACKUP_CACHE];
  const cands = [req, './index.html', './snake-mines.html'];
  for (const name of names) {
    for (const c of cands) {
      try {
        const hit = await caches.match(c, { ignoreSearch: true, cacheName: name });
        if (!hit) continue;
        const text = await hit.text();
        if (htmlComplete(text)) return text;
      } catch (err) { /* ignore */ }
    }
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
          await saveHtml(req, fresh.text);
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
