// 드라이브 버튼과 창, 자동 동기화 시점

import * as auth from './auth.js';
import { account, freeSpace } from './drive.js';
import { downloadVideos, remoteVideo, syncList, uploadVideos } from './sync.js';
import { $, h, icon, size, toast } from './ui.js';

const sheet = $('cloud-dialog'), button = $('cloud');
let pending = [], missing = [], working = null, stopper = null, last = 0, free = null, problem = '', paused = false;
let onChange = async () => {}, isBusy = () => false, isOccupied = () => false;
let timer;

const total = list => list.reduce((n, c) => n + c.size, 0);
const metered = () => navigator.connection?.type === 'cellular' || navigator.connection?.saveData === true;
const MESSAGES = {
  auth: '구글 연결이 만료되었습니다. 다시 연결해 주세요',
  network: '인터넷 연결이 끊겼습니다. 연결되면 이어서 합니다',
  full: '구글 드라이브 용량이 부족합니다. 드라이브를 비우면 이어서 올립니다',
  missing: '드라이브에서 파일을 찾지 못했습니다. 다시 동기화해 주세요',
  server: '구글 드라이브가 응답하지 않습니다. 잠시 뒤 다시 시도합니다',
};
let usable = false; // 지금 구글 연결이 살아 있는가

/* ---------- 표시 ---------- */

function label() {
  if (working) return working.text + (working.part == null ? '' : ` ${Math.floor(working.part * 100)}%`);
  if (!navigator.onLine) return '인터넷 없음';
  if (!usable) return '다시 연결';
  if (problem) return '확인 필요';
  if (pending.length) return `올릴 영상 ${pending.length}개`;
  if (missing.length) return `받을 영상 ${missing.length}개`;
  return last ? '동기화됨' : '동기화';
}

const act = (text, onclick, primary) => h('button', { class: `btn${primary ? ' btn-primary' : ''}`, type: 'button', onclick }, text);

function draw() {
  const on = auth.linked(), text = on ? label() : '연결';
  button.hidden = !on;
  button.replaceChildren(icon('cloud'), h('span', {}, text));
  button.setAttribute('aria-label', `구글 드라이브: ${text}`);
  button.classList.toggle('alert', !working && navigator.onLine && (!usable || Boolean(problem)));
  $('cloud-menu').textContent = on ? `구글 드라이브: ${text}` : '구글 드라이브 연결';
  if (!sheet.open) return;

  const lines = [], buttons = [];
  if (auth.outdated) {
    lines.push('휴대폰에 설치한 앱이 이전 버전입니다. 구글 드라이브의 Health_video 폴더에서 Health_video.apk 를 다시 설치하면 연결할 수 있습니다. 넣어 둔 영상은 그대로 남습니다.');
  } else if (!auth.configured()) {
    lines.push('아직 구글 등록이 끝나지 않아 연결할 수 없습니다.');
  } else if (!on) {
    lines.push('휴대폰과 PC에서 같은 구글 계정을 연결하면 영상, 날짜, 제목, 글자가 자동으로 맞춰집니다.',
      '영상은 내 구글 드라이브의 "Health_video 영상" 폴더에 저장됩니다. 이 앱은 자기가 만든 파일만 볼 수 있습니다.');
    buttons.push(act('구글 계정 연결', connect, true));
  } else if (working) {
    lines.push(label(), stopper ? '끝날 때까지 이 화면을 켜 두세요. 멈춰도 다음에 이어서 합니다.' : '');
    if (stopper) buttons.push(act('멈추기', () => { paused = true; stopper.abort(); }));
  } else if (!navigator.onLine) {
    lines.push('인터넷에 연결되면 자동으로 이어서 맞춥니다.');
    buttons.push(act('이 기기에서 연결 해제', disconnect));
  } else if (!usable) {
    lines.push('구글 연결이 만료되었습니다. 다시 연결하면 바로 이어서 맞춥니다.');
    buttons.push(act('이 기기에서 연결 해제', disconnect), act('다시 연결', connect, true));
  } else {
    if (problem) lines.push(problem);
    if (last) lines.push(`${new Date(last).toLocaleTimeString('ko-KR', { hour: 'numeric', minute: '2-digit' })}에 목록을 맞췄습니다.`);
    const rest = [...pending, ...missing];
    if (rest.length) {
      lines.push([pending.length && `올릴 영상 ${pending.length}개`, missing.length && `받을 영상 ${missing.length}개`].filter(Boolean).join(', ') + `, 모두 ${size(total(rest))} 남았습니다.`);
      if (metered()) lines.push('데이터 요금을 아끼려고 와이파이에 연결되면 옮깁니다.');
    } else if (last && !problem) lines.push('이 기기와 드라이브의 영상이 모두 같습니다.');
    if (auth.hint()) lines.push(`연결한 계정 ${auth.hint()}`);
    if (Number.isFinite(free)) lines.push(`드라이브 남은 용량 ${size(Math.max(0, free))}`);
    buttons.push(act('이 기기에서 연결 해제', disconnect),
      act(rest.length && metered() ? '지금 데이터로 옮기기' : '지금 동기화', () => { paused = false; run(true); }, true));
  }
  $('cloud-body').replaceChildren(...lines.filter(Boolean).map(t => h('p', {}, t)));
  $('cloud-actions').replaceChildren(...buttons);
  $('cloud-bar').hidden = working?.part == null;
  $('cloud-bar').style.setProperty('--part', working?.part ?? 0);
}

