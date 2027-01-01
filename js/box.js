// 영상함: 이름과 저장소가 서로 완전히 나뉜 하나의 앱.
// 주소의 ?box=아이디 로 구분하고, &name=이름 이 있으면 처음 열 때 그 이름을 붙인다.
// 그래서 링크만 보내면 다른 사람도 자기 기기에서 그 이름의 빈 영상함으로 시작한다.

const DEFAULT_NAME = 'Health_video by oki';
const params = new URLSearchParams(location.search);
const asked = params.get('box') ?? '';
export const shared = params.has('shared'); // 다른 앱에서 공유로 열림
const clean = s => s.replace(/\s+/g, ' ').trim().slice(0, 40);

export const id = /^[a-z0-9]{4,24}$/.test(asked) ? asked : '';
export const dbName = id ? `Health_video:${id}` : 'Health_video';

const read = () => { try { return JSON.parse(localStorage.getItem('boxes')) ?? {}; } catch { return {}; } };
const write = boxes => localStorage.setItem('boxes', JSON.stringify(boxes));

// 이름을 마지막으로 바꾼 시각과, 이 기기에서 지운 영상함. 드라이브로 이름을 맞출 때 쓴다(sync.js).
const note = key => ({
  get: () => { try { return JSON.parse(localStorage.getItem(key)) ?? {}; } catch { return {}; } },
  set: v => localStorage.setItem(key, JSON.stringify(v)),
});
const named = note('boxes.named'), gone = note('boxes.gone');
const stamps = named.get;

const first = read();
if (!first[id]) write({ ...first, [id]: clean(params.get('name') ?? '') || (id ? '새 영상함' : DEFAULT_NAME) });

export const name = () => read()[id] ?? DEFAULT_NAME;
export const namedAt = () => stamps()[id] ?? 0;
export const others = () => Object.entries({ '': DEFAULT_NAME, ...read() }).filter(([k]) => k !== id);

export function rename(value) {
  write({ ...read(), [id]: clean(value) || (id ? '새 영상함' : DEFAULT_NAME) });
  named.set({ ...named.get(), [id]: Date.now() });
  apply();
}

// 다른 기기에서 만든 영상함과 바꾼 이름을 받아들인다. 바뀐 것이 있으면 true
export function learn(list) {
  const boxes = read(), times = named.get(), hidden = gone.get();
  let changed = false;
  for (const b of list) {
    if (b.id && !/^[a-z0-9]{4,24}$/.test(b.id)) continue;
    const label = clean(String(b.name ?? ''));
    if (!label || (b.id !== id && hidden[b.id])) continue;
    if (b.id in boxes && b.at <= (times[b.id] ?? 0)) continue;
    changed ||= boxes[b.id] !== label;
    boxes[b.id] = label;
    times[b.id] = b.at;
  }
  write(boxes);
  named.set(times);
  if (changed) apply();
  return changed;
}

export function link(box = id, label = name()) {
  const url = new URL(location.pathname.replace(/index\.html$/, ''), location.origin);
  if (box) url.searchParams.set('box', box);
  if (box || label !== DEFAULT_NAME) url.searchParams.set('name', label);
  return url.href;
}

export function create(label) {
  const key = [...crypto.getRandomValues(new Uint8Array(5))].map(b => b.toString(16).padStart(2, '0')).join('');
  const title = clean(label) || '새 영상함';
  write({ ...read(), [key]: title });
  return link(key, title);
}

export function remove(key) {
  const boxes = read();
  delete boxes[key];
  write(boxes);
  gone.set({ ...gone.get(), [key]: true });
  indexedDB.deleteDatabase(`Health_video:${key}`);
}

// 이 기기에 저장한 것을 모두 지우고 처음 상태로 다시 연다
export async function startOver() {
  const found = (await indexedDB.databases?.())?.map(d => d.name) ?? Object.keys(read()).map(k => k ? `Health_video:${k}` : 'Health_video');
  const mine = found.filter(n => n === 'haru-video' || n === 'Health_video' || n === 'Health_video-folders' || n.startsWith('Health_video:'));
  await Promise.all(mine.map(n => new Promise(done => {
    const req = indexedDB.deleteDatabase(n);
    req.onsuccess = req.onerror = done;
    setTimeout(done, 5000); // 다른 창이 쓰고 있으면 그 창이 닫힐 때 지워진다
  })));
  await globalThis.caches?.delete('Health_video-inbox');
  try {
    const dir = await navigator.storage.getDirectory();
    for await (const [name] of dir.entries()) if (name.startsWith('export-')) await dir.removeEntry(name);
  } catch { /* 임시 저장소가 없는 기기 */ }
  // 드라이브에 있는 사본이 곧바로 다시 내려오지 않도록 연결도 끊는다
  for (const k of Object.keys(localStorage)) if (k.startsWith('boxes') || k.startsWith('drive.')) localStorage.removeItem(k);
  localStorage.setItem('adopted', '1');
  localStorage.setItem('fresh', '1');
  location.replace(new URL('./', document.baseURI).href);
}

// 제목과 설치 정보에 이름을 반영한다. 이름이 다르면 바로가기도 그 이름으로 만들어진다.
export function apply() {
  const label = name();
  document.title = label;
  document.getElementById('brand').textContent = label;
  document.querySelector('meta[name="apple-mobile-web-app-title"]').content = label;
  history.replaceState(null, '', link() + location.hash);
  if (!id && label === DEFAULT_NAME) return;
  const abs = p => new URL(p, document.baseURI).href;
  const icon = (n, more) => ({ src: abs(`icons/icon-${n}.png`), sizes: `${n}x${n}`, type: 'image/png', ...more });
  const manifest = {
    name: label, short_name: label, lang: 'ko', display: 'standalone',
    id: abs(id ? `./?box=${id}` : './'), start_url: link(), scope: abs('./'),
    background_color: '#f3eeec', theme_color: '#f3eeec',
    share_target: {
      action: abs(`./share${id ? `?box=${id}` : ''}`), method: 'POST', enctype: 'multipart/form-data',
      params: { files: [{ name: 'videos', accept: ['video/*'] }] },
    },
    icons: [icon(192), icon(512), icon(512, { purpose: 'maskable' })],
  };
  document.querySelector('link[rel="manifest"]').href = `data:application/manifest+json,${encodeURIComponent(JSON.stringify(manifest))}`;
}
