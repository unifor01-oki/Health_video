// 드라이브 버튼과 창, 자동 동기화 시점

import * as auth from './auth.js';
import { freeSpace } from './drive.js';
import { downloadVideos, remoteVideo, syncList, uploadVideos } from './sync.js';
import { $, h, icon, size, toast } from './ui.js';

const sheet = $('cloud-dialog'), button = $('cloud');
let pending = [], working = null, stopper = null, last = 0, free = null, problem = '';
let onChange = async () => {}, isBusy = () => false;
let timer;

const total = list => list.reduce((n, c) => n + c.size, 0);
const MESSAGES = {
  auth: '구글 연결이 만료되었습니다. 다시 연결해 주세요',
  network: '인터넷 연결이 끊겼습니다. 연결되면 이어서 합니다',
  full: '구글 드라이브 용량이 부족합니다. 드라이브를 비운 뒤 다시 올려 주세요',
  missing: '드라이브에서 파일을 찾지 못했습니다. 다시 동기화해 주세요',
  server: '구글 드라이브가 응답하지 않습니다. 잠시 뒤 다시 시도해 주세요',
};

/* ---------- 표시 ---------- */

function label() {
  if (working) return working.text + (working.part == null ? '' : ` ${Math.floor(working.part * 100)}%`);
  if (!auth.linked()) return '드라이브 연결';
  if (!auth.token()) return '다시 연결';
  if (problem) return '확인 필요';
  if (pending.length) return `올릴 영상 ${pending.length}개`;
  return last ? '동기화됨' : '동기화';
}

const act = (text, onclick, primary) => h('button', { class: `btn${primary ? ' btn-primary' : ''}`, type: 'button', onclick }, text);

function draw() {
  const text = label();
  button.replaceChildren(icon('cloud'), h('span', {}, text));
  button.setAttribute('aria-label', `구글 드라이브: ${text}`);
  button.classList.toggle('alert', !working && auth.linked() && (!auth.token() || Boolean(problem) || pending.length > 0));
  if (!sheet.open) return;

  const lines = [], buttons = [];
  if (!auth.configured()) {
    lines.push('아직 구글 앱 등록이 끝나지 않아 연결할 수 없습니다. docs/구글설정.md 의 순서대로 등록해 주세요.');
  } else if (!auth.linked()) {
    lines.push('내 구글 드라이브에 보관하고 PC와 휴대폰에서 같은 목록을 봅니다.',
      '이 앱이 만든 파일만 볼 수 있으며, 드라이브의 다른 파일에는 접근하지 못합니다.');
    buttons.push(act('구글 계정 연결', connect, true));
  } else if (working) {
    lines.push(`${label()}`, stopper ? '끝날 때까지 이 화면을 켜 두세요. 멈춰도 다음에 이어서 합니다.' : '');
    if (stopper) buttons.push(act('멈추기', () => stopper.abort()));
  } else if (!auth.token()) {
    lines.push('안전을 위해 구글 연결은 약 1시간 뒤 만료됩니다. 다시 연결하면 바로 동기화합니다.');
    buttons.push(act('이 기기에서 연결 해제', disconnect), act('다시 연결', connect, true));
  } else {
    if (problem) lines.push(problem);
    if (last) lines.push(`${new Date(last).toLocaleTimeString('ko-KR', { hour: 'numeric', minute: '2-digit' })}에 목록을 맞췄습니다.`);
    if (pending.length) {
      lines.push(`아직 올리지 않은 영상이 ${pending.length}개, ${size(total(pending))} 있습니다. 휴대폰이라면 와이파이에서 올리는 것이 좋습니다.`);
    } else if (last) lines.push('이 기기의 영상이 모두 드라이브에 있습니다.');
    if (Number.isFinite(free)) lines.push(`드라이브 남은 용량 ${size(Math.max(0, free))}`);
    buttons.push(act('이 기기에서 연결 해제', disconnect), act('지금 동기화', () => run(), !pending.length));
    if (pending.length) buttons.push(act(`${size(total(pending))} 올리기`, startUpload, true));
  }
  $('cloud-body').replaceChildren(...lines.filter(Boolean).map(t => h('p', {}, t)));
  $('cloud-actions').replaceChildren(...buttons);
  $('cloud-bar').hidden = working?.part == null;
  $('cloud-bar').style.setProperty('--part', working?.part ?? 0);
}

/* ---------- 작업 ---------- */