/* ---------- 작업 ---------- */

// 한 번에 하나만 실행한다. 다른 탭이 동기화 중이면 조용히 건너뛴다.
async function exclusive(work) {
  if (working) return false;
  working = { text: '동기화 중', part: null };
  problem = '';
  draw();
  let lock;
  const moving = async (text, job) => { // 영상을 옮기는 동안만 멈추기를 보여 주고 화면을 켜 둔다
    stopper = new AbortController();
    working = { text, part: 0 };
    draw();
    lock ??= await navigator.wakeLock?.request('screen').catch(() => null);
    await job({ signal: stopper.signal, onProgress: part => { working.part = part; draw(); } });
    stopper = null;
    working = { text: '동기화 중', part: null };
  };
  try {
    if (!navigator.locks) { await work(moving); return true; }
    return await navigator.locks.request('Health_video-sync', { ifAvailable: true }, async l => {
      if (!l) return false;
      await work(moving);
      return true;
    });
  } catch (err) {
    if (err.name === 'AbortError') toast('멈췄습니다. 다음에 이어서 합니다');
    else {
      console.error(err);
      problem = MESSAGES[err.code] ?? '동기화하지 못했습니다. 잠시 뒤 다시 시도합니다';
      if (sheet.open || err.code === 'full') toast(problem);
    }
    return false;
  } finally {
    lock?.release().catch(() => {});
    working = stopper = null;
    usable = Boolean(auth.token());
    draw();
  }
}

async function listStep() {
  const res = await syncList();
  ({ pending, missing } = res);
  last = Date.now();
  usable = true;
  if (!auth.hint()) auth.remember(await account().catch(() => ''));
  if (res.changed) await onChange();
}

// 목록을 맞추고 영상까지 옮긴다. asked: 사용자가 직접 눌렀을 때는 데이터를 쓰더라도 옮긴다
async function run(asked = false) {
  clearTimeout(timer);
  if (isBusy() || auth.outdated || !auth.linked() || !(await auth.ensure())) { usable = Boolean(auth.token()); draw(); return false; }
  const ok = await exclusive(async moving => {
    await listStep();
    if (paused || (metered() && !asked)) return;
    if (missing.length) {
      await moving('내려받는 중', ctx => downloadVideos(missing, ctx));
      missing = [];
      await onChange();
    }
    if (pending.length) {
      await moving('올리는 중', ctx => uploadVideos(pending, ctx));
      pending = [];
    }
  });
  if (ok && sheet.open) { free = await freeSpace().catch(() => null); draw(); }
  return ok;
}

