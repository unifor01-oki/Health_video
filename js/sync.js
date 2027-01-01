// 드라이브 동기화 절차.
// 기기마다 자기 목록 파일(data-기기.json)만 쓰고 모두의 목록을 읽어 합친다.
// 서로의 파일을 덮어쓰지 않으므로 동시에 동기화해도 내용이 사라지지 않는다.
// 영상함은 파일마다 적힌 box 로 나눈다.

import * as box from './box.js';
import * as db from './db.js';
import * as drive from './drive.js';
import { exportState, merge } from './merge.js';
import { inspect } from './media.js';

const device = localStorage.getItem('device') ?? [...crypto.getRandomValues(new Uint8Array(6))].map(b => b.toString(16).padStart(2, '0')).join('');
localStorage.setItem('device', device);
const HERE = box.id || 'main';

let remote = { video: new Map(), print: new Map(), thumb: new Map() };
export const remoteVideo = c => remote.video.get(c.id) ?? remote.print.get(c.fingerprint);

function index(files) {
  const r = { video: new Map(), print: new Map(), thumb: new Map(), states: [], folders: {}, boxes: [] };
  for (const f of files) { // 오래된 것부터 오므로 먼저 나온 것을 쓴다
    const p = f.appProperties ?? {};
    if (p.app === 'state') r.boxes.push({ id: p.box === 'main' ? '' : p.box, name: p.n, at: Number(p.t) || 0 });
    if (p.box && p.box !== HERE) continue;
    if (p.app === 'video') {
      if (!r.video.has(p.clip)) r.video.set(p.clip, f);
      if (!r.print.has(p.print)) r.print.set(p.print, f);
    } else if (p.app === 'thumb') { if (!r.thumb.has(p.clip)) r.thumb.set(p.clip, f); }
    else if (p.app === 'state') r.states.push(f);
    else if (p.app) r.folders[p.app] ??= f;
  }
  return r;
}

async function pool(items, work) {
  const queue = [...items];
  await Promise.all(Array.from({ length: 4 }, async () => { while (queue.length) await work(queue.shift()); }));
}

// 목록을 맞추고, 올릴 영상과 내려받을 영상을 돌려준다. 영상 자체는 옮기지 않는다.
export async function syncList() {
  const now = index(await drive.list());
  const dir = now.folders;
  dir.root ??= await drive.createFolder('Health_video 영상', 'root');
  dir.originals ??= await drive.createFolder('원본', 'originals', dir.root.id);
  dir.thumbs ??= await drive.createFolder('썸네일', 'thumbs', dir.root.id);
  remote = now;
  const boxesChanged = box.learn(now.boxes);

  // 1. 다른 기기가 바꾼 목록을 읽어 합친다
  const seen = await db.getNote('seen') ?? {};
  const fresh = now.states.filter(f => seen[f.id] !== f.modifiedTime);
  const states = [];
  await pool(fresh, async f => states.push(await drive.readJson(f.id)));
  let changed = await db.mergeIn((clips, days) => merge(clips, days, states)) || boxesChanged;
  const nextSeen = Object.fromEntries(now.states.map(f => [f.id, f.modifiedTime]));
  await db.setNote('seen', nextSeen);

  // 2. 내 목록을 올린다. 내용이 그대로면 건너뛴다
  const [clips, days, local] = await Promise.all([db.allClips(), db.allDays(), db.localIds()]);
  const text = JSON.stringify(exportState(clips, days));
  const tag = { app: 'state', device, box: HERE, n: box.name(), t: String(box.namedAt()) };
  const sign = JSON.stringify(tag) + text;
  const mine = now.states.find(f => f.appProperties.device === device);
  if (!mine || (await db.getNote('sent')) !== sign) {
    const saved = await drive.putSmall(new Blob([text], { type: 'application/json' }), {
      name: `목록-${HERE}-${device}.json`, parents: [dir.root.id], appProperties: tag,
    }, mine?.id);
    await db.setNote('sent', sign);
    await db.setNote('seen', { ...nextSeen, [saved.id]: saved.modifiedTime });
  }

  // 3. 대표 장면을 주고받는다
  const live = clips.filter(c => !c.deleted);
  await pool(live, async c => {
    const there = now.thumb.get(c.id);
    if (!c.thumb && there) {
      const thumb = await drive.readBlob(there.id);
      await db.fillIn(c.id, { thumb: new Blob([thumb], { type: 'image/jpeg' }) });
      changed = true;
    } else if (c.thumb && !there) {
      now.thumb.set(c.id, await drive.putSmall(c.thumb, {
        name: `${c.id}.jpg`, parents: [dir.thumbs.id], appProperties: { app: 'thumb', clip: c.id, box: HERE },
      }));
    }
  });

  // 4. 삭제한 영상은 드라이브 휴지통으로 보낸다(30일 안에 복구 가능)
  const dead = new Set(clips.filter(c => c.purged).map(c => c.id));
  const alive = new Set(clips.filter(c => !c.purged).map(c => c.fingerprint));
  for (const [id, f] of [...now.video]) {
    if (!dead.has(id) || alive.has(f.appProperties.print)) continue;
    await drive.trash(f.id);
    now.video.delete(id);
    now.print.delete(f.appProperties.print);
  }
  for (const [id, f] of [...now.thumb]) if (dead.has(id)) { await drive.trash(f.id); now.thumb.delete(id); }

  return {
    changed,
    pending: live.filter(c => local.has(c.id) && !remoteVideo(c)),
    missing: live.filter(c => !local.has(c.id) && remoteVideo(c)),
  };
}

export async function uploadVideos(clips, { onProgress, signal }) {
  const total = clips.reduce((n, c) => n + c.size, 0);
  if (await drive.freeSpace() < total) throw new drive.DriveError('full');
  let done = 0;
  for (const c of clips) {
    const file = await db.getFile(c.id);
    if (file && !remoteVideo(c)) {
      const saved = await drive.upload(file, {
        name: c.name, parents: [remote.folders.originals.id], appProperties: { app: 'video', clip: c.id, print: c.fingerprint, box: HERE },
      }, { resumeKey: `drive.up.${c.id}`, signal, onProgress: n => onProgress((done + n) / total) });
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
    const blob = await drive.download(remoteVideo(c).id, {
      size: c.size, type: c.type || 'video/mp4', signal, onProgress: n => onProgress((done + n) / total),
    });
    if ((await db.allClips()).find(x => x.id === c.id)?.deleted) continue; // 받는 사이에 지운 영상
    await db.putFile(c.id, blob);
    if (!c.width || !c.thumb) { // 올린 기기가 못 읽은 형식이면 이 기기에서 다시 읽어 본다
      const info = await inspect(blob);
      if (info.width) await db.fillIn(c.id, info);
    }
    done += c.size;
  }
}
