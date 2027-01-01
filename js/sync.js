// 함께 보는 영상함의 동기화 절차.
// 기기마다 자기 목록만 쓰고 모두의 목록을 읽어 합친다.
// 서로의 목록을 덮어쓰지 않으므로 동시에 고쳐도 내용이 사라지지 않는다.

import * as box from './box.js';
import * as db from './db.js';
import * as room from './room.js';
import { exportState, merge } from './merge.js';
import { inspect } from './media.js';

export const device = localStorage.getItem('device') ?? [...crypto.getRandomValues(new Uint8Array(6))].map(b => b.toString(16).padStart(2, '0')).join('');
localStorage.setItem('device', device);

let remote = { video: new Map(), print: new Map(), thumb: new Map() };
export const remoteVideo = c => remote.video.get(c.id) ?? remote.print.get(c.fingerprint);

function index(files) {
  const r = { video: new Map(), print: new Map(), thumb: new Map(), states: {} };
  for (const f of files) { // 오래된 것부터 오므로 먼저 나온 것을 쓴다
    if (f.app === 'video') {
      if (!r.video.has(f.clip)) r.video.set(f.clip, f);
      if (!r.print.has(f.print)) r.print.set(f.print, f);
    } else if (f.app === 'thumb') { if (!r.thumb.has(f.clip)) r.thumb.set(f.clip, f); }
    else if (f.app === 'state') r.states[f.id] = f.m;
  }
  return r;
}

async function pool(items, work) {
  const queue = [...items];
  await Promise.all(Array.from({ length: 4 }, async () => { while (queue.length) await work(queue.shift()); }));
}

// 목록을 맞추고, 올릴 영상과 내려받을 영상을 돌려준다. 영상 자체는 옮기지 않는다.
export async function syncList() {
  // 처음 함께 쓰기 전부터 있던 영상과 새로 넣은 영상에 올린 기기를 적는다
  for (const c of await db.allClips()) if (!c.by && !c.deleted) await db.fillIn(c.id, { by: device });

  // 1. 다른 사람이 바꾼 목록을 읽어 합친다
  const res = await room.list(await db.getNote('seen') ?? {});
  const now = index(res.files);
  remote = now;
  const renamed = box.learn([{ id: box.id, name: res.name, at: res.at }]);
  let changed = await db.mergeIn((clips, days) => merge(clips, days, Object.values(res.states))) || renamed;
  await db.setNote('seen', now.states);

  // 2. 내 목록을 올린다. 내용이 그대로면 건너뛴다
  const [clips, days, local] = await Promise.all([db.allClips(), db.allDays(), db.localIds()]);
  const state = exportState(clips, days), text = JSON.stringify(state);
  if ((await db.getNote('sent')) !== text) {
    const saved = await room.saveState(device, state);
    await db.setNote('sent', text);
    await db.setNote('seen', { ...now.states, [saved.id]: saved.m });
  }

  // 3. 대표 장면을 주고받는다
  const live = clips.filter(c => !c.deleted);
  await pool(live, async c => {
    const there = now.thumb.get(c.id);
    if (!c.thumb && there) {
      await db.fillIn(c.id, { thumb: new Blob([await room.readThumb(there.id, there.size)], { type: 'image/jpeg' }) });
      changed = true;
    } else if (c.thumb && !there) now.thumb.set(c.id, await room.putThumb(c.id, c.thumb));
  });

  // 4. 삭제한 영상은 주인 드라이브의 휴지통으로 보낸다(30일 안에 복구 가능)
  const dead = new Set(clips.filter(c => c.purged).map(c => c.id));
  const alive = new Set(clips.filter(c => !c.purged).map(c => c.fingerprint));
  for (const [id, f] of [...now.video]) {
    if (!dead.has(id) || alive.has(f.print)) continue;
    await room.trash(f.id);
    now.video.delete(id);
    now.print.delete(f.print);
  }
  for (const [id, f] of [...now.thumb]) if (dead.has(id)) { await room.trash(f.id); now.thumb.delete(id); }

  return {
    changed,
    pending: live.filter(c => local.has(c.id) && !remoteVideo(c)),
    missing: live.filter(c => !local.has(c.id) && remoteVideo(c)),
  };
}

export async function uploadVideos(clips, { onProgress, signal }) {
  const total = clips.reduce((n, c) => n + c.size, 0);
  if (await room.freeSpace() < total) throw new room.RoomError('full');
  let done = 0;
  for (const c of clips) {
    const file = await db.getFile(c.id);
    if (file && !remoteVideo(c)) {
      const id = await room.upload(file, { name: c.name, clip: c.id, print: c.fingerprint },
        { resumeKey: `room.up.${c.id}`, signal, onProgress: n => onProgress((done + n) / total) });
      const saved = { id, clip: c.id, print: c.fingerprint, size: c.size };
      remote.video.set(c.id, saved);
      remote.print.set(c.fingerprint, saved);
    }
    done += c.size;
    onProgress(done / total);
  }
}

export async function downloadVideos(clips, { onProgress, signal }) {
  const total = clips.reduce((n, c) => n + c.size, 0);
  let done = 0;
  for (const c of clips) {
    const blob = await room.download(remoteVideo(c).id, {
      size: c.size, type: c.type || 'video/mp4', signal, onProgress: n => onProgress((done + n) / total),
    });
    done += c.size;
    if ((await db.allClips()).find(x => x.id === c.id)?.deleted) continue; // 받는 사이에 지운 영상
    await db.putFile(c.id, blob);
    if (!c.width || !c.thumb) { // 올린 기기가 못 읽은 형식이면 이 기기에서 다시 읽어 본다
      const info = await inspect(blob);
      if (info.width) await db.fillIn(c.id, info);
    }
  }
}