async function connect() {
  if (isBusy()) return toast('영상 추가가 끝난 뒤 연결해 주세요');
  const res = await auth.connect();
  if (res == null) return; // 구글 화면으로 이동
  if (res !== 'ok') {
    if (res !== 'cancel') console.error(res);
    return toast(res === 'cancel' ? '구글 연결을 마치지 못했습니다. 다시 시도해 주세요' : `구글 연결에 실패했습니다 (${res})`);
  }
  usable = true;
  draw();
  run();
}

function disconnect() {
  auth.unlink();
  pending = [];
  missing = [];
  last = 0;
  problem = '';
  usable = false;
  draw();
  toast('이 기기의 연결을 해제했습니다. 드라이브와 기기의 영상은 그대로입니다');
}

/* ---------- 다른 화면에서 쓰는 기능 ---------- */

export const isWorking = () => Boolean(stopper);

// 편집 뒤 잠시 기다렸다가 동기화한다(삭제 되돌리기 시간 6초보다 길게)
export function touched(delay = 8000) {
  if (!auth.linked()) return;
  clearTimeout(timer);
  timer = setTimeout(async () => { if (!(await run()) && (working || isBusy())) touched(); }, delay);
}

// 아직 내려받지 않은 영상을 바로 보려고 할 때
export async function fetchMissing(clips) {
  if (!auth.linked() || !(await auth.ensure())) {
    if (auth.linked()) openSheet(); else toast('이 영상은 다른 기기에 있습니다. 메뉴에서 구글 드라이브를 연결해 주세요');
    return false;
  }
  if (working) { toast('지금 영상을 옮기고 있습니다. 끝난 뒤 다시 눌러 주세요'); return false; }
  let absent = 0;
  const ok = await exclusive(async moving => {
    if (clips.some(c => !remoteVideo(c))) await listStep();
    const ready = clips.filter(remoteVideo);
    absent = clips.length - ready.length;
    if (ready.length) await moving('내려받는 중', ctx => downloadVideos(ready, ctx));
    missing = missing.filter(c => !ready.some(r => r.id === c.id));
  });
  if (ok && absent) toast(`영상 ${absent}개는 아직 드라이브에 없습니다. 영상을 넣은 기기에서 앱을 열어 두면 올라갑니다`);
  return ok;
}

function openSheet() {
  if (!sheet.open) sheet.showModal();
  draw();
  if (usable && !working) freeSpace().then(f => { free = f; draw(); }).catch(() => {});
}

export function startCloud(hooks) {
  ({ onChange, isBusy, isOccupied } = hooks);
  usable = Boolean(auth.token());
  button.onclick = openSheet;
  $('cloud-menu').onclick = () => { $('menu-dialog').close(); openSheet(); };
  $('cloud-close').append(icon('close'));
  $('cloud-close').onclick = () => sheet.close();
  addEventListener('online', () => touched(500));
  addEventListener('offline', draw);
  navigator.connection?.addEventListener?.('change', () => touched(3000)); // 와이파이에 연결되면 이어서 옮긴다
  const wake = async () => {
    if (document.visibilityState !== 'visible' || working || !auth.linked()) return;
    // 입력이나 재생을 방해하지 않을 때만 구글 화면을 잠깐 거쳐 연결을 되살린다
    if (!auth.token() && !isOccupied() && !document.querySelector('dialog[open]') && await auth.revive()) return;
    if (Date.now() - last > 50000) run();
  };
  document.addEventListener('visibilitychange', wake);
  setInterval(wake, 60000); // 켜 둔 동안 다른 기기에서 바뀐 것을 가져온다
  draw();
  const back = hooks.returned;
  if (back === 'denied') toast('구글 연결을 마치지 못했습니다. 다시 시도해 주세요');
  if (back === 'ok') toast('구글 드라이브를 연결했습니다. 이제 자동으로 맞춥니다');
  wake();
}
