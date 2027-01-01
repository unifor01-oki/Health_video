// 앱 파일만 보여 주는 작은 로컬 서버. 영상은 이 서버를 거치지 않고 브라우저 안에만 저장된다.
//   node server.mjs          이 PC에서만 접속
//   node server.mjs --stop   실행 중인 서버 끄기
//   --open                   브라우저 자동 열기
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.dirname(fileURLToPath(import.meta.url));
const port = Number(process.env.PORT) || 5178; // 저장된 영상이 이 주소에 묶이므로 바꾸지 않는다
const url = `http://localhost:${port}/`;
const types = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.png': 'image/png', '.webmanifest': 'application/manifest+json' };

const openBrowser = () => {
  if (process.argv.includes('--open') && process.platform === 'win32') {
    spawn('cmd', ['/c', 'start', '', url], { detached: true, stdio: 'ignore' }).unref();
  }
};

if (process.argv.includes('--stop')) {
  const ok = await fetch(`${url}__stop`, { method: 'POST', headers: { 'X-Stop': '1' } }).then(r => r.ok).catch(() => false);
  console.log(ok ? 'Stopped.' : 'Not running.');
  process.exit();
}

const server = http.createServer(async (req, res) => {
  // 직접 만든 헤더가 있어야 하므로 다른 웹사이트가 대신 끌 수 없다
  if (req.method === 'POST' && req.url === '/__stop' && req.headers['x-stop']) {
    res.end('ok', () => process.exit());
    return;
  }
  try {
    let p = decodeURIComponent(new URL(req.url, url).pathname);
    if (p === '/') p = '/index.html';
    const file = path.join(root, p), type = types[path.extname(file)];
    if (!file.startsWith(root + path.sep) || !type) throw 0;
    const body = await readFile(file);
    res.writeHead(200, { 'Content-Type': `${type}; charset=utf-8`, 'Cache-Control': 'no-cache', 'X-App': 'Health_video' });
    res.end(body);
  } catch {
    res.writeHead(404).end('Not found');
  }
});

server.on('error', async err => {
  if (err.code !== 'EADDRINUSE') throw err;
  const mine = await fetch(url).then(r => r.headers.get('x-app') === 'Health_video').catch(() => false);
  if (mine) { console.log('이미 실행 중입니다:', url); openBrowser(); }
  else { console.error(`${port}번 포트를 다른 프로그램이 쓰고 있습니다. 그 프로그램을 끄고 다시 실행해 주세요.`); process.exitCode = 1; }
});

server.listen(port, '127.0.0.1', () => {
  console.log('Health_video 실행 중:', url);
  openBrowser();
});
