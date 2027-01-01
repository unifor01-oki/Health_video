import * as db from './db.js';
import { detectDate, fingerprint, inspect, isVideo, toDateKey } from './media.js';
import { $, h, icon, clock, size, weekday, longDate, timeOf, toast } from './ui.js';
import { openPlayer } from './player.js';
import { finishConnect, linked } from './auth.js';
import { canOffer, fetchMissing, isWorking, offerUpload, startCloud, touched } from './cloud.js';

const returned = finishConnect(); // 구글 로그인에서 돌아온 경우 주소를 먼저 정리한다

const view = $('view');
let clips = [];          // 삭제되지 않은 영상
let titles = new Map();  // 날짜 → 제목
let local = new Set();   // 이 기기에 사본이 있는 영상 id
let busy = false;
const thumbs = new Map();   // 영상 id → 썸네일 주소
let fileUrls = new Map();   // 지금 보는 날짜의 영상 주소

/* ---------- 데이터 ---------- */

async function refresh() {
  const [c, d, ids] = await Promise.all([db.allClips(), db.allDays(), db.localIds()]);
  local = ids;
  clips = c.filter(x => !x.deleted);
  titles = new Map(d.map(x => [x.date, x.title]));
  return c;
}

// 두 기기에서 같은 날에 따로 넣어 순번이 겹치면 시간순으로 보여 준다
function clipsOn(date) {
  const list = clips.filter(c => c.date === date);
  const clash = new Set(list.map(c => c.order)).size < list.length;
  return list.sort((a, b) => (clash ? 0 : a.order - b.order) || a.takenAt - b.takenAt || (a.id < b.id ? -1 : 1));
}
const daysDesc = () => [...new Set(clips.map(c => c.date))].sort().reverse();

// 날짜에 영상을 넣는다. 손으로 순서를 바꾼 날이면 뒤에 붙이고, 아니면 시간순으로 끼운다.
function placeInto(date, incoming) {
  const ids = new Set(incoming.map(c => c.id));
  const existing = clipsOn(date).filter(c => !ids.has(c.id));
  const byTime = (a, b) => a.takenAt - b.takenAt;
  const inOrder = existing.every((c, i) => !i || existing[i - 1].takenAt <= c.takenAt);
  const list = inOrder ? [...existing, ...incoming].sort(byTime) : [...existing, ...incoming.sort(byTime)];
  list.forEach((c, i) => { c.order = i; c.date = date; });
  return list;
}

const moveDay = (ms, key) => {
  const t = new Date(ms), [y, m, d] = key.split('-').map(Number);
  return +new Date(y, m - 1, d, t.getHours(), t.getMinutes(), t.getSeconds());
};

function newId() {
  return [...crypto.getRandomValues(new Uint8Array(12))].map(b => b.toString(16).padStart(2, '0')).join('');
}

function thumbUrl(clip) {
  if (!clip.thumb) return null;
  if (!thumbs.has(clip.id)) thumbs.set(clip.id, URL.createObjectURL(clip.thumb));
  return thumbs.get(clip.id);
}

/* ---------- 동영상 추가 ---------- */

