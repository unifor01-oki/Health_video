// 구글 로그인. 서버가 없으므로 구글 화면으로 이동했다가 1시간짜리 접근 권한을 받아 돌아온다.
// 아이폰 홈 화면 앱에서는 팝업 로그인이 막히기 쉬워 화면 이동 방식을 쓴다.

import { AUTH, CLIENT_ID, SCOPE } from './config.js';

const store = localStorage;

export const configured = () => Boolean(CLIENT_ID);
export const linked = () => store.getItem('drive.linked') === '1';

export function token() {
  return Number(store.getItem('drive.expires')) > Date.now() ? store.getItem('drive.token') : null;
}

export function dropToken() {
  store.removeItem('drive.token');
  store.removeItem('drive.expires');
}

export function unlink() {
  dropToken();
  store.removeItem('drive.linked');
}

export function connect() {
  const nonce = [...crypto.getRandomValues(new Uint8Array(16))].map(b => b.toString(16).padStart(2, '0')).join('');
  store.setItem('drive.state', JSON.stringify({ nonce, hash: location.hash }));
  location.assign(`${AUTH}?${new URLSearchParams({
    client_id: CLIENT_ID,
    redirect_uri: location.origin + location.pathname.replace(/index\.html$/, ''),
    response_type: 'token',
    scope: SCOPE,
    state: nonce,
  })}`);
}

// 로그인하고 돌아온 주소를 처리한다. 'ok' | 'denied' | null
export function finishConnect() {
  const back = new URLSearchParams(location.hash.slice(1));
  if (!back.has('access_token') && !back.has('error')) return null;
  let saved = {};
  try { saved = JSON.parse(store.getItem('drive.state')) ?? {}; } catch { /* 손상된 값은 무시 */ }
  store.removeItem('drive.state');
  history.replaceState(null, '', saved.hash || '#/'); // 주소창과 방문 기록에서 권한 값을 지운다
  const valid = saved.nonce && back.get('state') === saved.nonce
    && back.get('access_token') && (back.get('scope') ?? '').split(' ').includes(SCOPE);
  if (!valid) return 'denied';
  store.setItem('drive.token', back.get('access_token'));
  store.setItem('drive.expires', Date.now() + (Number(back.get('expires_in')) - 60) * 1000);
  store.setItem('drive.linked', '1');
  return 'ok';
}
