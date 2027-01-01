// 함께 보는 영상함: 중계 프로그램(relay/)과의 통신
// 방 하나: { at: 중계 프로그램 번호, id: 방 번호, key: 열쇠 }. 주인 기기에는 주인 열쇠가 따로 있다.

import * as box from './box.js';

export class RoomError extends Error {
  constructor(code) { super(code); this.code = code; }
}

const TEST = localStorage.getItem('relay.test'); // 시험용 주소. localhost 에서만 쓴다
const address = at => TEST && location.hostname === 'localhost' ? TEST : `https://script.google.com/macros/s/${at}/exec`;
const wait = ms => new Promise(r => setTimeout(r, ms));

async function send(at, body, signal, tries = 3) {
  for (let attempt = 0; ; attempt++) {
    let out;
    try {
      // 글자로 보내야 브라우저가 미리 묻지 않는다. 중계 프로그램은 미리 묻는 요청에 답하지 못한다
      const res = await fetch(address(at), { method: 'POST', body: JSON.stringify(body), credentials: 'omit', signal });
      out = await res.json().catch(() => ({ error: 'server' }));
    } catch (err) {
      if (err.name === 'AbortError') throw err;
      out = { error: 'network' };
    }
    if (!out.error) return out;
    if (attempt >= tries - 1 || !['network', 'server'].includes(out.error)) throw new RoomError(out.error);
    await wait(1000 * 2 ** attempt);
  }
}

export const room = () => box.room();
const ask = (a, more, signal, tries) => { const r = room(); return send(r.at, { a, r: r.id, k: r.key, ...more }, signal, tries); };
const command = (a, more) => { const o = box.owner(); return send(o.at, { a, o: o.key, ...more }); };

export const list = seen => ask('sync', { seen, name: box.name(), at: box.namedAt() });
export const saveState = (dev, state) => ask('state', { dev, state });
export const trash = id => ask('trash', { id });
export const freeSpace = () => ask('space').then(r => r.free ?? Infinity);

// 지금 영상함을 함께 보는 방으로 만든다(주인만)
export async function open() {
  const made = await command('create', { name: box.name(), at: box.namedAt() });
  box.setRoom({ at: box.owner().at, id: made.id, key: made.key });
}
export const myRooms = () => command('rooms').then(r => r.rooms);
export const close = () => command('close', { r: room().id });

/* ---------- 파일 ---------- */

const encode = blob => new Promise((resolve, reject) => {
  const r = new FileReader();
  r.onload = () => resolve(r.result.slice(r.result.indexOf(',') + 1));
  r.onerror = () => reject(r.error);
  r.readAsDataURL(blob);
});
const decode = async b64 => {
  const raw = atob(b64), out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
};

export const putThumb = async (clip, blob) => ask('putThumb', { clip, data: await encode(blob) });
export const readThumb = (id, size) => ask('read', { id, from: 0, len: size }).then(r => decode(r.data));

const UP = 4 * 1024 * 1024, DOWN = 6 * 1024 * 1024; // 올리는 조각은 256KB 의 배수여야 한다

// 도중에 끊기면 resumeKey 에 남긴 주소로 이어 올린다
export async function upload(file, meta, { resumeKey, onProgress, signal }) {
  const size = file.size;
  let to = localStorage.getItem(resumeKey), from = 0, restarts = 0, stuck = 0;
  let asking = Boolean(to);
  for (;;) {
    signal?.throwIfAborted();
    if (!to) {
      ({ to } = await ask('start', { ...meta, size, type: file.type }, signal));
      localStorage.setItem(resumeKey, to);
      from = 0;
    }
    let out;
    try {
      out = await ask('chunk', { to, size, from, data: asking ? '' : await encode(file.slice(from, from + UP)) }, signal, asking ? 3 : 1);
    } catch (err) {
      if (err.name === 'AbortError' || !['server', 'network'].includes(err.code) || asking || ++stuck > 3) throw err;
      await wait(1000 * stuck);
      asking = true; // 어디까지 도착했는지 물어보고 이어 간다
      continue;
    }
    if (out.id) { localStorage.removeItem(resumeKey); onProgress?.(size); return out.id; }
    if (out.expired) { // 오래된 주소는 버리고 처음부터
      localStorage.removeItem(resumeKey);
      if (++restarts > 2) throw new RoomError('server');
      to = null;
      asking = false;
      continue;
    }
    if (!asking && out.next <= from && ++stuck > 3) throw new RoomError('server');
    if (!asking && out.next > from) stuck = 0;
    from = out.next;
    asking = false;
    onProgress?.(from);
  }
}

export async function download(id, { size, type, onProgress, signal }) {
  let blob = new Blob([], { type });
  while (blob.size < size) {
    signal?.throwIfAborted();
    const part = await decode((await ask('read', { id, from: blob.size, len: Math.min(DOWN, size - blob.size) }, signal)).data);
    if (!part.length) throw new RoomError('network');
    blob = new Blob([blob, part], { type });
    onProgress?.(blob.size);
  }
  return blob;
}
