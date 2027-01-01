// 구글 드라이브 통신

import { API, UPLOAD } from './config.js';
import { ensure, renew } from './auth.js';

export class DriveError extends Error {
  constructor(code, detail = '') { super(`${code} ${detail}`); this.code = code; }
}

const wait = ms => new Promise(r => setTimeout(r, ms));
const FIELDS = 'id,name,size,createdTime,modifiedTime,appProperties';

// raw: 상태 코드를 직접 다루는 이어 올리기용
async function call(url, { raw, headers, ...options } = {}) {
  let renewed = false;
  for (let attempt = 0; ; attempt++) {
    const key = await ensure();
    if (!key) throw new DriveError('auth');
    let res;
    try {
      res = await fetch(url, { ...options, headers: { Authorization: `Bearer ${key}`, ...headers } });
    } catch (err) {
      if (err.name === 'AbortError') throw err;
      if (attempt < 2 && !raw) { await wait(800 * 2 ** attempt); continue; }
      throw new DriveError('network');
    }
    if (res.ok) return res;
    if (res.status === 401) {
      if (renewed || !(await renew())) throw new DriveError('auth');
      renewed = true;
      continue;
    }
    if (raw && res.status !== 403) return res;
    const body = await res.text().catch(() => '');
    if (/storageQuotaExceeded/.test(body)) throw new DriveError('full');
    const busy = res.status === 429 || res.status >= 500 || /rateLimitExceeded/i.test(body);
    if (busy && attempt < 3) { await wait(800 * 2 ** attempt + Math.random() * 400); continue; }
    throw new DriveError(res.status === 404 ? 'missing' : 'server', `${res.status} ${body.slice(0, 300)}`);
  }
}

const json = (url, method, body) => call(url, {
  method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
}).then(r => r.json());

// 이 앱이 만든 파일 전체. drive.file 권한이라 다른 파일은 애초에 보이지 않는다.
export async function list() {
  const files = [];
  let pageToken;
  do {
    const q = new URLSearchParams({
      q: 'trashed = false', pageSize: 1000, orderBy: 'createdTime', fields: `nextPageToken,files(${FIELDS})`,
    });
    if (pageToken) q.set('pageToken', pageToken);
    const page = await (await call(`${API}/files?${q}`)).json();
    files.push(...page.files);
    pageToken = page.nextPageToken;
  } while (pageToken);
  return files;
}

export const createFolder = (name, kind, parent) => json(`${API}/files?fields=${FIELDS}`, 'POST', {
  name, mimeType: 'application/vnd.google-apps.folder', appProperties: { app: kind }, ...(parent && { parents: [parent] }),
});

export const trash = id => json(`${API}/files/${id}?fields=id`, 'PATCH', { trashed: true });
export const readJson = id => call(`${API}/files/${id}?alt=media`).then(r => r.json());
export const readBlob = id => call(`${API}/files/${id}?alt=media`).then(r => r.blob());

// 남은 용량. 무제한 계정이면 Infinity
export async function freeSpace() {
  const { storageQuota: q } = await (await call(`${API}/about?fields=storageQuota`)).json();
  return q?.limit ? Number(q.limit) - Number(q.usage) : Infinity;
}

// 연결한 계정의 이메일. 다음에 계정을 다시 고르지 않도록 이 기기에만 적어 둔다.
export const account = () => call(`${API}/about?fields=user(emailAddress)`).then(r => r.json()).then(r => r.user?.emailAddress ?? '');

// 작은 파일(목록, 썸네일)을 한 번에 저장한다. id 가 있으면 그 파일을 바꾼다.
export function putSmall(blob, { parents, ...meta }, id) {
  if (!id) meta.parents = parents;
  const edge = `hv${Math.random().toString(36).slice(2)}`;
  const body = new Blob([
    `--${edge}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(meta)}\r\n`,
    `--${edge}\r\nContent-Type: ${blob.type}\r\n\r\n`, blob, `\r\n--${edge}--`,
  ]);
  return call(`${UPLOAD}/files${id ? `/${id}` : ''}?uploadType=multipart&fields=${FIELDS}`, {
    method: id ? 'PATCH' : 'POST', headers: { 'Content-Type': `multipart/related; boundary=${edge}` }, body,
  }).then(r => r.json());
}

const CHUNK = 4 * 1024 * 1024; // 256KB 의 배수여야 한다

// 큰 영상을 나누어 올린다. 도중에 끊기면 resumeKey 에 남긴 주소로 이어 올린다.
export async function upload(file, meta, { resumeKey, onProgress, signal }) {
  const type = file.type || 'video/mp4';
  const total = file.size;
  let session = localStorage.getItem(resumeKey);
  let sent = 0, ask = Boolean(session), stuck = 0;

  for (;;) {
    signal?.throwIfAborted();
    if (!session) {
      const res = await call(`${UPLOAD}/files?uploadType=resumable&fields=${FIELDS}`, {
        method: 'POST', signal, body: JSON.stringify(meta),
        headers: { 'Content-Type': 'application/json; charset=UTF-8', 'X-Upload-Content-Type': type, 'X-Upload-Content-Length': total },
      });
      session = res.headers.get('Location');
      if (!session) throw new DriveError('server', 'no session');
      localStorage.setItem(resumeKey, session);
      sent = 0;
      ask = false;
    }

    const end = Math.min(sent + CHUNK, total);
    let res;
    try {
      res = await call(session, {
        raw: true, method: 'PUT', signal,
        headers: { 'Content-Range': ask ? `bytes */${total}` : `bytes ${sent}-${end - 1}/${total}` },
        body: ask ? null : file.slice(sent, end),
      });
    } catch (err) {
      if (err.code !== 'network' || ++stuck > 4) throw err;
      await wait(1000 * 2 ** stuck);
      ask = true; // 어디까지 도착했는지 물어보고 이어 간다
      continue;
    }

    if (res.ok) {
      localStorage.removeItem(resumeKey);
      onProgress?.(total);
      return res.json();
    }
    if (res.status === 308) {
      const range = res.headers.get('Range')?.match(/-(\d+)$/);
      if (!range && ask) { // 도착한 위치를 알 수 없으면 새로 시작하는 편이 안전하다
        localStorage.removeItem(resumeKey);
        session = null;
        continue;
      }
      const next = range ? Number(range[1]) + 1 : end;
      if (!ask && next <= sent && ++stuck > 4) throw new DriveError('server', 'no progress');
      if (next > sent) stuck = 0;
      sent = next;
      ask = false;
      onProgress?.(sent);
    } else if (++stuck > 4) {
      throw new DriveError('server', String(res.status));
    } else if (res.status >= 500 || res.status === 429) {
      await wait(1000 * 2 ** stuck);
      ask = true;
    } else { // 만료된 주소는 버리고 처음부터
      localStorage.removeItem(resumeKey);
      session = null;
    }
  }
}

export async function download(id, { size, type, onProgress, signal }) {
  const res = await call(`${API}/files/${id}?alt=media`, { signal });
  const reader = res.body.getReader();
  let blob = new Blob([], { type }), parts = [], held = 0, got = 0;
  const flush = () => { blob = new Blob([blob, ...parts], { type }); parts = []; held = 0; };
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      parts.push(value);
      held += value.length;
      got += value.length;
      if (held > 8e6) flush(); // 휴대폰 메모리를 아끼려고 중간중간 묶는다
      onProgress?.(got);
    }
  } catch (err) {
    throw err.name === 'AbortError' ? err : new DriveError('network');
  }
  flush();
  if (size && blob.size !== size) throw new DriveError('network', 'incomplete');
  return blob;
}
