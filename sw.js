/*
 * 极简 service worker。
 *
 * 两件事：
 *   1. 让浏览器认可「可安装」（PWA）
 *   2. 静态资源离线缓存
 *
 * 缓存策略刻意保守：
 *   - 页面（HTML）永远走网络，避免离线缓存导致内容陈旧
 *   - 图片 / 字体 / CSS / JS / WASM 用 stale-while-revalidate，先给缓存再后台更新
 *
 * 这里曾经给 tools-video.html 注入 COOP/COEP 让页面进入跨源隔离，
 * 那是多线程 ffmpeg 内核（core-mt）需要 SharedArrayBuffer 才引入的。
 * 内核换成单线程版之后，内核脚本里 SAB / pthread / crossOriginIsolated
 * 一处都不引用，隔离只剩副作用（刷新时机竞态、限制浏览器）——
 * 所以注入逻辑连同自动刷新一起删掉了。
 *
 * 想彻底停用：删掉这个文件，或把 site.js 里的 initPwa() 调用去掉。
 */

const CACHE = 'ia-static-v1';
const ASSET = /\.(?:png|jpe?g|webp|gif|svg|woff2?|css|js|wasm)$/i;

self.addEventListener('install', (e) => {
  self.skipWaiting();
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))
    ).then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;

  const url = new URL(req.url);
  if (url.origin !== location.origin) return;

  const isDoc = req.mode === 'navigate' || /\.html?$/i.test(url.pathname);

  // 页面：一律走网络
  if (isDoc) return;

  // 静态资源：stale-while-revalidate
  if (!ASSET.test(url.pathname)) return;

  e.respondWith(
    caches.open(CACHE).then((cache) =>
      cache.match(req, { ignoreVary: true }).then((cached) => {
        const network = fetch(req).then((res) => {
          if (res && res.ok) cache.put(req, res.clone());
          return res;
        }).catch(() => cached);
        // 原样返回，不再重新包装 Response：
        // 包装过的响应在 Worker 脚本请求上会被判定为不可用（ERR_BLOCKED_BY_RESPONSE）
        return cached || network;
      })
    )
  );
});