async function addFiles(list) {
  if (busy) return toast('지금 추가하는 영상이 끝난 뒤 다시 넣어 주세요');
  const all = [...list], files = all.filter(isVideo);
  if (!files.length) return toast('동영상 파일을 찾지 못했습니다');
  busy = true;
  $('add').disabled = true;
  navigator.storage?.persist?.().catch(() => {});

  const known = new Set(clips.map(c => c.fingerprint));
  const dates = new Set();
  let added = 0, duplicate = 0, failed = 0, full = false;

  for (const [i, file] of files.entries()) {
    toast(`${files.length}개 중 ${i + 1}번째 영상을 정리하고 있습니다`, { progress: i / files.length, hold: true });
    try {
      const print = await fingerprint(file);
      if (known.has(print)) { duplicate++; continue; }
      const [{ date, source }, info] = [await detectDate(file), await inspect(file)];
      const clip = {
        id: newId(), name: file.name, size: file.size, type: file.type, fingerprint: print,
        takenAt: +date, dateSource: source, ...info,
        createdAt: Date.now(), updatedAt: Date.now(), deleted: false,
      };
      const changed = placeInto(toDateKey(date), [clip]);
      await db.addClip(clip, file);
      await db.save({ clips: changed });
      clips.push(clip);
      known.add(print);
      dates.add(clip.date);
      added++;
    } catch (err) {
      console.error(file.name, err);
      failed++;
      if (err?.name === 'QuotaExceededError') { full = true; break; }
    }
  }

  busy = false;
  $('add').disabled = false;
  await refresh();
  if (dates.size === 1 && added) go([...dates][0]); else if (added) go(null);
  const msg = [];
  if (added) msg.push(`${added}개를 ${dates.size}일로 정리했습니다`);
  if (duplicate) msg.push(`이미 있는 영상 ${duplicate}개는 넣지 않았습니다`);
  if (full) msg.push('저장 공간이 부족해 멈췄습니다. 공간을 비운 뒤 나머지를 다시 넣어 주세요');
  else if (failed) msg.push(`${failed}개는 읽지 못했습니다. 기기에 저장된 파일인지 확인해 주세요`);
  toast(msg.join('. '), added && canOffer() ? { action: '드라이브에 올리기', run: offerUpload } : {});
  touched(500);
}

/* ---------- 화면: 목록 ---------- */

function renderList() {
  const days = daysDesc();
  if (!days.length) return renderEmpty();
  const out = [];
  let month = '';
  for (const date of days) {
    const [y, m, d] = date.split('-').map(Number);
    if (month !== `${y}-${m}`) {
      month = `${y}-${m}`;
      out.push(h('h2', { class: 'month' }, `${y}년 ${m}월`));
    }
    const items = clipsOn(date);
    const shown = items.slice(0, 6);
    const title = titles.get(date);
    const unsure = items.filter(c => c.dateSource === 'modified').length;
    out.push(h('a', { class: 'day', href: `#/day/${date}` },
      h('div', { class: 'day-date' }, h('b', {}, String(d)), h('span', {}, weekday(date))),
      h('div', { class: 'day-body' },
        h('h3', { class: title ? null : 'untitled' }, title || '제목 없음'),
        h('p', { class: 'meta' }, `영상 ${items.length}개, ${clock(sum(items))}`,
          unsure ? h('em', {}, `날짜 확인 필요 ${unsure}개`) : null)),
      h('div', { class: 'strip' },
        shown.map(c => h('span', { style: { 'flex-grow': Math.max(c.duration, 1) } }, picture(c))),
        items.length > 6 ? h('span', { class: 'more' }, `+${items.length - 6}`) : null)));
  }
  const foot = h('p', { class: 'foot' });
  const here = clips.filter(c => local.has(c.id));
  foot.textContent = here.length
    ? `영상 ${clips.length}개 가운데 ${here.length}개(${size(here.reduce((n, c) => n + c.size, 0))})가 이 기기에 있습니다.`
    : `영상 ${clips.length}개가 모두 드라이브에 있습니다. 재생할 때 내려받습니다.`;
  view.replaceChildren(h('h1', { class: 'sr' }, '날짜별 영상'), ...out, foot);
}

function renderEmpty() {
  view.replaceChildren(h('section', { class: 'empty' },
    h('h1', {}, '흩어진 영상을', h('br'), '하루 한 편으로'),
    h('p', {}, '카카오톡에서 저장한 동영상을 고르면 날짜별로 나누어 이어서 보여 드립니다. 다른 기기에서 정리한 목록은 드라이브를 연결하면 나타납니다.'),
    h('button', { class: 'btn btn-primary btn-large', type: 'button', onclick: () => $('picker').click() }, '동영상 고르기'),
    h('p', { class: 'hint' }, '여러 개를 한 번에 고르거나 이 화면으로 끌어다 놓을 수 있습니다.')));
}

