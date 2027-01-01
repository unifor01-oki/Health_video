// 영상 파일에서 날짜, 길이, 대표 장면을 읽는다.

export const pad = n => String(n).padStart(2, '0');
export const toDateKey = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

export const isVideo = f => f.type.startsWith('video/') || /\.(mp4|mov|m4v|webm|3gp|mkv|avi)$/i.test(f.name);

const plausible = ms => ms > Date.UTC(2000, 0, 1) && ms < Date.now() + 86400000;

export function dateFromName(name) {
  // 1700000000000.mp4 처럼 시각이 숫자로만 적힌 이름
  const epoch = name.match(/(?:^|\D)(1\d{12})(?:\D|$)/);
  if (epoch && plausible(+epoch[1])) return new Date(+epoch[1]);

  const sep = '[-_. ]?';
  const m = name.match(new RegExp(
    `(?:^|\\D)(20\\d{2})${sep}(\\d{2})${sep}(\\d{2})(?:[-_. T]*(\\d{2})[-_.: ]?(\\d{2})(?:[-_.: ]?(\\d{2}))?)?`));
  if (!m) return null;
  const [y, mo, d] = [+m[1], +m[2], +m[3]];
  let [h, mi, s] = [+(m[4] ?? 0), +(m[5] ?? 0), +(m[6] ?? 0)];
  if (h > 23 || mi > 59 || s > 59) h = mi = s = 0;
  const date = new Date(y, mo - 1, d, h, mi, s);
  // 2월 31일처럼 없는 날짜와 미래 날짜는 버린다
  if (date.getMonth() !== mo - 1 || date.getDate() !== d || !plausible(+date)) return null;
  return date;
}

// MP4/MOV 의 moov > mvhd 상자에 적힌 촬영 시각
export async function dateFromContainer(file) {
  const read = async (from, len) => new DataView(await file.slice(from, from + len).arrayBuffer());
  const typeAt = (v, o) => String.fromCharCode(v.getUint8(o), v.getUint8(o + 1), v.getUint8(o + 2), v.getUint8(o + 3));
  try {
    let pos = 0;
    for (let guard = 0; guard < 500 && pos + 8 <= file.size; guard++) {
      const head = await read(pos, 16);
      let size = head.getUint32(0), header = 8;
      const type = typeAt(head, 4);
      if (size === 1) { size = Number(head.getBigUint64(8)); header = 16; }
      if (size === 0) size = file.size - pos;
      if (size < header) return null;
      if (type === 'moov') {
        const v = await read(pos + header, Math.min(size - header, 65536));
        for (let o = 0; o + 20 <= v.byteLength;) {
          const boxSize = v.getUint32(o);
          if (typeAt(v, o + 4) === 'mvhd') {
            const sec = v.getUint8(o + 8) === 1 ? Number(v.getBigUint64(o + 12)) : v.getUint32(o + 12);
            const ms = (sec - 2082844800) * 1000; // 1904년 기준 → 1970년 기준
            return plausible(ms) ? new Date(ms) : null;
          }
          if (boxSize < 8) return null;
          o += boxSize;
        }
        return null;
      }
      pos += size;
    }
  } catch { /* 읽을 수 없으면 다음 방법으로 */ }
  return null;
}

export async function detectDate(file) {
  const byName = dateFromName(file.name);
  if (byName) return { date: byName, source: 'name' };
  const byMeta = await dateFromContainer(file);
  if (byMeta) return { date: byMeta, source: 'video' };
  return { date: new Date(file.lastModified || Date.now()), source: 'modified' };
}

// 같은 영상을 두 번 넣는 것을 막기 위한 지문: 크기 + 앞뒤 256KB
export async function fingerprint(file) {
  const n = 262144;
  const parts = [file.slice(0, n), file.slice(Math.max(0, file.size - n))];
  let a = 0x811c9dc5, b = 5381;
  for (const p of parts) {
    for (const byte of new Uint8Array(await p.arrayBuffer())) {
      a = Math.imul(a ^ byte, 16777619);
      b = (Math.imul(b, 33) + byte) | 0;
    }
  }
  return `${file.size}-${(a >>> 0).toString(16)}-${(b >>> 0).toString(16)}`;
}

const once = (el, ok, ms) => new Promise((resolve, reject) => {
  const timer = setTimeout(() => done(reject, new Error('timeout')), ms);
  const good = () => done(resolve);
  const bad = () => done(reject, el.error ?? new Error('media'));
  function done(fn, arg) {
    clearTimeout(timer);
    el.removeEventListener(ok, good);
    el.removeEventListener('error', bad);
    fn(arg);
  }
  el.addEventListener(ok, good);
  el.addEventListener('error', bad);
});

// 길이와 대표 장면. 이 기기가 못 여는 형식이면 빈 값으로 돌려준다.
export async function inspect(file, max = 960) {
  const out = { duration: 0, width: 0, height: 0, thumb: null };
  const url = URL.createObjectURL(file);
  const v = document.createElement('video');
  v.muted = true;
  v.playsInline = true;
  v.preload = 'auto';
  try {
    const ready = once(v, 'loadedmetadata', 15000);
    v.src = url;
    v.load();
    await ready;
    if (v.duration === Infinity) { // 길이가 기록되지 않은 파일은 끝으로 보내 알아낸다
      const sought = once(v, 'seeked', 10000);
      v.currentTime = 1e7;
      await sought;
    }
    out.duration = Number.isFinite(v.duration) ? v.duration : v.currentTime;
    out.width = v.videoWidth;
    out.height = v.videoHeight;
    if (out.width) {
      const sought = once(v, 'seeked', 10000);
      v.currentTime = Math.min(1, out.duration * 0.2) || 0.01;
      await sought;
      if (v.readyState < 2) await once(v, 'loadeddata', 5000);
      const scale = Math.min(1, max / Math.max(out.width, out.height));
      const c = document.createElement('canvas');
      c.width = Math.round(out.width * scale);
      c.height = Math.round(out.height * scale);
      c.getContext('2d').drawImage(v, 0, 0, c.width, c.height);
      out.thumb = await new Promise(r => c.toBlob(r, 'image/jpeg', 0.82));
    }
  } catch { /* 얻은 데까지만 쓴다 */ }
  v.removeAttribute('src');
  v.load();
  URL.revokeObjectURL(url);
  return out;
}
