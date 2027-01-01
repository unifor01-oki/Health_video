// 기기 안 저장소(IndexedDB). 영상함마다 따로 둔다.
// clips: 영상 정보와 글자 / days: 날짜별 제목 / files: 영상 사본

import { dbName, id as boxId } from './box.js';

let opening;

function open() {
  opening ??= new Promise((resolve, reject) => {
    const req = indexedDB.open(dbName, 2);
    req.onupgradeneeded = e => {
      const db = req.result;
      if (e.oldVersion < 1) {
        db.createObjectStore('clips', { keyPath: 'id' });
        db.createObjectStore('days', { keyPath: 'date' });
        db.createObjectStore('files');
      }
    };
    req.onblocked = () => alert('다른 탭에 열려 있는 Health_video를 닫아 주세요.');
    req.onsuccess = () => {
      req.result.onversionchange = () => { req.result.close(); opening = null; };
      adoptOld(req.result).catch(console.error).then(() => resolve(req.result));
    };
    req.onerror = () => { opening = null; reject(req.error); };
  });
  return opening;
}

// 앱 이름이 haru-video 였을 때 저장한 영상과 제목을 한 번 옮겨 온다.
async function adoptOld(db) {
  const OLD = 'haru-video';
  if (boxId || localStorage.getItem('adopted') || !indexedDB.databases) return;
  if ((await indexedDB.databases()).some(d => d.name === OLD)) {
    const old = await new Promise((resolve, reject) => {
      const req = indexedDB.open(OLD);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    const names = ['clips', 'days', 'files'];
    const read = {};
    await new Promise((resolve, reject) => {
      const t = old.transaction(names);
      for (const n of names) read[n] = [t.objectStore(n).getAll(), t.objectStore(n).getAllKeys()];
      t.oncomplete = resolve;
      t.onabort = () => reject(t.error);
    });
    await new Promise((resolve, reject) => {
      const t = db.transaction(names, 'readwrite');
      for (const n of names) {
        const store = t.objectStore(n);
        read[n][0].result.forEach((v, i) => n === 'files' ? store.put(v, read[n][1].result[i]) : store.put(v));
      }
      t.oncomplete = resolve;
      t.onabort = () => reject(t.error);
    });
    old.close();
    indexedDB.deleteDatabase(OLD); // 모두 옮긴 뒤에만 지운다
  }
  localStorage.setItem('adopted', '1');
}

// fn 안에서 만든 요청을 돌려주면 그 결과를, 트랜잭션이 완전히 끝난 뒤 반환한다.
async function tx(stores, mode, fn) {
  const db = await open();
  return new Promise((resolve, reject) => {
    const t = db.transaction(stores, mode);
    const req = fn(t);
    t.oncomplete = () => resolve(req?.result);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error ?? new Error('저장이 중단되었습니다'));
  });
}

export const allClips = () => tx(['clips'], 'readonly', t => t.objectStore('clips').getAll());
export const allDays = () => tx(['days'], 'readonly', t => t.objectStore('days').getAll());
export const getFile = id => tx(['files'], 'readonly', t => t.objectStore('files').get(id));
export const addClip = (clip, file) => tx(['clips', 'files'], 'readwrite', t => {
  t.objectStore('files').put(file, clip.id);
  t.objectStore('clips').put(clip);
});

export const save = ({ clips = [], days = [] }) => tx(['clips', 'days'], 'readwrite', t => {
  const now = Date.now();
  for (const c of clips) { c.updatedAt = now; t.objectStore('clips').put(c); }
  for (const d of days) t.objectStore('days').put({ ...d, updatedAt: now });
});

// 삭제한 영상은 기록만 남기고 용량을 차지하는 사본과 썸네일을 지운다.
export const purge = clips => tx(['clips', 'files'], 'readwrite', t => {
  for (const c of clips) {
    t.objectStore('files').delete(c.id);
    t.objectStore('clips').put({ ...c, deleted: true, thumb: null, purged: true });
  }
});