const sum = items => items.reduce((n, c) => n + (c.duration || 0), 0);
const picture = clip => {
  const src = thumbUrl(clip);
  return src ? h('img', { src, alt: '', loading: 'lazy', decoding: 'async' }) : h('i', { class: 'noimg' });
};

/* ---------- 화면: 하루 ---------- */

let renderToken = 0;

async function renderDay(date) {
  const items = clipsOn(date);
  if (!items.length) { location.replace('#/'); return; }

  // 누르는 즉시 재생할 수 있게 영상 주소를 미리 만든다
  const token = ++renderToken;
  const next = new Map();
  for (const c of items) {
    const file = fileUrls.has(c.id) ? null : await db.getFile(c.id);
    if (token !== renderToken) { for (const [id, u] of next) if (!fileUrls.has(id)) URL.revokeObjectURL(u); return; }
    if (fileUrls.has(c.id) || file) next.set(c.id, fileUrls.get(c.id) ?? URL.createObjectURL(file));
  }
  for (const [id, u] of fileUrls) if (!next.has(id)) URL.revokeObjectURL(u);
  fileUrls = next;

  const missing = items.filter(c => !local.has(c.id));
  const play = async start => {
    if (missing.length) {
      const ok = await fetchMissing(missing);
      await refresh();
      if (routeDate() !== date) return;
      await render();
      if (!ok) return;
    }
    // 내려받지 못한 영상은 빼고 재생한다
    const ready = clipsOn(date).filter(c => fileUrls.get(c.id));
    if (!ready.length) return;
    openPlayer({
      date, title: titles.get(date) ?? '',
      start: Math.max(0, ready.findIndex(c => c.id === items[start].id)),
      items: ready.map(c => ({ url: fileUrls.get(c.id), duration: c.duration })),
    });
  };

  const cover = thumbUrl(items.find(c => c.thumb) ?? items[0]);
  const title = h('input', {
    class: 'title', type: 'text', value: titles.get(date) ?? '', maxlength: 60,
    placeholder: '제목을 입력하세요', 'aria-label': '제목', autocomplete: 'off', enterkeyhint: 'done',
    oninput: e => saveTitle(date, e.target.value),
    onkeydown: e => { if (e.key === 'Enter' && !e.isComposing) e.target.blur(); },
  });

  view.replaceChildren(
    h('a', { class: 'back', href: '#/' }, icon('back'), '전체 날짜'),
    h('div', { class: 'detail' },
      h('button', { class: 'cover', type: 'button', 'data-key': 'cover', 'aria-label': '이어보기', onclick: () => play(0) },
        cover ? [h('img', { class: 'blur', src: cover, alt: '' }), h('img', { src: cover, alt: '' })] : null,
        h('span', { class: 'cover-play' }, icon('play'), missing.length
          ? `내려받아 이어보기 ${size(missing.reduce((n, c) => n + c.size, 0))}` : `이어보기 ${clock(sum(items))}`)),
      h('div', { class: 'info' },
        h('div', { class: 'info-date' },
          h('h1', {}, longDate(date)),
          h('button', { class: 'link', type: 'button', 'data-key': 'day-date', onclick: () => changeDayDate(date) }, '날짜 변경')),
        title,
        h('ol', { class: 'clips' }, items.map((c, i) => clipRow(c, i, items, play))))));
}

