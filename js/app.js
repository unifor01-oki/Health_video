import * as db from './db.js';
import { dateFromName, detectDate, fingerprint, inspect, isVideo, toDateKey } from './media.js';
import { $, app, h, icon, isApple, isPhone, clock, size, weekday, longDate, timeOf, toast } from './ui.js';
import { openPlayer } from './player.js';
import { editTexts } from './texts.js';
import * as box from './box.js';
import { fetchMissing, isWorking, startCloud, touched } from './cloud.js';
import { device } from './sync.js';
import './menu.js';

const view = $('view');
let clips = [];          // 삭제되지 않은 영상
let titles = new Map();  // 날짜 → 제목
let local = new Set();   // 이 기기에 사본이 있는 영상 id
let busy = false;
const thumbs = new Map();   // 영상 id → 썸네일 주소
let fileUrls = new Map();   // 지금 보는 날짜의 영상 주소

/* ---------- 데이터 ---------- */

async function refresh() {
  const [c, d, l] = await Promise.all([db.allClips(), db.allDays(), db.localIds()]);
  local = l;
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

// 갤러리 선택기는 파일 이름과 수정일을 숨기고 "지금"을 알려 주는 일이 있다.
// 넣은 시각과 거의 같은 날짜는 영상의 날짜가 아니라고 본다.
const dateUnknown = c => (c.dateSource === 'modified' || c.dateSource === 'video') && Math.abs(c.takenAt - c.createdAt) < 30 * 60000;

// 사용자가 정한 날짜로 바꾼다. 원래 시각을 몰랐으면 시각은 표시하지 않는다
function setDate(c, key) {
  if (c.dateSource === 'modified' || dateUnknown(c)) c.noTime = true;
  c.dateSource = 'user';
  c.takenAt = moveDay(c.takenAt, key);
}

function newId() {
  return [...crypto.getRandomValues(new Uint8Array(12))].map(b => b.toString(16).padStart(2, '0')).join('');
}

function thumbUrl(clip) {
  if (!clip.thumb) return null;
  if (!thumbs.has(clip.id)) thumbs.set(clip.id, URL.createObjectURL(clip.thumb));
  return thumbs.get(clip.id);
}

/* ---------- 동영상 추가 ---------- */

// dates: 갤럭시용 앱이 갤러리에서 읽어 온 날짜 (파일 → { date, source })
async function addFiles(list, { camera = false, dates: given } = {}) {
  if (busy) return toast('지금 추가하는 영상이 끝난 뒤 다시 넣어 주세요');
  const all = [...list], files = all.filter(isVideo);
  if (!files.length) return toast('동영상 파일을 찾지 못했습니다');
  busy = true;
  $('add').disabled = true;
  navigator.storage?.persist?.().catch(() => {});

  const known = new Map(clips.map(c => [c.fingerprint, c]));
  const dates = new Set();
  let added = 0, duplicate = 0, fixed = 0, failed = 0, full = false;

  for (const [i, file] of files.entries()) {
    toast(`${files.length}개 중 ${i + 1}번째 영상을 정리하고 있습니다`, { progress: i / files.length, hold: true });
    try {
      const print = await fingerprint(file);
      const told = given?.get(file), old = known.get(print);
      if (old && told?.date && ['modified', 'video'].includes(old.dateSource) && old.date !== toDateKey(told.date)) {
        // 전에 날짜를 잘못 알고 넣은 영상은 갤러리의 날짜로 바로잡는다
        Object.assign(old, { name: file.name, takenAt: +told.date, dateSource: told.source, noTime: false });
        await db.save({ clips: placeInto(toDateKey(told.date), [old]) });
        dates.add(old.date);
        fixed++;
        continue;
      }
      if (old) { duplicate++; continue; }
      const [{ date, source }, info] = [told?.date ? told : await detectDate(file), await inspect(file)];
      const clip = {
        id: newId(), name: file.name, size: file.size, type: file.type, fingerprint: print,
        takenAt: +date, dateSource: camera ? 'camera' : source, ...info,
        createdAt: Date.now(), updatedAt: Date.now(), deleted: false,
      };
      const changed = placeInto(toDateKey(date), [clip]);
      await db.addClip(clip, file);
      await db.save({ clips: changed });
      clips.push(clip);
      known.set(print, clip);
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
  if (dates.size === 1) go([...dates][0]); else if (dates.size) go(null);
  const msg = [];
  if (added) msg.push(`${added}개를 ${dates.size}일로 정리했습니다`);
  if (fixed) msg.push(`이미 있던 영상 ${fixed}개의 날짜를 바로잡았습니다`);
  if (duplicate) msg.push(`이미 있는 영상 ${duplicate}개는 넣지 않았습니다`);
  if (full) msg.push('저장 공간이 부족해 멈췄습니다. 공간을 비운 뒤 나머지를 다시 넣어 주세요');
  else if (failed) msg.push(`${failed}개는 읽지 못했습니다. 기기에 저장된 파일인지 확인해 주세요`);
  toast(msg.join('. '));
  await askUnknown();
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
    const unsure = items.filter(c => c.dateSource === 'modified' || dateUnknown(c)).length;
    out.push(h('a', { class: 'day', href: `#/day/${date}` },
      h('div', { class: 'day-date' }, h('span', { class: 'ym' }, `${y}.${m}.`), h('b', {}, String(d)), h('span', {}, weekday(date))),
      h('div', { class: 'day-body' },
        h('h3', { class: title ? null : 'untitled' }, title || '제목 없음'),
        h('p', { class: 'meta' }, `영상 ${items.length}개, ${clock(sum(items))}`,
          unsure ? h('em', {}, `날짜 확인 필요 ${unsure}개`) : null)),
      h('div', { class: 'strip' },
        shown.map(c => h('span', { style: { 'flex-grow': Math.max(c.duration, 1) } }, picture(c))),
        items.length > 6 ? h('span', { class: 'more' }, `+${items.length - 6}`) : null)));
  }
  const foot = h('p', { class: 'foot' });
  const here = clips.filter(c => local.has(c.id)), room = size(here.reduce((n, c) => n + c.size, 0));
  foot.textContent = here.length === clips.length ? `이 기기에 영상 ${clips.length}개, ${room}를 보관하고 있습니다.`
    : `영상 ${clips.length}개 가운데 ${here.length}개가 이 기기에 있습니다. 나머지는 함께 보는 곳에서 받아 옵니다.`;
  view.replaceChildren(h('h1', { class: 'sr' }, '날짜별 영상'), ...out, foot);
}

function renderEmpty() {
  view.replaceChildren(h('section', { class: 'empty' },
    h('h1', {}, '흩어진 영상을', h('br'), '하루 한 편으로'),
    h('p', {}, '카카오톡에서 저장한 동영상을 고르면 날짜별로 나누어 이어서 보여 드립니다. 영상은 이 기기에 보관됩니다.'),
    h('button', { class: 'btn btn-primary btn-large', type: 'button', onclick: () => chooseVideos() }, '동영상 고르기'),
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
    const ready = missing.length ? clipsOn(date).filter(c => fileUrls.get(c.id)) : items;
    if (!ready.length) return;
    openPlayer({
      date, title: titles.get(date) ?? '',
      start: Math.max(0, ready.findIndex(c => c.id === items[start].id)),
      items: ready.map(c => ({ url: fileUrls.get(c.id) ?? '', duration: c.duration, texts: c.texts })),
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
        moreButton() || '',
        h('ol', { class: 'clips' }, items.map((c, i) => clipRow(c, i, items, play))))));
}

// 아이폰은 이 화면에서도 사진 앱의 영상을 한 번에 추가한다
const moreButton = () => isApple && h('button', { class: 'btn day-more', type: 'button', 'data-key': 'more', onclick: chooseVideos }, '사진 앱에서 여러 개 추가');


// 함께 보는 영상은 올린 사람과 영상함 주인만 지운다
const mayRemove = c => !box.room() || !c.by || c.by === device || box.owner()?.at === box.room().at;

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
      h('span', {}, c.dateSource === 'modified' || c.noTime || dateUnknown(c) ? '시각 모름' : timeOf(c.takenAt)),
      c.dateSource === 'modified' || dateUnknown(c) ? h('em', {}, '날짜 확인 필요') : null,
      c.texts?.length ? h('span', { class: 'has-text' }, `글자: ${c.texts[0].text}${c.texts.length > 1 ? ` 외 ${c.texts.length - 1}개` : ''}`) : null,
      local.has(c.id) ? null : h('span', {}, '아직 받지 않음'),
      c.width ? null : h('em', {}, '이 기기에서 재생 불가')),
    h('div', { class: 'clip-actions' },
      btn('text', '글자 넣기', () => editClip(c), !c.width || !local.has(c.id)),
      btn('up', '위로', () => reorder(items, i, -1), i === 0),
      btn('down', '아래로', () => reorder(items, i, 1), i === items.length - 1),
      btn('calendar', '날짜 변경', () => changeClipDate(c)),
      btn('trash', mayRemove(c) ? '삭제' : '삭제는 올린 사람만 할 수 있습니다', () => remove(c), !mayRemove(c))));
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

const editClip = guard(async clip => {
  const texts = await editTexts(fileUrls.get(clip.id), clip.texts);
  if (!texts) return;
  clip.texts = texts;
  await db.save({ clips: [clip] });
  await render();
  toast('글자를 저장했습니다');
});

const remove = guard(async clip => {
  clip.deleted = true;
  await db.save({ clips: [clip] });
  clips = clips.filter(c => c !== clip);
  await render();
  toast(box.room() ? '함께 보는 모두의 앱에서 삭제합니다. 갤러리의 원본은 그대로입니다' : '앱에서 삭제했습니다. 기기의 원본은 그대로입니다', {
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

// 날짜를 알 수 없는 영상을 모아 한 번에 묻는다. "나중에"를 누른 영상은 다시 묻지 않는다.
const askUnknown = guard(async () => {
  const list = clips.filter(c => dateUnknown(c) && !c.asked).sort((a, b) => a.createdAt - b.createdAt);
  if (!list.length || $('fresh-dialog').open) return;
  const dlg = $('when-dialog');
  $('when-text').textContent = `휴대폰이 영상 ${list.length}개의 원래 날짜를 알려 주지 않았습니다. 카카오톡에서 받은 날짜를 골라 주세요.`;
  const inputs = list.map((c, i) => h('input', { type: 'date', min: '1990-01-01', max: '2099-12-31', 'aria-label': `${i + 1}번째 영상 날짜` }));
  $('when-list').replaceChildren(...list.map((c, i) => h('li', {}, h('div', { class: 'pic' }, picture(c)), inputs[i])));
  $('when-all').value = '';
  $('when-all').oninput = e => { if (e.target.validity.valid && e.target.value) for (const x of inputs) x.value = e.target.value; };
  dlg.returnValue = '';
  dlg.showModal();
  await new Promise(done => dlg.addEventListener('close', done, { once: true }));

  const byDate = new Map();
  list.forEach((c, i) => {
    const key = dlg.returnValue === 'ok' ? inputs[i].value : '';
    if (!key) { c.asked = true; return; }
    setDate(c, key);
    byDate.set(key, [...byDate.get(key) ?? [], c]);
  });
  const changed = new Set(list);
  for (const [key, group] of byDate) for (const c of placeInto(key, group)) changed.add(c);
  await db.save({ clips: [...changed] });
  if (byDate.size === 1) go([...byDate.keys()][0]);
  else if (byDate.size) go(null);
  else await render();
  if (byDate.size) toast('고른 날짜로 정리했습니다');
});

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
  setDate(clip, key);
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
  for (const c of items) setDate(c, key);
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

// 다른 기기에서 바뀐 내용을 화면에 반영한다. 제목 입력, 재생, 편집 중이면 끝난 뒤에 한다.
let waiting = false;
const WINDOWS = ['player', 'editor', 'date-dialog', 'when-dialog'];
const occupied = () => busy || document.activeElement?.classList.contains('title') || WINDOWS.some(id => $(id).open);
async function showChanges() {
  if (occupied()) { waiting = true; return; }
  waiting = false;
  await titleQueue;
  await refresh();
  await render();
}
const catchUp = () => setTimeout(() => { if (waiting) showChanges(); }, 300);
view.addEventListener('focusout', catchUp);
for (const id of WINDOWS) $(id).addEventListener('close', catchUp);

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

// 이전 버전에서 넣은 영상이 남아 있으면 한 번만 묻는다
function offerFreshStart() {
  if (localStorage.getItem('fresh')) return;
  if (!clips.length) { localStorage.setItem('fresh', '1'); return; }
  $('fresh-text').textContent = `전에 넣은 영상 ${clips.length}개가 이 앱에 남아 있습니다. 모두 지우고 새로 시작할 수 있습니다. 갤러리와 파일에 있는 원본은 지워지지 않습니다.`;
  $('fresh-keep').onclick = () => { localStorage.setItem('fresh', '1'); $('fresh-dialog').close(); askUnknown(); };
  $('fresh-go').onclick = e => { e.target.disabled = true; box.startOver(); };
  $('fresh-dialog').showModal();
}

// 카카오톡 같은 앱 안의 브라우저는 저장소가 따로라 설치한 앱에서 영상이 보이지 않는다
function warnInApp() {
  if (app) return;
  const ua = navigator.userAgent, kakao = /KAKAOTALK/i.test(ua);
  if (!kakao && !/NAVER\(inapp|Instagram|FBAN|FBAV|Line\/|; wv\)/.test(ua)) return;
  $('inapp').hidden = false;
  if (kakao) $('inapp-open').href = `kakaotalk://web/openExternal?url=${encodeURIComponent(box.link())}`;
  else if (/Android/.test(ua)) $('inapp-open').href = `intent://${box.link().replace(/^https?:\/\//, '')}#Intent;scheme=https;package=com.android.chrome;end`;
  else $('inapp-open').hidden = true;
}

// 갤러리 등에서 공유로 보낸 영상. sw.js 가 받아 둔 것을 꺼내 넣는다.
async function receiveShared() {
  if (app) return receiveFromApp();
  if (!box.shared || !globalThis.caches) return;
  const inbox = await caches.open('Health_video-inbox');
  const files = [], keys = await inbox.keys();
  for (const key of keys) {
    const res = await inbox.match(key);
    const blob = await res.blob();
    files.push(new File([blob], decodeURIComponent(res.headers.get('X-Name')), {
      type: res.headers.get('Content-Type'), lastModified: Number(res.headers.get('X-Modified')),
    }));
  }
  if (files.length) await addFiles(files);
  else toast('공유한 영상을 받지 못했습니다. 동영상 추가를 눌러 골라 주세요');
  for (const key of keys) await inbox.delete(key);
}

async function receiveFromApp() {
  const list = JSON.parse(app.shared());
  if (!list.length) return;
  for (const d of document.querySelectorAll('dialog[open]')) d.close();
  const dates = new Map();
  try {
    for (const [i, x] of list.entries()) {
      toast(`공유한 영상 ${list.length}개를 받고 있습니다`, { progress: i / list.length, hold: true });
      const res = await fetch(`https://shared.health-video.invalid/${i}?${Date.now()}`);
      if (!res.ok) throw new Error(`${x.name} ${res.status}`);
      const file = new File([await res.blob()], x.name, { type: x.type, lastModified: x.date || Date.now() });
      dates.set(file, x.date ? { date: new Date(x.date), source: 'gallery' } : null);
    }
    app.sharedDone();
  } catch (err) {
    console.error(err);
    return toast('공유한 영상을 받지 못했습니다. 추가를 눌러 갤러리에서 골라 주세요');
  }
  await addFiles([...dates.keys()], { dates });
}
if (app) addEventListener('healthapp-shared', () => receiveFromApp());

/* ---------- 시작 ---------- */

box.apply();
warnInApp();

// 안드로이드는 요청한 형식에 따라 갤러리가 빠지거나 파일 탐색기가 빠지므로 먼저 묻는다.
// 아이폰은 사진 보관함과 파일을 고르는 메뉴가 기본으로 나온다.
const ACCEPT = $('picker').accept;
let camera = false;
function pick(accept, shoot = false) {
  camera = shoot;
  $('add-dialog').close();
  $('picker').accept = accept;
  $('picker').toggleAttribute('capture', Boolean(camera));
  $('picker').multiple = !camera;
  $('picker').click();
}
function chooseVideos() {
  if (isPhone && !isApple) $('add-dialog').showModal();
  else pick(isApple ? 'video/*' : ACCEPT);
}
$('add').onclick = chooseVideos;
$('from-gallery').onclick = () => pick('video/*');
if (!app) $('gallery-help').textContent = '갤럭시용 앱에서는 삼성 갤러리가 바로 열리고 날짜도 그대로 저장됩니다.';
indexedDB.deleteDatabase('Health_video-folders'); // 없앤 폴더 연결 기능이 남긴 기록
$('from-camera').onclick = () => pick('video/*', true);
$('from-files').onclick = () => pick('');
$('add-close').append(icon('close'));
$('add-close').onclick = () => $('add-dialog').close();
$('picker').onchange = e => { const f = [...e.target.files]; e.target.value = ''; if (f.length) addFiles(f, { camera, dates: app && !camera && toldDates(f) }); };

// 앱이 고른 순서대로 알려 준 날짜를 파일과 짝짓는다. 파일 목록에서 고른 것은 이름의 날짜가 먼저다.
function toldDates(files) {
  const list = JSON.parse(app.picked());
  if (list.length !== files.length) return null;
  const gallery = $('picker').accept === 'video/*';
  return new Map(files.flatMap((f, i) => list[i].date && (gallery || !dateFromName(f.name))
    ? [[f, { date: new Date(list[i].date), source: 'gallery' }]] : []));
}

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
  offerFreshStart();
  await receiveShared();
  await askUnknown();
  startCloud({ isBusy: () => busy, onChange: showChanges });
} catch (err) {
  console.error(err);
  view.replaceChildren(h('section', { class: 'empty' },
    h('h1', {}, '저장소를 열 수 없습니다'),
    h('p', {}, '비공개(시크릿) 창이나 저장 공간이 가득 찬 기기에서는 영상을 보관할 수 없습니다. 일반 창에서 다시 열어 주세요.')));
}

// 서버가 꺼져 있거나 인터넷이 없어도 앱이 열리게 한다
navigator.serviceWorker?.register('sw.js').catch(console.error);
