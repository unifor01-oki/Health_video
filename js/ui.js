// 작은 화면 도구 모음

export const isApple = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
// 삼성 휴대폰은 (hover: hover) 라고 답하는 경우가 있어 hover 로 판단하지 않는다
export const isPhone = isApple || /Android/.test(navigator.userAgent) || matchMedia('(pointer: coarse)').matches;

// 갤럭시용 앱(android/)으로 열렸을 때만 있다: 삼성 갤러리 열기, 원래 날짜 읽기
export const app = window.HealthApp;

export const $ = id => document.getElementById(id);

// h('button', { class: 'btn', onclick }, '글자', 자식요소) — 글자는 항상 안전하게 텍스트로 들어간다
export function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v === false || v == null) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'style') for (const [p, val] of Object.entries(v)) el.style.setProperty(p, val);
    else el.setAttribute(k, v === true ? '' : v);
  }
  el.append(...children.flat().filter(c => c != null && c !== false));
  return el;
}

const PATHS = {
  play: '<path d="M8 5.2v13.6L19 12z" fill="currentColor" stroke="none"/>',
  pause: '<path d="M8.5 5.5v13M15.5 5.5v13" stroke-width="2.6"/>',
  replay: '<path d="M5 12a7 7 0 1 0 2.2-5.1M7 3.5v3.7h3.7"/>',
  prev: '<path d="M18 6v12l-8.5-6z" fill="currentColor"/><path d="M6.5 6v12"/>',
  next: '<path d="M6 6v12l8.5-6z" fill="currentColor"/><path d="M17.5 6v12"/>',
  close: '<path d="M6 6l12 12M18 6L6 18"/>',
  full: '<path d="M4.5 9V4.5H9M15 4.5h4.5V9M19.5 15v4.5H15M9 19.5H4.5V15"/>',
  up: '<path d="M12 18.5v-13M6.5 11L12 5.5l5.5 5.5"/>',
  down: '<path d="M12 5.5v13M6.5 13l5.5 5.5 5.5-5.5"/>',
  back: '<path d="M14.5 5.5L8 12l6.5 6.5"/>',
  calendar: '<path d="M4.5 6.5h15v13h-15zM4.5 10.5h15M8.5 4v4M15.5 4v4"/>',
  cloud: '<path d="M7.5 18.5a4 4 0 0 1-.6-7.95 5.5 5.5 0 0 1 10.6-.9 4.45 4.45 0 0 1-.5 8.85z"/>',
  menu: '<path d="M4.5 7h15M4.5 12h15M4.5 17h15"/>',
  text: '<path d="M5.5 8V5.5h13V8M12 5.5v13M9.5 18.5h5"/>',
  trash: '<path d="M5 7h14M9.5 7V4.5h5V7M7 7l.8 12.5h8.4L17 7"/>',
};

export function icon(name) {
  const t = document.createElement('template');
  t.innerHTML = `<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${PATHS[name]}</svg>`;
  return t.content.firstChild;
}

export function clock(sec) {
  const s = Math.floor(sec || 0);
  const m = Math.floor(s / 60) % 60, hr = Math.floor(s / 3600), ss = String(s % 60).padStart(2, '0');
  return hr ? `${hr}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`;
}

export const size = b => b >= 1e9 ? `${(b / 1e9).toFixed(1)}GB` : `${Math.max(1, Math.round(b / 1e6))}MB`;

const asDate = key => { const [y, m, d] = key.split('-').map(Number); return new Date(y, m - 1, d); };
export const weekday = key => asDate(key).toLocaleDateString('ko-KR', { weekday: 'long' });
export const longDate = key => asDate(key).toLocaleDateString('ko-KR', { year: 'numeric', month: 'long', day: 'numeric', weekday: 'long' });
export const timeOf = ms => new Date(ms).toLocaleTimeString('ko-KR', { hour: 'numeric', minute: '2-digit' });

let timer, onExpire;

// 알림. action 을 주면 버튼이 생기고, 버튼 없이 사라질 때 expire 를 실행한다.
export function toast(text, { action, run, expire, progress, hold } = {}) {
  clearTimeout(timer);
  onExpire?.();
  onExpire = expire;
  const box = $('toast'), btn = $('toast-action'), bar = $('toast-bar');
  $('toast-text').textContent = text;
  btn.hidden = !action;
  btn.textContent = action ?? '';
  btn.onclick = () => { onExpire = null; clearTimeout(timer); box.hidden = true; run(); };
  bar.hidden = progress == null;
  bar.style.transform = `scaleX(${progress ?? 0})`;
  box.hidden = false;
  if (!hold) timer = setTimeout(() => { box.hidden = true; onExpire?.(); onExpire = null; }, 6000);
}
