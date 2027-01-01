// 날짜별 갤러리. 휴대폰의 영상 폴더를 한 번 연결해 두고 원래 파일 이름과 날짜를 직접 읽는다.
// (크롬의 사진 선택기는 월별로만 보여 주고 원래 날짜도 알려 주지 않는다)

import { dateFromContainer, dateFromName, inspect, isVideo, toDateKey } from './media.js';
import { $, h, clock, icon, longDate, toast } from './ui.js';

export const canBrowse = 'showDirectoryPicker' in window;

/* ---------- 연결한 폴더 기억하기 (모든 영상함이 함께 쓴다) ---------- */

async function store(mode, fn) {
  const db = await new Promise((resolve, reject) => {
    const req = indexedDB.open('Health_video-folders', 1);
    req.onupgradeneeded = () => req.result.createObjectStore('folders', { autoIncrement: true });
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  try {
    return await new Promise((resolve, reject) => {
      const t = db.transaction('folders', mode), req = fn(t.objectStore('folders'));
      t.oncomplete = () => resolve(req?.result);
      t.onabort = t.onerror = () => reject(t.error);
    });
  } finally { db.close(); }
}
const loadFolders = () => store('readonly', s => s.getAll());
const saveFolders = list => store('readwrite', s => { s.clear(); for (const f of list) s.put(f); });

/* ---------- 영상 찾기 ---------- */

async function* walk(dir, depth = 0) {
  for await (const entry of dir.values()) {
    if (entry.name.startsWith('.')) continue;
    if (entry.kind === 'file') { if (isVideo({ type: '', name: entry.name })) yield entry; }
    else if (depth < 5) yield* walk(entry, depth + 1);
  }
}

// 파일 이름 → 저장된 날짜 순으로 본다. 둘 다 모르면 영상 안의 기록을 본다.
async function read(handle, started) {
  const file = await handle.getFile();
  const item = { file, key: `${file.name}|${file.size}`, date: dateFromName(file.name), source: 'name' };
  if (item.date) return item;
  // 기기가 날짜를 모르면 "지금"이나 0 이 온다
  if (file.lastModified > 0 && file.lastModified < started - 2000) return { ...item, date: new Date(file.lastModified), source: 'gallery' };
  return { ...item, date: await dateFromContainer(file), source: 'video' };
}

/* ---------- 화면 ---------- */

const dlg = $('gallery'), body = $('g-body'), addButton = $('g-add');
const pictures = new Map(); // 한 번 만든 미리보기는 앱을 닫을 때까지 다시 쓴다
let folders = [], locked = new Set(), items = [], chosen = new Set(), isAdded, finish, run = 0;

const waiting = new Set();
let working = 0;
const eye = new IntersectionObserver(seen => {
  for (const { target, isIntersecting } of seen) isIntersecting ? waiting.add(target) : waiting.delete(target);
  work();
}, { root: body, rootMargin: '300px' });

async function work() {
  while (working < 2 && waiting.size) {
    const cell = waiting.values().next().value;
    waiting.delete(cell);
    eye.unobserve(cell);
    working++;
    draw(cell).finally(() => { working--; work(); });
  }
}
async function draw(cell) {
  const { key, file } = cell.item;
  if (!pictures.has(key)) {
    const info = await inspect(file, 320);
    pictures.set(key, { src: info.thumb && URL.createObjectURL(info.thumb), duration: info.duration });
  }
  const { src, duration } = pictures.get(key);
  if (src) cell.prepend(h('img', { src, alt: '' }));
  if (duration) cell.append(h('span', { class: 'g-time' }, icon('play'), clock(duration)));
}

function count() {
  addButton.disabled = !chosen.size;
  addButton.textContent = chosen.size ? `${chosen.size}개 추가` : '영상을 골라 주세요';
  for (const day of body.querySelectorAll('.g-day')) {
    const free = [...day.querySelectorAll('.g-cell:not(:disabled)')], all = day.querySelector('.link');
    for (const c of free) c.setAttribute('aria-pressed', chosen.has(c.item));
    if (all) all.textContent = free.every(c => chosen.has(c.item)) ? '선택 해제' : '모두 선택';
  }
}

function section(key, list) {
  const cells = list.map((item, i) => {
    const done = isAdded(item);
    const cell = h('button', {
      class: 'g-cell', type: 'button', disabled: done, 'aria-pressed': 'false', 'aria-label': `${i + 1}번째 영상${done ? ', 이미 추가함' : ''}`,
      onclick: () => { chosen.has(item) ? chosen.delete(item) : chosen.add(item); count(); },
    }, done ? h('span', { class: 'g-done' }, '추가됨') : h('i', {}, icon('check')));
    cell.item = item;
    eye.observe(cell);
    return cell;
  });
  const free = list.filter(x => !isAdded(x));
  return h('section', { class: 'g-day', 'data-date': key },
    h('div', { class: 'g-head' }, h('h3', {}, key ? longDate(key).replace(/ \S+요일$/, '') : '날짜를 알 수 없는 영상'),
      free.length ? h('button', {
        class: 'link', type: 'button',
        onclick: () => { const on = !free.every(x => chosen.has(x)); for (const x of free) on ? chosen.add(x) : chosen.delete(x); count(); },
      }, '모두 선택') : null),
    h('div', { class: 'g-grid' }, cells));
}

function drawFolders() {
  $('g-folders').replaceChildren(
    ...folders.map(f => h('span', { class: 'g-folder' }, f.name,
      locked.has(f) ? h('button', { class: 'link', type: 'button', onclick: () => unlock(f) }, '다시 허용') : null,
      h('button', { class: 'icon', type: 'button', 'aria-label': `${f.name} 폴더 연결 해제`, title: '연결 해제', onclick: () => forget(f) }, icon('close')))),
    h('button', { class: 'link', type: 'button', id: 'g-more', onclick: connect }, '+ 폴더 추가'));
  $('g-folders').hidden = !folders.length;
}

function guide() {
  body.replaceChildren(h('div', { class: 'g-guide' },
    h('h3', {}, '처음 한 번만 영상 폴더를 연결해 주세요'),
    h('p', {}, '연결하면 휴대폰 갤러리처럼 날짜별로 보입니다. 앱은 영상을 읽기만 하고 원본을 바꾸지 않습니다.'),
    h('ol', {},
      h('li', {}, '아래 버튼을 누르면 폴더 화면이 열립니다.'),
      h('li', {}, '직접 찍은 영상은 DCIM, 카카오톡 영상은 Movies 또는 Pictures 안의 KakaoTalk 폴더를 엽니다.'),
      h('li', {}, '"이 폴더 사용"을 누르고 "허용"을 누릅니다.')),
    h('button', { class: 'btn btn-primary btn-large', type: 'button', id: 'g-connect', onclick: connect }, '영상 폴더 연결')));
}

async function scan() {
  const mine = ++run, started = Date.now();
  items = [];
  chosen.clear();
  eye.disconnect();
  waiting.clear();
  drawFolders();
  addButton.parentElement.hidden = !folders.length;
  count();
  if (!folders.length) return guide();
  const note = h('p', { class: 'g-note', role: 'status' }, '영상을 찾고 있습니다');
  body.replaceChildren(note);

  const found = new Map(), broken = [];
  let failed = 0;
  for (const folder of folders) {
    if (locked.has(folder)) continue;
    try {
      const jobs = new Set();
      for await (const handle of walk(folder)) {
        if (mine !== run) return;
        const job = read(handle, started).then(x => {
          found.set(x.key, x);
          if (mine === run) note.textContent = `영상을 찾고 있습니다. ${found.size}개`;
        }, () => { failed++; }).finally(() => jobs.delete(job));
        jobs.add(job);
        if (jobs.size >= 12) await Promise.race(jobs);
      }
      await Promise.all(jobs);
    } catch (err) { console.warn(folder.name, err); broken.push(folder.name); }
  }
  if (mine !== run) return;

  items = [...found.values()].sort((a, b) => (b.date ?? 0) - (a.date ?? 0));
  const days = new Map();
  for (const x of items) {
    const key = x.date ? toDateKey(x.date) : '';
    days.set(key, [...days.get(key) ?? [], x]);
  }
  const notes = [];
  if (locked.size) notes.push('위의 "다시 허용"을 누르면 그 폴더의 영상도 보입니다.');
  if (broken.length) notes.push(`${broken.join(', ')} 폴더를 읽지 못했습니다. 연결을 해제한 뒤 다시 추가해 주세요.`);
  if (failed) notes.push(`영상 ${failed}개는 읽지 못했습니다.`);
  if (!items.length && !notes.length) notes.push('이 폴더에는 동영상이 없습니다. "+ 폴더 추가"로 다른 폴더를 연결해 주세요.');
  body.replaceChildren(...notes.map(t => h('p', { class: 'g-note' }, t)), ...[...days].map(([key, list]) => section(key, list)));
  body.scrollTop = 0;
  count();
}

async function connect() {
  let picked;
  try { picked = await window.showDirectoryPicker({ id: 'videos', mode: 'read', startIn: 'videos' }); } catch (err) {
    if (err.name !== 'AbortError') { console.warn(err); toast('이 폴더는 연결할 수 없습니다. 다른 폴더를 골라 주세요'); }
    return;
  }
  const inside = async (outer, inner) => { try { return await outer.resolve(inner) !== null; } catch { return false; } };
  const keep = [];
  for (const f of folders) {
    if (await inside(f, picked) && !locked.has(f)) return toast('이미 연결한 폴더 안에 있습니다');
    if (!await inside(picked, f)) keep.push(f);
  }
  folders = [...keep, picked];
  locked = new Set(keep.filter(f => locked.has(f)));
  await saveFolders(folders).catch(err => { console.warn(err); toast('폴더 연결을 기억하지 못했습니다. 다음에 다시 연결해 주세요'); });
  await scan();
}

async function forget(folder) {
  folders = folders.filter(f => f !== folder);
  locked.delete(folder);
  await saveFolders(folders).catch(console.warn);
  await scan();
}

async function allowed(folder) {
  const ask = { mode: 'read' };
  try {
    return !folder.queryPermission || await folder.queryPermission(ask) === 'granted' || await folder.requestPermission(ask) === 'granted';
  } catch { return false; }
}
async function unlock(folder) {
  if (!await allowed(folder)) return toast('폴더를 열지 못했습니다. 연결을 해제한 뒤 다시 추가해 주세요');
  locked.delete(folder);
  await scan();
}

$('g-close').append(icon('close'));
$('g-close').onclick = () => dlg.close();
addButton.onclick = () => { const out = [...chosen]; finish(out); dlg.close(); };
dlg.addEventListener('close', () => { run++; eye.disconnect(); waiting.clear(); body.replaceChildren(); finish([]); });

// 갤러리를 열고, 고른 영상들을 { file, date, source } 로 돌려준다
export async function openGallery(added) {
  isAdded = added;
  const result = new Promise(resolve => { finish = resolve; });
  body.replaceChildren();
  dlg.showModal();
  folders = await loadFolders().catch(() => []);
  locked = new Set();
  for (const f of folders) if (!await allowed(f)) locked.add(f);
  if (dlg.open) await scan();
  return result;
}