function clipRow(c, i, items, play) {
  const n = i + 1;
  const btn = (name, label, onclick, disabled) => h('button', {
    class: 'icon', type: 'button', title: label, 'aria-label': `${n}번째 영상 ${label}`,
    'data-key': `${c.id}-${name}`, disabled, onclick,
  }, icon(name));
  return h('li', { class: 'clip' },
    h('button', { class: 'clip-thumb', type: 'button', 'aria-label': `${n}번째 영상부터 재생`, 'data-key': `${c.id}-play`, onclick: () => play(i) },
      picture(c), h('span', {}, clock(c.duration))),
    h('div', { class: 'clip-info' },
      h('b', {}, `${n}번째 영상`),
      h('span', {}, c.dateSource === 'modified' ? '촬영 시각 모름' : timeOf(c.takenAt)),
      c.dateSource === 'modified' ? h('em', {}, '날짜 확인 필요') : null,
      local.has(c.id) ? null : h('span', {}, '드라이브에 보관'),
      c.width ? null : h('em', {}, '이 기기에서 재생 불가')),
    h('div', { class: 'clip-actions' },
      btn('up', '위로', () => reorder(items, i, -1), i === 0),
      btn('down', '아래로', () => reorder(items, i, 1), i === items.length - 1),
      btn('calendar', '날짜 변경', () => changeClipDate(c)),
      btn('trash', '삭제', () => remove(c))));
}

/* ---------- 편집 ---------- */

let titleQueue = Promise.resolve();
function saveTitle(date, value) {
  titles.set(date, value.trim());
  titleQueue = titleQueue
    .then(() => db.save({ days: [{ date, title: value.trim() }] }))
    .then(() => touched())
    .catch(() => toast('제목을 저장하지 못했습니다. 저장 공간을 확인해 주세요'));
}

const guard = fn => async (...args) => {
  try { await fn(...args); touched(); } catch (err) {
    console.error(err);
    await refresh();
    await render();
    toast('변경 내용을 저장하지 못했습니다. 다시 시도해 주세요');
  }
};

const reorder = guard(async (items, i, step) => {
  const list = [...items];
  [list[i], list[i + step]] = [list[i + step], list[i]];
  list.forEach((c, n) => { c.order = n; });
  await db.save({ clips: list });
  await render();
});

const remove = guard(async clip => {
  clip.deleted = true;
  await db.save({ clips: [clip] });
  clips = clips.filter(c => c !== clip);
  await render();
  toast(linked() ? '모든 기기의 앱에서 삭제합니다. 드라이브 사본은 휴지통으로 갑니다' : '앱에서 삭제했습니다. 기기의 원본은 그대로입니다', {
    action: '되돌리기',
    run: guard(async () => {
      clip.deleted = false;
      await db.save({ clips: [clip] });
      clips.push(clip);
      await render();
    }),
    expire: () => db.purge([clip]).then(() => touched(500)).catch(console.error),
  });
});

function askDate({ heading, help, value, note }) {
  const dlg = $('date-dialog'), input = $('date-input');
  $('date-heading').textContent = heading;
  $('date-help').textContent = help;
  input.value = value;
  const update = () => { $('date-note').textContent = input.value !== value && input.validity.valid ? note(input.value) : ''; };
  input.oninput = update;
  update();
  dlg.returnValue = '';
  dlg.showModal();
  return new Promise(resolve => {
    dlg.addEventListener('close', () => resolve(dlg.returnValue === 'ok' ? input.value : null), { once: true });
  });
}

const existingNote = key => {
  const n = clipsOn(key).length;
  return n ? `${longDate(key)}에 이미 있는 영상 ${n}개와 합쳐집니다.` : '';
};

const changeClipDate = guard(async clip => {
  const key = await askDate({
    heading: '영상 날짜 변경', help: '이 영상만 고른 날짜로 옮깁니다.', value: clip.date, note: existingNote,
  });
  if (!key) return;
  const from = clip.date;
  clip.dateSource = 'user';
  clip.takenAt = moveDay(clip.takenAt, key);
  const changed = key === from ? [clip] : placeInto(key, [clip]);
  await db.save({ clips: changed });
  await render();
  if (key !== from) toast(`${longDate(key)}로 옮겼습니다`, { action: '그 날짜 보기', run: () => go(key) });
});

