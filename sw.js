// 앱 파일을 기기에 보관해 서버나 인터넷 없이도 열리게 한다. 영상과 구글 통신에는 관여하지 않는다.
const CACHE = 'Health_video';
const CORE = ['./', 'styles.css', 'icon.svg', 'manifest.webmanifest', 'fonts/pretendard.css', 'fonts/gowun.css',
  ...['app', 'auth', 'cloud', 'config', 'db', 'drive', 'media', 'merge', 'player', 'sync', 'ui'].map(n => `js/${n}.js`)];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(CORE.map(u => new Request(u, { cache: 'no-cache' })))).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => e.waitUntil(
  caches.delete('haru-app').then(() => self.clients.claim())
));

self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;
  e.respondWith(answer(e.request, url));
});

async function answer(request, url) {
  const cache = await caches.open(CACHE);
  const key = request.mode === 'navigate' ? new URL('./', self.registration.scope).href : url.origin + url.pathname;
  const kept = await cache.match(key);
  if (kept && url.pathname.endsWith('.woff2')) return kept; // 글꼴은 바뀌지 않는다
  const fresh = fetch(url.href, { cache: 'no-cache' }).then(async res => {
    if (res.ok) await cache.put(key, res.clone());
    return res;
  });
  if (!kept) return fresh;
  // 새 파일을 먼저 찾되, 3초 안에 못 받으면 보관해 둔 것을 쓴다
  return Promise.race([fresh.catch(() => kept), new Promise(r => setTimeout(r, 3000, kept))]);
}
