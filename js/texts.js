// 영상 위의 글자. 원본 영상은 건드리지 않고 위에 겹쳐 보여 준다.
// 글자 하나: { id, text, x, y, size, color, box, from, to }
//   x, y 는 화면 안 위치(0~1), size 는 영상 짧은 변의 %, to 가 null 이면 끝까지

import { $, h, icon, clock } from './ui.js';

const COLORS = [['#ffffff', '흰색'], ['#1c1416', '검정'], ['#ffd95a', '노랑'], ['#ff9fb2', '분홍'], ['#8fd6ff', '하늘']];
const shows = (t, at) => at >= t.from - 0.05 && (t.to == null || at <= t.to);

// 여백을 뺀 실제 영상 자리에 글자 층을 맞춘다
export function fit(layer, video) {
  const W = video.clientWidth, H = video.clientHeight, vw = video.videoWidth, vh = video.videoHeight;
  if (!vw || !W) { layer.style.width = '0'; return; }
  const k = Math.min(W / vw, H / vh), w = vw * k, ht = vh * k;
  Object.assign(layer.style, { left: `${(W - w) / 2}px`, top: `${(H - ht) / 2}px`, width: `${w}px`, height: `${ht}px` });
}

export function paint(layer, texts, at, selected) {
  const keep = new Set();
  for (const t of texts ?? []) {
    const on = shows(t, at);
    if (!on && t.id !== selected) continue;
    keep.add(t.id);
    let el = layer.querySelector(`[data-text="${t.id}"]`);
    if (!el) { el = h('span', { class: 'caption', 'data-text': t.id }); layer.append(el); }
    const look = JSON.stringify([t, on, selected]);
    if (el.dataset.look === look) continue;
    el.dataset.look = look;
    el.textContent = t.text || (selected ? '글자를 입력하세요' : '');
    el.classList.toggle('boxed', t.box);
    el.classList.toggle('dark', t.color === COLORS[1][0]);
    el.classList.toggle('selected', t.id === selected);
    el.classList.toggle('off', !on);
    Object.assign(el.style, { left: `${t.x * 100}%`, top: `${t.y * 100}%`, fontSize: `${t.size}cqmin`, color: t.color });
  }
  for (const el of [...layer.children]) if (!keep.has(el.dataset.text)) el.remove();
}

/* ---------- 편집기 ---------- */

const dialog = $('editor'), video = $('e-video'), layer = $('e-layer'), scrub = $('e-scrub');
let texts = [], current = null, finish = null, frame, before = '';

const chosen = () => texts.find(t => t.id === current);
const length = () => Number.isFinite(video.duration) ? video.duration : 0;

function draw() {
  const t = chosen();
  $('e-list').replaceChildren(...texts.map((x, i) => h('button', {
    type: 'button', class: 'chip', 'aria-pressed': String(x.id === current), onclick: () => select(x.id, true),
  }, x.text.trim().split('\n')[0] || `글자 ${i + 1}`)));
  $('e-fields').hidden = !t;
  $('e-empty').hidden = Boolean(t);
  if (!t) return;
  if ($('e-text').value !== t.text) $('e-text').value = t.text;
  $('e-size').value = t.size;
  $('e-box').checked = t.box;
  for (const b of $('e-colors').children) b.setAttribute('aria-pressed', String(b.dataset.color === t.color));
  $('e-when').textContent = !t.from && t.to == null ? '영상 내내 보입니다' : `${clock(t.from)}부터 ${t.to == null ? '끝' : clock(t.to)}까지 보입니다`;
  $('e-all').hidden = !t.from && t.to == null;
}

function select(id, jump) {
  current = id;
  const t = chosen();
  if (jump && t && !shows(t, video.currentTime)) video.currentTime = t.from;
  draw();
}

function change(patch) {
  const t = chosen();
  if (t) { Object.assign(t, patch); draw(); }
}