const changeDayDate = guard(async date => {
  const items = clipsOn(date);
  const key = await askDate({
    heading: '하루 전체 날짜 변경', help: `영상 ${items.length}개를 모두 고른 날짜로 옮깁니다.`, value: date, note: existingNote,
  });
  if (!key) return;
  for (const c of items) { c.dateSource = 'user'; c.takenAt = moveDay(c.takenAt, key); }
  if (key === date) { await db.save({ clips: items }); return render(); }
  // 손으로 정한 순서를 지키며 옮긴다
  const title = titles.get(key) || titles.get(date) || '';
  const target = clipsOn(key);
  const moved = target.length ? placeInto(key, items) : items.map((c, i) => Object.assign(c, { date: key, order: i }));
  await titleQueue;
  await db.save({ clips: moved, days: [{ date, title: '' }, { date: key, title }] });
  titles.set(date, '');
  titles.set(key, title);
  location.replace(`#/day/${key}`);
});

/* ---------- 이동 ---------- */

const routeDate = () => location.hash.match(/^#\/day\/(\d{4}-\d{2}-\d{2})$/)?.[1];

function go(date) {
  const hash = date ? `#/day/${date}` : '#/';
  if (location.hash === hash) return render();
  location.hash = hash;
}

// 다른 기기에서 바뀐 내용을 화면에 반영한다. 제목 입력, 재생, 날짜 선택 중이면 끝난 뒤에 한다.
let waiting = false;
const occupied = () => busy || document.activeElement?.classList.contains('title') || $('player').open || $('date-dialog').open;
async function showChanges() {
  if (occupied()) { waiting = true; return; }
  waiting = false;
  await titleQueue;
  await refresh();
  await render();
}
const catchUp = () => setTimeout(() => { if (waiting) showChanges(); }, 300);
view.addEventListener('focusout', catchUp);
$('player').addEventListener('close', catchUp);
$('date-dialog').addEventListener('close', catchUp);

async function render() {
  const key = document.activeElement?.dataset?.key;
  const date = routeDate();
  if (date) await renderDay(date);
  else { renderToken++; renderList(); }
  if (key) {
    const again = view.querySelector(`[data-key="${key}"]`);
    // 맨 위·맨 아래에 닿아 버튼이 꺼지면 반대쪽 버튼으로 초점을 옮긴다
    (again?.disabled ? again.parentElement.querySelector('button:not(:disabled)') : again)?.focus({ preventScroll: true });
  }
}

addEventListener('hashchange', async () => {
  await render();
  scrollTo(0, 0);
  view.focus({ preventScroll: true });
});

/* ---------- 시작 ---------- */

$('add').onclick = () => $('picker').click();
$('picker').onchange = e => { const f = [...e.target.files]; e.target.value = ''; if (f.length) addFiles(f); };

let depth = 0;
const hasFiles = e => e.dataTransfer?.types.includes('Files');
addEventListener('dragenter', e => { if (hasFiles(e)) { depth++; $('drop').hidden = false; } });
addEventListener('dragleave', e => { if (hasFiles(e) && --depth <= 0) { depth = 0; $('drop').hidden = true; } });
addEventListener('dragover', e => { if (hasFiles(e)) e.preventDefault(); });
addEventListener('drop', e => {
  if (!hasFiles(e)) return;
  e.preventDefault();
  depth = 0;
  $('drop').hidden = true;
  addFiles(e.dataTransfer.files);
});
addEventListener('beforeunload', e => { if (busy || isWorking()) e.preventDefault(); });

try {
  const all = await refresh();
  await render();
  // 지난번에 되돌리지 않고 닫은 삭제 항목의 용량을 비운다
  const stale = all.filter(c => c.deleted && !c.purged);
  if (stale.length) await db.purge(stale);
  startCloud({ returned, isBusy: () => busy, onChange: showChanges });
} catch (err) {
  console.error(err);
  view.replaceChildren(h('section', { class: 'empty' },
    h('h1', {}, '저장소를 열 수 없습니다'),
    h('p', {}, '비공개(시크릿) 창이나 저장 공간이 가득 찬 기기에서는 영상을 보관할 수 없습니다. 일반 창에서 다시 열어 주세요.')));
}

// 서버가 꺼져 있거나 인터넷이 없어도 앱이 열리게 한다
navigator.serviceWorker?.register('sw.js').catch(console.error);
