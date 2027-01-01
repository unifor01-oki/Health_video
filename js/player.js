// 하루치 영상을 한 편처럼 이어 재생한다.
// 비디오 요소 두 개를 번갈아 쓰며, 다음 영상을 미리 준비해 두었다가 바로 바꾼다.

import { $, h, icon, clock, longDate } from './ui.js';

const dialog = $('player'), stage = $('stage'), scrub = $('scrub'), card = $('titlecard');
const vids = [...stage.querySelectorAll('video')];

let clips = [], starts = [], total = 0;
let cur = 0, idx = 0, playing = false, finished = false;
let idleTimer, msgTimer, cardTimer, frame;

const active = () => vids[cur];
const holds = (v, i) => v.dataset.i === String(i);

function load(v, i) {
  if (holds(v, i)) return;
  v.dataset.i = i;
  v.src = clips[i].url;
  v.load();
}

function seek(v, at) {
  if (v.readyState >= 1) { if (Math.abs(v.currentTime - at) > 0.05) v.currentTime = at; return; }
  if (!at) return;
  const i = v.dataset.i;
  v.addEventListener('loadedmetadata', () => { if (v.dataset.i === i) v.currentTime = at; }, { once: true });
}

function show(i, at, play) {
  if (!holds(active(), i)) {
    active().pause();
    cur = 1 - cur;
    load(active(), i);
  }
  idx = i;
  finished = false;
  vids.forEach((v, n) => v.classList.toggle('on', n === cur));
  const v = active();
  if (v.error) return skip();
  seek(v, at);
  setPlaying(play);
  if (i + 1 < clips.length) load(vids[1 - cur], i + 1);
  $('p-prev').disabled = i === 0;
  $('p-next').disabled = i === clips.length - 1;
}

function setPlaying(on) {
  playing = on;
  const v = active();
  if (on) {
    v.play().catch(err => {
      // 브라우저가 자동 재생을 막으면 재생 버튼을 눌러 달라는 상태로 둔다
      if (err.name === 'NotAllowedError' && v === active()) setPlaying(false);
    });
  } else v.pause();
  const name = finished ? 'replay' : on ? 'pause' : 'play';
  $('p-play').replaceChildren(icon(name));
  $('p-play').setAttribute('aria-label', { replay: '처음부터 다시 보기', pause: '일시정지', play: '재생' }[name]);
  wake();
}

function finish() {
  finished = true;
  setPlaying(false);
}

function skip() {
  say(`${idx + 1}번째 영상은 이 기기에서 재생할 수 없는 형식입니다`);
  if (idx + 1 < clips.length) show(idx + 1, 0, playing);
  else finish();
}

function say(text) {
  clearTimeout(msgTimer);
  $('player-msg').textContent = text;
  msgTimer = setTimeout(() => { $('player-msg').textContent = ''; }, 4000);
}

const toggle = () => finished ? show(0, 0, true) : setPlaying(!playing);

function seekTotal(t) {
  t = Math.max(0, Math.min(t, total - 0.1));
  let i = clips.length - 1;
  while (i > 0 && starts[i] > t) i--;
  show(i, t - starts[i], playing);
}

const position = () => finished ? total : starts[idx] + Math.min(active().currentTime, clips[idx].duration || Infinity);

function tick() {
  const t = position();
  scrub.value = t;
  scrub.setAttribute('aria-valuetext', `${clock(t)} / ${clock(total)}, ${idx + 1}번째 영상`);
  $('clock').textContent = `${clock(t)} / ${clock(total)}`;
  [...$('segments').children].forEach((seg, i) => {
    const part = clips[i].duration ? (t - starts[i]) / clips[i].duration : (i < idx ? 1 : 0);
    seg.firstChild.style.transform = `scaleX(${Math.max(0, Math.min(1, part))})`;
  });
  frame = requestAnimationFrame(tick);
}

// 재생 중 3초간 움직임이 없으면 조작 버튼을 숨긴다
function wake() {
  stage.classList.remove('idle');
  clearTimeout(idleTimer);
  if (playing) idleTimer = setTimeout(() => stage.classList.add('idle'), 3000);
}

// 아이폰은 사용자가 누른 순간에 재생을 시작한 비디오만 나중에 소리와 함께 자동 재생할 수 있다
function unlock(v) {
  v.muted = true;
  v.play().then(() => {
    if (v !== active()) { v.pause(); v.currentTime = 0; }
  }).catch(() => {}).finally(() => { v.muted = false; });
}

export function openPlayer({ date, title, items, start = 0 }) {
  clips = items;
  total = 0;
  starts = clips.map(c => { const s = total; total += c.duration || 0; return s; });
  scrub.max = total;
  $('segments').replaceChildren(...clips.map(c => h('span', { style: { 'flex-grow': Math.max(c.duration, total / 60, 0.1) } }, h('i'))));
  $('player-label').textContent = title || longDate(date);

  dialog.showModal();
  $('p-play').focus();
  show(start, 0, true);
  if (start + 1 < clips.length) unlock(vids[1 - cur]);

  clearTimeout(cardTimer);
  card.classList.toggle('on', start === 0);
  card.querySelector('p').textContent = longDate(date);
  card.querySelector('h2').textContent = title;
  cardTimer = setTimeout(() => card.classList.remove('on'), 2600);
  cancelAnimationFrame(frame);
  tick();
}

dialog.addEventListener('close', () => {
  cancelAnimationFrame(frame);
  clearTimeout(idleTimer);
  clearTimeout(cardTimer);
  playing = false;
  for (const v of vids) {
    delete v.dataset.i;
    v.pause();
    v.removeAttribute('src');
    v.load();
  }
  if (document.fullscreenElement) document.exitFullscreen();
});

for (const v of vids) {
  v.addEventListener('ended', () => {
    if (v !== active() || !dialog.open) return;
    if (idx + 1 < clips.length) show(idx + 1, 0, true);
    else finish();
  });
  v.addEventListener('error', () => { if (v === active() && v.dataset.i) skip(); });
  // 전화가 오거나 이어폰을 빼는 등 시스템이 멈춘 경우 버튼 모양을 맞춘다
  v.addEventListener('pause', () => { if (v === active() && playing && !v.ended && dialog.open) setPlaying(false); });
  v.addEventListener('click', () => {
    if (matchMedia('(hover: none)').matches) {
      if (stage.classList.contains('idle')) wake();
      else if (playing) stage.classList.add('idle');
    } else toggle();
  });
}

$('p-close').append(icon('close'));
$('p-prev').append(icon('prev'));
$('p-next').append(icon('next'));
$('p-full').append(icon('full'));
$('p-full').hidden = !document.fullscreenEnabled;

$('p-close').onclick = () => dialog.close();
$('p-play').onclick = toggle;
$('p-prev').onclick = () => show(idx - 1, 0, playing);
$('p-next').onclick = () => show(idx + 1, 0, playing);
$('p-full').onclick = () => document.fullscreenElement ? document.exitFullscreen() : stage.requestFullscreen();
scrub.oninput = () => seekTotal(+scrub.value);
stage.addEventListener('pointermove', e => { if (e.pointerType === 'mouse') wake(); });

dialog.addEventListener('keydown', e => {
  wake();
  if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
    e.preventDefault();
    seekTotal(position() + (e.key === 'ArrowRight' ? 5 : -5));
  } else if (e.key === ' ' && e.target.tagName !== 'BUTTON') {
    e.preventDefault();
    toggle();
  }
});
