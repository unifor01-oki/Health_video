// 함께 보는 영상함의 중계 프로그램(구글 Apps Script). 주인의 드라이브에 영상을 두고,
// 링크(방 번호와 열쇠)를 가진 사람에게만 그 방의 영상을 읽고 올리게 한다.
// 드라이브 권한은 drive.file 이라 이 프로그램이 만든 파일 말고는 볼 수 없다.
// 주인 열쇠는 처음 배포한 뒤 setup() 을 한 번 실행하면 실행 기록에 나온다.

const API = 'https://www.googleapis.com/drive/v3';
const UPLOAD = 'https://www.googleapis.com/upload/drive/v3/files';
const FIELDS = 'id,name,size,modifiedTime,appProperties';
const MAX_VIDEO = 2e9;
const store = PropertiesService.getScriptProperties();

function setup() {
  if (!store.getProperty('owner')) store.setProperty('owner', random_() + random_());
  call_(API + '/about?fields=user'); // 처음 실행할 때 권한을 함께 묻는다
  console.log('주인 열쇠: ' + store.getProperty('owner'));
}

function doGet() { return reply_({ ok: true }); }

function doPost(e) {
  try {
    const q = JSON.parse(e.postData.contents);
    const action = Object.prototype.hasOwnProperty.call(ACTIONS, q.a) && ACTIONS[q.a];
    if (!action) return reply_({ error: 'server' });
    const own = Boolean(q.o) && q.o === store.getProperty('owner');
    if (action.owner) return reply_(own ? action.run(q) : { error: 'owner' });
    const room = /^[a-z0-9]{10,24}$/.test(q.r) && JSON.parse(store.getProperty('room:' + q.r));
    if (!room || room.key !== q.k) return reply_({ error: 'closed' });
    return reply_(action.run(q, room));
  } catch (err) {
    console.error(err.stack || err);
    return reply_({ error: /storageQuotaExceeded/.test(err.message) ? 'full' : 'server' });
  }
}

const reply_ = value => ContentService.createTextOutput(JSON.stringify(value)).setMimeType(ContentService.MimeType.JSON);
const random_ = () => Utilities.getUuid().replace(/-/g, '');
const clean_ = (s, n) => String(s || '').replace(/\s+/g, ' ').trim().slice(0, n);
const bytes_ = b64 => Utilities.base64Decode(b64);

/* ---------- 드라이브 ---------- */

function fetch_(url, options) {
  const o = options || {};
  return UrlFetchApp.fetch(url, Object.assign({}, o, {
    muteHttpExceptions: true, followRedirects: false,
    headers: Object.assign(o.open ? {} : { Authorization: 'Bearer ' + ScriptApp.getOAuthToken() }, o.headers),
  }));
}

function call_(url, options) {
  const res = fetch_(url, options);
  if (res.getResponseCode() >= 300) throw new Error(res.getResponseCode() + ' ' + res.getContentText().slice(0, 300));
  return res;
}
const json_ = (url, method, body) => JSON.parse(call_(url, body ? { method: method, contentType: 'application/json', payload: JSON.stringify(body) } : {}).getContentText());

// 이 방의 파일만. 오래된 것부터
function files_(room) {
  const out = [];
  let page = '';
  do {
    const q = "trashed = false and '" + room.folder + "' in parents";
    const res = json_(API + '/files?pageSize=1000&orderBy=createdTime&q=' + encodeURIComponent(q)
      + '&fields=' + encodeURIComponent('nextPageToken,files(' + FIELDS + ')') + (page ? '&pageToken=' + encodeURIComponent(page) : ''));
    res.files.forEach(f => out.push(f));
    page = res.nextPageToken;
  } while (page);
  return out;
}

// 다른 방의 파일을 번호만 알고 가져가지 못하게 한다
function check_(room, id) {
  if (!/^[\w-]+$/.test(id)) throw new Error('bad id');
  const f = json_(API + '/files/' + id + '?fields=id,parents');
  if (!f.parents || f.parents.indexOf(room.folder) < 0) throw new Error('not in room');
}

function small_(bytes, type, meta, id) {
  const edge = 'hv' + random_();
  const head = Utilities.newBlob('--' + edge + '\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n' + JSON.stringify(meta)
    + '\r\n--' + edge + '\r\nContent-Type: ' + type + '\r\n\r\n').getBytes();
  const tail = Utilities.newBlob('\r\n--' + edge + '--').getBytes();
  return JSON.parse(call_(UPLOAD + (id ? '/' + id : '') + '?uploadType=multipart&fields=' + FIELDS, {
    method: id ? 'patch' : 'post', contentType: 'multipart/related; boundary=' + edge, payload: head.concat(bytes, tail),
  }).getContentText());
}

/* ---------- 요청 ---------- */

