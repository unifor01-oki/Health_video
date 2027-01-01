// 함께 보기 상태 버튼과 창, 자동 동기화 시점

import * as box from './box.js';
import { close, freeSpace, myRooms } from './room.js';
import { downloadVideos, remoteVideo, syncList, uploadVideos } from './sync.js';
import { $, h, icon, size, toast } from './ui.js';

const sheet = $('cloud-dialog'), button = $('cloud');
let pending = [], missing = [], working = null, stopper = null, last = 0, free = null, problem = '', paused = false;
let onChange = async () => {}, isBusy = () => false;
let timer;

const total = list => list.reduce((n, c) => n + c.size, 0);
const metered = () => navigator.connection?.type === 'cellular' || navigator.connection?.saveData === true;
const MESSAGES = {
  network: '인터넷 연결이 끊겼습니다. 연결되면 이어서 합니다',
  full: '영상을 모으는 구글 드라이브 용량이 부족합니다. 영상함 주인이 비우면 이어서 올립니다',
  server: '응답이 늦습니다. 잠시 뒤 다시 시도합니다',
  closed: '함께 보기가 끝난 영상함입니다. 이 기기에 받은 영상은 그대로 볼 수 있습니다',
};
const mine = () => box.owner()?.at === box.room()?.at;

/* ---------- 표시 ---------- */

function label() {
  if (working) return working.text + (working.part == null ? '' : ` ${Math.floor(working.part * 100)}%`);
  if (!navigator.onLine) return '인터넷 없음';
  if (problem) return '확인 필요';
  if (pending.length) return `올릴 영상 ${pending.length}개`;
  if (missing.length) return `받을 영상 ${missing.length}개`;
  return last ? '함께 보는 중' : '함께 보기';
}

const act = (text, onclick, primary) => h('button', { class: `btn${primary ? ' btn-primary' : ''}`, type: 'button', onclick }, text);