function add() {
  const t = {
    id: Math.random().toString(36).slice(2, 10), text: '', x: 0.5, y: Math.max(0.2, 0.84 - texts.length * 0.16),
    size: 8, color: COLORS[0][0], box: false, from: 0, to: null,
  };
  texts.push(t);
  select(t.id);
  $('e-text').focus();
}

function tick() {
  fit(layer, video);
  paint(layer, texts, video.currentTime, current);
  if (document.activeElement !== scrub || !video.paused) scrub.value = video.currentTime;
  $('e-clock').textContent = `${clock(video.currentTime)} / ${clock(length())}`;
  frame = requestAnimationFrame(tick);
}

// 편집 창을 열고, 닫힐 때 바뀐 글자 목록을 돌려준다. 바뀌지 않았으면 null
export function editTexts(url, saved) {
  texts = structuredClone(saved ?? []);
  before = JSON.stringify(texts);
  current = null;
  video.src = url;
  video.load();
  dialog.showModal();
  select(texts[0]?.id ?? null);
  tick();
  return new Promise(resolve => { finish = resolve; });
}

dialog.addEventListener('close', () => {
  cancelAnimationFrame(frame);
  video.pause();
  video.removeAttribute('src');
  video.load();
  layer.replaceChildren();
  const result = texts.filter(t => t.text.trim());
  finish?.(JSON.stringify(result) === before ? null : result);
  finish = null;
});

const playIcon = () => {
  $('e-play').replaceChildren(icon(video.paused ? 'play' : 'pause'));
  $('e-play').setAttribute('aria-label', video.paused ? '재생' : '일시정지');
};
playIcon();
video.addEventListener('play', playIcon);
video.addEventListener('pause', playIcon);
video.addEventListener('loadedmetadata', () => { scrub.max = length(); });

$('e-done').onclick = () => dialog.close();
$('e-add').onclick = add;
$('e-play').onclick = () => { if (video.paused) video.play().catch(() => {}); else video.pause(); };
scrub.oninput = () => { video.pause(); video.currentTime = +scrub.value; };
$('e-text').oninput = e => change({ text: e.target.value });
$('e-size').oninput = e => change({ size: +e.target.value });
$('e-box').onchange = e => change({ box: e.target.checked });
$('e-from').onclick = () => {
  const at = video.currentTime, t = chosen();
  change({ from: at, to: t.to != null && t.to <= at ? null : t.to });
};
$('e-to').onclick = () => {
  const at = Math.max(0.2, video.currentTime), t = chosen();
  video.pause();
  change({ to: at, from: t.from >= at ? 0 : t.from });
};
$('e-all').onclick = () => change({ from: 0, to: null });
$('e-delete').onclick = () => {
  texts = texts.filter(t => t.id !== current);
  select(texts.at(-1)?.id ?? null);
};
$('e-colors').append(...COLORS.map(([color, name]) => h('button', {
  type: 'button', class: 'swatch', 'data-color': color, 'aria-label': name, title: name, style: { '--c': color }, onclick: () => change({ color }),
})));

// 글자를 끌어서 옮긴다
layer.addEventListener('pointerdown', e => {
  const el = e.target.closest('.caption');
  if (!el) return;
  e.preventDefault();
  select(el.dataset.text);
  const t = chosen(), rect = layer.getBoundingClientRect();
  const dx = t.x - (e.clientX - rect.left) / rect.width, dy = t.y - (e.clientY - rect.top) / rect.height;
  const limit = v => Math.max(0.03, Math.min(0.97, v));
  const move = m => change({ x: limit((m.clientX - rect.left) / rect.width + dx), y: limit((m.clientY - rect.top) / rect.height + dy) });
  const stop = () => {
    removeEventListener('pointermove', move);
    removeEventListener('pointerup', stop);
    removeEventListener('pointercancel', stop);
  };
  addEventListener('pointermove', move);
  addEventListener('pointerup', stop);
  addEventListener('pointercancel', stop);
});