const ACTIONS = {
  // 주인: 방 만들기, 목록, 닫기
  create: { owner: true, run: q => {
    const name = clean_(q.name, 40) || '영상함';
    let root = store.getProperty('root');
    if (!root) {
      root = json_(API + '/files?fields=id', 'post', { name: 'Health_video 함께 보기', mimeType: 'application/vnd.google-apps.folder' }).id;
      store.setProperty('root', root);
    }
    const folder = json_(API + '/files?fields=id', 'post', { name: name, mimeType: 'application/vnd.google-apps.folder', parents: [root] }).id;
    const id = random_().slice(0, 16), key = random_();
    store.setProperty('room:' + id, JSON.stringify({ key: key, name: name, at: Number(q.at) || 0, folder: folder }));
    return { id: id, key: key };
  } },
  rooms: { owner: true, run: () => {
    const all = store.getProperties();
    return { rooms: Object.keys(all).filter(k => k.indexOf('room:') === 0).map(k => {
      const r = JSON.parse(all[k]);
      return { id: k.slice(5), key: r.key, name: r.name, at: r.at };
    }) };
  } },
  close: { owner: true, run: q => { store.deleteProperty('room:' + q.r); return {}; } },

  // 참가자: 목록 맞추기. 내 목록을 남기고 다른 사람의 바뀐 목록과 파일 목록을 받는다
  sync: { run: (q, room) => {
    if (q.name && q.at > room.at) {
      room.name = clean_(q.name, 40);
      room.at = Math.min(Number(q.at), Date.now() + 60000);
      store.setProperty('room:' + q.r, JSON.stringify(room));
      call_(API + '/files/' + room.folder, { method: 'patch', contentType: 'application/json', payload: JSON.stringify({ name: room.name }) });
    }
    const files = files_(room), states = {};
    files.forEach(f => {
      const p = f.appProperties || {};
      if (p.app !== 'state' || q.seen[f.id] === f.modifiedTime) return;
      states[f.id] = JSON.parse(call_(API + '/files/' + f.id + '?alt=media').getContentText('UTF-8'));
    });
    return { name: room.name, at: room.at, states: states, files: files.map(f => Object.assign({ id: f.id, size: Number(f.size) || 0, m: f.modifiedTime }, f.appProperties)) };
  } },
  state: { run: (q, room) => {
    if (!/^[a-z0-9]{12}$/.test(q.dev)) throw new Error('bad device');
    const mine = files_(room).filter(f => f.appProperties && f.appProperties.app === 'state' && f.appProperties.device === q.dev)[0];
    const meta = { name: '목록-' + q.dev + '.json', appProperties: { app: 'state', device: q.dev } };
    if (!mine) meta.parents = [room.folder];
    const f = small_(Utilities.newBlob(JSON.stringify(q.state)).getBytes(), 'application/json', meta, mine && mine.id);
    return { id: f.id, m: f.modifiedTime };
  } },
  putThumb: { run: (q, room) => ({ id: small_(bytes_(q.data), 'image/jpeg', {
    name: clean_(q.clip, 40) + '.jpg', parents: [room.folder], appProperties: { app: 'thumb', clip: clean_(q.clip, 40) },
  }).id }) },

  // 영상 올리기: start 로 받은 주소에 나누어 올린다. data 가 없으면 어디까지 왔는지 묻는다
  start: { run: (q, room) => {
    if (!(q.size > 0 && q.size <= MAX_VIDEO)) throw new Error('bad size');
    const res = call_(UPLOAD + '?uploadType=resumable&fields=' + FIELDS, {
      method: 'post', contentType: 'application/json; charset=UTF-8',
      headers: { 'X-Upload-Content-Type': /^video\/[\w.+-]+$/.test(q.type) ? q.type : 'video/mp4', 'X-Upload-Content-Length': String(q.size) },
      payload: JSON.stringify({
        name: clean_(q.name, 200) || 'video.mp4', parents: [room.folder],
        appProperties: { app: 'video', clip: clean_(q.clip, 40), print: clean_(q.print, 60) },
      }),
    });
    const h = res.getHeaders();
    return { to: h.Location || h.location };
  } },
  chunk: { run: q => {
    if (String(q.to).indexOf(UPLOAD + '?') !== 0) throw new Error('bad session');
    const data = q.data ? bytes_(q.data) : [];
    const res = fetch_(q.to, {
      method: 'put', open: true, contentType: 'application/octet-stream', payload: data,
      headers: { 'Content-Range': 'bytes ' + (data.length ? q.from + '-' + (q.from + data.length - 1) : '*') + '/' + q.size },
    });
    const code = res.getResponseCode();
    if (code < 300) return { id: JSON.parse(res.getContentText()).id };
    if (code === 308) {
      const h = res.getHeaders(), m = String(h.Range || h.range || '').match(/-(\d+)$/);
      return { next: m ? Number(m[1]) + 1 : 0 };
    }
    if (/storageQuotaExceeded/.test(res.getContentText())) return { error: 'full' };
    return code >= 500 || code === 429 ? { error: 'server' } : { expired: true };
  } },
  read: { run: (q, room) => {
    check_(room, q.id);
    const from = Number(q.from) || 0, to = from + Math.min(Number(q.len) || 1, 8 * 1024 * 1024) - 1;
    return { data: Utilities.base64Encode(call_(API + '/files/' + q.id + '?alt=media', { headers: { Range: 'bytes=' + from + '-' + to } }).getContent()) };
  } },
  trash: { run: (q, room) => {
    check_(room, q.id);
    call_(API + '/files/' + q.id, { method: 'patch', contentType: 'application/json', payload: JSON.stringify({ trashed: true }) });
    return {};
  } },
  space: { run: () => {
    const s = json_(API + '/about?fields=storageQuota').storageQuota;
    return { free: s.limit ? Number(s.limit) - Number(s.usage) : null };
  } },
};
