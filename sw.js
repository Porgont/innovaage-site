/*
 * 极简 service worker。
 *
 * 两件事：
 *   1. 让浏览器认可「可安装」（PWA）
 *   2. 给视频工具页注入跨源隔离头，让 ffmpeg.wasm 内核能拿到 SharedArrayBuffer
 *
 * 缓存策略刻意保守：
 *   - 页面（HTML）永远走网络，避免离线缓存导致内容陈旧
 *   - 图片 / 字体 / CSS / JS / WASM 用 stale-while-revalidate，先给缓存再后台更新
 *   - 换版本时清掉旧缓存
 *
 * 为什么只给 tools-video.html 注头：
 *   COOP/COEP 会让文档进入「跨源隔离」状态，所有子资源都必须同源或带 CORP。
 *   本站资源全部同源，理论上全站开启也安全；但把影响面收在一个页面上，
 *   出问题时只波及视频工具，其他 20 多个页面零风险。
 *
 * 想彻底停用：删掉这个文件，或把 site.js 里的 initPwa() 调用去掉。
 */

const CACHE = 'ia-static-v1';
const ASSET = /\.(?:png|jpe?g|webp|gif|svg|woff2?|css|js|wasm)$/i;

const VIDEO_PATH = '/tools-video.html';
const COI_HEADERS = {
  'Cross-Origin-Opener-Policy': 'same-origin',
  /* 用 credentialless 而不是 require-corp：
     require-corp 下，Worker 脚本、wasm 这类同源子资源也会被判失败
     （ERR_BLOCKED_BY_RESPONSE），而 GitHub Pages 又没法设响应头。
     credentialless 同样能进入跨源隔离（SharedArrayBuffer 可用），
     但只对「跨源且带凭据」的请求提要求，同源资源完全不受影响。
     即便如此，Worker 脚本仍会被拦，所以内核脚本在页面侧统一先取成 Blob 再用。 */
  'Cross-Origin-Embedder-Policy': 'credentialless',
  'Cross-Origin-Resource-Policy': 'same-origin'
};

/* 给响应套一层跨源隔离头。
   304 / 204 没有响应体，重新包装会抛错，直接放行；
   opaque / redirect 同理，交给浏览器自己处理。 */
function withHeaders(res, extra) {
  if (!res) return res;
  if (res.status === 304 || res.status === 204 || res.type === 'opaqueredirect') return res;

  const headers = new Headers(res.headers);
  Object.keys(extra).forEach((k) => headers.set(k, extra[k]));

  return new Response(res.body, {
    status: res.status,
    statusText: res.statusText,
    headers: headers
  });
}

function withCoi(res) {
  return withHeaders(res, COI_HEADERS);
}

/* 静态资源原样返回。
   这里不重新包装 Response：包装过的响应交给 Worker 脚本加载会被判为不可用
   （ERR_BLOCKED_BY_RESPONSE）。credentialless 下同源资源不需要 CORP，包装本来也多余。 */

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

  // 视频工具页：走网络，但套上隔离头（缓存命中会拿到没有头的旧响应，所以不走缓存）
  if (isDoc && url.pathname.replace(/\/+$/, '') === VIDEO_PATH) {
    e.respondWith(
      fetch(req).then(withCoi).catch(() => fetch(req))
    );
    return;
  }

  // 其余页面：一律走网络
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