// 한 번에 하나만 실행한다. 다른 탭이 동기화 중이면 조용히 건너뛴다.
async function exclusive(text, work, cancellable) {
  if (working) return false;
  working = { text, part: null };
  stopper = cancellable ? new AbortController() : null;
  problem = '';
  draw();
  let lock;
  try {
    if (cancellable) lock = await navigator.wakeLock?.request('screen').catch(() => null);
    const job = () => work({ signal: stopper?.signal, onProgress: part => { working.part = part; draw(); } });
    if (navigator.locks) {
      return await navigator.locks.request('Health_video-sync', { ifAvailable: true }, async l => {
        if (!l) return false;
        await job();
        return true;
      });
    }
    await job();
    return true;
  } catch (err) {
    if (err.name === 'AbortError') toast('멈췄습니다. 다음에 이어서 합니다');
    else {
      console.error(err);
      problem = MESSAGES[err.code] ?? '동기화하지 못했습니다. 다시 시도해 주세요';
      if (sheet.open || cancellable || err.code === 'full') toast(problem);
    }
    return false;
  } finally {
    lock?.release().catch(() => {});
    working = stopper = null;
    draw();
  }
}

async function listStep() {
  const res = await syncList();
  pending = res.pending;
  last = Date.now();
  if (res.changed) await onChange();
}

async function run() {
  clearTimeout(timer);
  if (!auth.token()) return false;
  const ok = await exclusive('동기화 중', listStep);
  if (ok && sheet.open) { free = await freeSpace().catch(() => null); draw(); }
  return ok;
}

async function startUpload() {
  const ok = await exclusive('올리는 중', async ctx => {
    await listStep();
    const list = [...pending];
    ctx.onProgress(0);
    await uploadVideos(list, ctx);
    pending = [];
  }, true);
  if (ok) toast('드라이브에 모두 올렸습니다. 다른 기기에서도 볼 수 있습니다');
  else if (auth.token()) await run();
}

function connect() {
  if (isBusy()) return toast('영상 추가가 끝난 뒤 연결해 주세요');
  auth.connect();
}

function disconnect() {
  auth.unlink();
  pending = [];
  last = 0;
  problem = '';
  draw();
  toast('이 기기의 연결을 해제했습니다. 드라이브와 기기의 영상은 그대로입니다');
}

/* ---------- 다른 화면에서 쓰는 기능 ---------- */

export const isWorking = () => Boolean(stopper);

// 편집 뒤 잠시 기다렸다가 동기화한다(삭제 되돌리기 시간 6초보다 길게)
export function touched(delay = 8000) {
  clearTimeout(timer);
  timer = setTimeout(async () => { if (auth.token() && !(await run())) { if (working) touched(); } }, delay);
}

export const canOffer = () => Boolean(auth.token());
export const offerUpload = openSheet;

// 이 기기에 없는 영상을 내려받는다. 다 받았거나 일부라도 볼 수 있으면 true
export async function fetchMissing(clips) {
  if (!auth.linked() || !auth.token()) { openSheet(); return false; }
  if (working) { toast('지금 하는 동기화가 끝난 뒤 다시 눌러 주세요'); return false; }
  let absent = 0;
  const ok = await exclusive('내려받는 중', async ctx => {
    if (clips.some(c => !remoteVideo(c))) await listStep();
    const ready = clips.filter(remoteVideo);
    absent = clips.length - ready.length;
    ctx.onProgress(0);
    await downloadVideos(ready, ctx);
  }, true);
  if (ok && absent) toast(`영상 ${absent}개는 아직 드라이브에 없습니다. 영상을 넣은 기기에서 올려 주세요`);
  return ok;
}

function openSheet() {
  if (!sheet.open) sheet.showModal();
  draw();
  if (auth.token() && !working) freeSpace().then(f => { free = f; draw(); }).catch(() => {});
}

export function startCloud(hooks) {
  ({ onChange, isBusy } = hooks);
  button.onclick = openSheet;
  $('cloud-close').append(icon('close'));
  $('cloud-close').onclick = () => sheet.close();
  addEventListener('online', () => touched(500));
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') { draw(); if (Date.now() - last > 60000) touched(300); }
  });
  draw();
  const back = hooks.returned;
  if (back === 'denied') toast('구글 연결을 마치지 못했습니다. 다시 시도해 주세요');
  if (auth.token()) run().then(ok => { if (ok && back === 'ok' && pending.length) openSheet(); });
}