function draw() {
  const on = Boolean(box.room()), text = on ? label() : '';
  button.hidden = !on;
  button.replaceChildren(icon('cloud'), h('span', {}, text));
  button.setAttribute('aria-label', `함께 보기: ${text}`);
  button.classList.toggle('alert', !working && navigator.onLine && Boolean(problem));
  if (!sheet.open) return;

  const lines = [], buttons = [];
  if (!on) return sheet.close();
  if (working) {
    lines.push(label(), stopper ? '끝날 때까지 이 화면을 켜 두세요. 멈춰도 다음에 이어서 합니다.' : '');
    if (stopper) buttons.push(act('멈추기', () => { paused = true; stopper.abort(); }));
  } else if (!navigator.onLine) {
    lines.push('인터넷에 연결되면 자동으로 이어서 맞춥니다.');
  } else {
    if (problem) lines.push(problem);
    if (last) lines.push(`${new Date(last).toLocaleTimeString('ko-KR', { hour: 'numeric', minute: '2-digit' })}에 목록을 맞췄습니다.`);
    const rest = [...pending, ...missing];
    if (rest.length) {
      lines.push([pending.length && `올릴 영상 ${pending.length}개`, missing.length && `받을 영상 ${missing.length}개`].filter(Boolean).join(', ') + `, 모두 ${size(total(rest))} 남았습니다.`);
      if (metered()) lines.push('데이터 요금을 아끼려고 와이파이에 연결되면 옮깁니다.');
    } else if (last && !problem) lines.push('올리고 받을 영상이 모두 끝났습니다.');
    if (mine() && Number.isFinite(free)) lines.push(`내 구글 드라이브 남은 용량 ${size(Math.max(0, free))}`);
    buttons.push(act(mine() ? '함께 보기 끝내기' : '그만 함께 보기', leave),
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
    draw();
  }
}

async function listStep() {
  const res = await syncList();
  ({ pending, missing } = res);
  last = Date.now();
  if (res.changed) await onChange();
}

// 목록을 맞추고 영상까지 옮긴다. asked: 사용자가 직접 눌렀을 때는 데이터를 쓰더라도 옮긴다
async function run(asked = false) {
  clearTimeout(timer);
  if (isBusy() || !box.room()) return false;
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
  if (ok && sheet.open && mine()) { free = await freeSpace().catch(() => null); draw(); }
  return ok;
}

async function leave() {
  const own = mine();
  if (!confirm(own ? '함께 보기를 끝낼까요?\n링크를 받은 사람은 더 보거나 올릴 수 없습니다. 각자 기기에 받은 영상과 내 구글 드라이브의 영상은 그대로 남습니다.'
    : '이 기기에서 그만 함께 볼까요?\n이미 받은 영상은 그대로 남습니다. 링크를 다시 열면 이어집니다.')) return;
  if (working) return toast('지금 영상을 옮기고 있습니다. 멈춘 뒤 다시 눌러 주세요');
  if (own) try { await close(); } catch (err) { console.error(err); return toast('함께 보기를 끝내지 못했습니다. 인터넷 연결을 확인해 주세요'); }
  clearTimeout(timer);
  box.setRoom(null);
  box.apply();
  pending = [];
  missing = [];
  last = 0;
  problem = '';
  draw();
  toast(own ? '함께 보기를 끝냈습니다' : '이제 이 기기에서만 봅니다');
}

/* ---------- 다른 화면에서 쓰는 기능 ---------- */

export const isWorking = () => Boolean(stopper);

// 편집 뒤 잠시 기다렸다가 동기화한다(삭제 되돌리기 시간 6초보다 길게)
export function touched(delay = 8000) {
  if (!box.room()) return;
  clearTimeout(timer);
  timer = setTimeout(async () => { if (!(await run()) && (working || isBusy())) touched(); }, delay);
}

// 아직 내려받지 않은 영상을 바로 보려고 할 때
export async function fetchMissing(clips) {
  if (!box.room()) { toast('이 영상은 아직 이 기기에 받지 않았습니다'); return false; }
  if (working) { toast('지금 영상을 옮기고 있습니다. 끝난 뒤 다시 눌러 주세요'); return false; }
  let absent = 0;
  const ok = await exclusive(async moving => {
    if (clips.some(c => !remoteVideo(c))) await listStep();
    const ready = clips.filter(remoteVideo);
    absent = clips.length - ready.length;
    if (ready.length) await moving('내려받는 중', ctx => downloadVideos(ready, ctx));
    missing = missing.filter(c => !ready.some(r => r.id === c.id));
  });
  if (ok && absent) toast(`영상 ${absent}개는 아직 올라오지 않았습니다. 영상을 넣은 기기에서 앱을 열어 두면 올라갑니다`);
  return ok;
}

function openSheet() {
  if (!sheet.open) sheet.showModal();
  draw();
  if (mine() && !working) freeSpace().then(f => { free = f; draw(); }).catch(() => {});
}

// 방금 함께 보는 영상함으로 만들었을 때 바로 올리기 시작한다
export function startRoom() {
  box.apply();
  draw();
  run(true);
}

export function startCloud(hooks) {
  ({ onChange, isBusy } = hooks);
  button.onclick = openSheet;
  $('cloud-close').append(icon('close'));
  $('cloud-close').onclick = () => sheet.close();
  addEventListener('online', () => touched(500));
  addEventListener('offline', draw);
  navigator.connection?.addEventListener?.('change', () => touched(3000)); // 와이파이에 연결되면 이어서 옮긴다
  const wake = () => { if (document.visibilityState === 'visible' && !working && Date.now() - last > 50000) run(); };
  document.addEventListener('visibilitychange', wake);
  setInterval(wake, 60000); // 켜 둔 동안 다른 사람이 올린 것을 가져온다
  draw();
  wake();
  if (box.room() && !box.namedAt() && !localStorage.getItem('joined.' + box.id)) {
    localStorage.setItem('joined.' + box.id, '1');
    if (!mine()) toast(`"${box.name()}" 영상함을 함께 봅니다. 영상을 불러오고 있습니다`);
  }
  if (box.owner()) {
    const fresh = sessionStorage.getItem('owner.new');
    sessionStorage.removeItem('owner.new');
    myRooms().then(list => {
      box.adoptRooms(list);
      if (fresh) toast('내 기기로 연결했습니다. 함께 보는 영상함은 메뉴의 다른 영상함에 있습니다');
    }).catch(err => { console.error(err); if (fresh) toast('내 기기로 연결하지 못했습니다. 인터넷 연결을 확인하고 다시 열어 주세요'); });
  }
}
