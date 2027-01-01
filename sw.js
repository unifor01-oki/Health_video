// 앱 파일을 기기에 보관해 서버나 인터넷 없이도 열리게 한다. 영상과 구글 통신에는 관여하지 않는다.
const CACHE = 'Health_video';
const CORE = ['./', 'styles.css', 'icon.svg', 'manifest.webmanifest', 'fonts/pretendard.css', 'fonts/gowun.css',
  ...['app', 'auth', 'box', 'cloud', 'config', 'db', 'drive', 'media', 'menu', 'merge', 'player', 'sync', 'texts', 'ui'].map(n => `js/${n}.js`)];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(CORE.map(u => new Request(u, { cache: 'no-cache' })))).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => e.waitUntil(
  caches.delete('haru-app').then(() => self.clients.claim())
));

self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (e.request.method === 'POST' && url.href.startsWith(`${self.registration.scope}share`)) {
    e.respondWith(receive(e.request, url));
    return;
  }
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;
  e.respondWith(answer(e.request, url));
});

// 갤러리의 "공유"로 받은 영상을 잠시 맡아 두고 앱을 연다
async function receive(request, url) {
  const next = new URL('./?shared=1', self.registration.scope);
  const box = url.searchParams.get('box');
  if (box) next.searchParams.set('box', box);
  try {
    const files = (await request.formData()).getAll('videos').filter(f => f instanceof File);
    await caches.delete('Health_video-inbox');
    const inbox = await caches.open('Health_video-inbox');
    for (const [i, f] of files.entries()) {
      await inbox.put(new URL(`inbox/${i}`, self.registration.scope).href, new Response(f, {
        headers: { 'Content-Type': f.type || 'video/mp4', 'X-Name': encodeURIComponent(f.name), 'X-Modified': String(f.lastModified) },
      }));
    }
  } catch (err) { console.error(err); }
  return Response.redirect(next.href, 303);
}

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
