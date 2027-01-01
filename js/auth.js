// 구글 로그인. 서버가 없으므로 1시간짜리 접근 권한만 받아 쓰고, 만료되면 조용히 다시 받는다.
//  - 웹: 구글 화면으로 이동했다가 돌아온다. 이미 허락한 계정이면 화면 없이 바로 돌아온다(prompt=none)
//  - 갤럭시용 앱: 구글이 앱 안의 웹 로그인을 막으므로 휴대폰에 등록된 구글 계정으로 받는다

import { AUTH, CLIENT_ID, SCOPE } from './config.js';
import { app } from './ui.js';

const store = localStorage;
const native = typeof app?.driveToken === 'function';

export const configured = () => Boolean(CLIENT_ID);
export const outdated = Boolean(app) && !native; // 드라이브를 모르는 이전 버전의 앱
export const linked = () => store.getItem('drive.linked') === '1';
export const hint = () => store.getItem('drive.email') ?? '';
export const remember = email => store.setItem('drive.email', email);

export function token() {
  return Number(store.getItem('drive.expires')) > Date.now() ? store.getItem('drive.token') : null;
}

function keep(value, seconds) {
  store.setItem('drive.token', value);
  store.setItem('drive.expires', Date.now() + seconds * 1000);
  store.setItem('drive.linked', '1');
}

function dropToken() {
  store.removeItem('drive.token');
  store.removeItem('drive.expires');
}

export function unlink() {
  if (native) app.driveForget();
  for (const k of Object.keys(store)) if (k.startsWith('drive.')) store.removeItem(k);
}

/* ---------- 갤럭시용 앱 ---------- */

let asking = null;
const askApp = (interactive, stale = '') => asking ??= new Promise(resolve => {
  const done = e => {
    if (e.detail.token) keep(e.detail.token, 20 * 60); // 휴대폰이 알아서 새것을 주므로 자주 물어본다
    resolve(e.detail);
  };
  addEventListener('healthapp-token', done, { once: true });
  app.driveToken(interactive, stale);
}).finally(() => { asking = null; });

/* ---------- 함께 쓰는 기능 ---------- */

// 쓸 수 있는 권한. 없으면 null
export async function ensure() {
  if (token() || !native || !linked()) return token();
  return (await askApp(false)).token ?? null;
}

// 구글이 거절한 권한을 버리고 새로 받는다
export async function renew() {
  const stale = store.getItem('drive.token') ?? '';
  dropToken();
  if (!native) return null;
  await asking?.catch(() => {});
  return (await askApp(false, stale)).token ?? null;
}

// 사용자가 연결을 눌렀을 때. 앱이면 'ok' | 'cancel' | 오류 내용, 웹이면 구글 화면으로 떠난다
export async function connect() {
  if (!native) { leave({}); return null; }
  await asking?.catch(() => {});
  const res = await askApp(true);
  return res.token ? 'ok' : res.error;
}

function leave(extra) {
  const nonce = [...crypto.getRandomValues(new Uint8Array(16))].map(b => b.toString(16).padStart(2, '0')).join('');
  store.setItem('drive.state', JSON.stringify({ nonce, search: location.search, hash: location.hash, quiet: Boolean(extra.prompt) }));
  const query = new URLSearchParams({
    client_id: CLIENT_ID,
    redirect_uri: location.origin + location.pathname.replace(/index\.html$/, ''),
    response_type: 'token',
    scope: SCOPE,
    state: nonce,
    ...(hint() && { login_hint: hint() }),
    ...extra,
  });
  location.replace(`${AUTH}?${query}`);
}

// 만료된 연결을 화면 없이 되살린다. 떠나게 되면 true. 실패하면 10분 동안은 다시 시도하지 않는다.
export async function revive() {
  if (native || outdated || !configured() || !linked() || token() || !navigator.onLine) return false;
  if (Date.now() - Number(store.getItem('drive.tried')) < 600000) return false;
  try { await fetch(AUTH, { mode: 'no-cors', method: 'HEAD', signal: AbortSignal.timeout(3000) }); } catch { return false; }
  if (token()) return false;
  store.setItem('drive.tried', Date.now());
  leave({ prompt: 'none' });
  return true;
}

// 로그인하고 돌아온 주소를 처리한다. 'ok' | 'quiet' | 'denied' | 'leaving' | null
export function finishConnect() {
  const back = new URLSearchParams(location.hash.slice(1));
  if (!back.has('access_token') && !back.has('error')) {
    const result = sessionStorage.getItem('drive.back');
    sessionStorage.removeItem('drive.back');
    return result;
  }
  let saved = {};
  try { saved = JSON.parse(store.getItem('drive.state')) ?? {}; } catch { /* 손상된 값은 무시 */ }
  store.removeItem('drive.state');
  history.replaceState(null, '', saved.hash || '#/'); // 주소창과 방문 기록에서 권한 값을 지운다
  const valid = saved.nonce && back.get('state') === saved.nonce
    && back.get('access_token') && (back.get('scope') ?? '').split(' ').includes(SCOPE);
  if (valid) { keep(back.get('access_token'), Number(back.get('expires_in')) - 60); store.removeItem('drive.tried'); }
  const result = saved.quiet ? 'quiet' : valid ? 'ok' : 'denied';
  if (!saved.search) return result;
  // 다른 영상함에서 떠났으면 그 영상함으로 돌아간다
  sessionStorage.setItem('drive.back', result);
  location.replace(location.pathname + saved.search + (saved.hash || ''));
  return 'leaving';
}
