// 메뉴: 이름 바꾸기, 새 영상함, 바로가기, 링크 보내기

import * as box from './box.js';
import { startRoom } from './cloud.js';
import { open as openRoom } from './room.js';
import { $, app, h, icon, isApple, isPhone, toast } from './ui.js';

const menu = $('menu-dialog');
let install = null; // 크롬이 주는 설치 기능

const installed = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;

function openWindow(url) {
  if (app) { location.href = url; return; }
  const wide = !isPhone && matchMedia('(min-width: 900px)').matches;
  const win = window.open(url, '_blank', wide ? 'popup,width=1280,height=860' : '');
  if (!win) toast('브라우저가 새 창을 막았습니다. 주소창 옆에서 팝업을 허용해 주세요');
}

const emptyText = (key, name) => `"${name}" 영상함입니다. 눌러서 열면 바로 쓸 수 있습니다.\n${box.emptyLink(key, name)}`;
const togetherText = (key, name) => `"${name}" 영상함을 함께 봐요. 눌러서 열면 영상을 보고 올릴 수 있습니다.\n${box.togetherLink(key, name)}`;

async function copy(text, done) {
  try { await navigator.clipboard.writeText(text); share.close(); menu.close(); toast(done); } catch { prompt('이 내용을 복사하세요', text); }
}

// 갤럭시용 앱은 카카오톡을 바로 열고, 휴대폰 브라우저는 공유 창을 연다.
// PC 카카오톡은 웹에서 열 수 없어 붙여넣을 내용을 복사해 준다.
async function sendKakao(text) {
  if (app) { if (!app.kakao?.(text)) app.send(text); return; }
  if (!isPhone || !navigator.share) return copy(text, '복사했습니다. 카카오톡 대화창에 붙여넣기(Ctrl+V) 하세요');
  try { await navigator.share({ text }); } catch (err) {
    if (err.name !== 'AbortError') copy(text, '복사했습니다. 카카오톡 대화창에 붙여넣으세요');
  }
}

async function sendOther(text) {
  if (app) return app.send(text);
  if (!isPhone || !navigator.share) return copy(text, '링크를 복사했습니다. 보낼 곳에 붙여넣으세요');
  try { await navigator.share({ text }); } catch (err) { if (err.name !== 'AbortError') copy(text, '링크를 복사했습니다. 보낼 곳에 붙여넣으세요'); }
}

/* ---------- 공유 방법 고르기 ---------- */

const share = $('share-dialog');
let target = null; // { key, name, send }

function openShare(send, key = box.id, name = box.name()) {
  target = { key, name, send };
  const on = box.room(key), can = on || box.owner();
  $('share-heading').textContent = `"${name}" 공유`;
  $('share-text').textContent = '';
  $('share-choices').hidden = false;
  $('share-ready').hidden = true;
  $('share-together').disabled = !can;
  $('together-help').textContent = can ? '이미 넣은 영상도 함께 보이고, 받은 사람도 영상을 올릴 수 있습니다.'
    : '아직 준비되지 않았습니다. 내 기기 연결 링크를 먼저 열어 주세요.';
  share.showModal();
}

$('share-together').onclick = async () => {
  const { key, name, send } = target;
  if (box.room(key)) { share.close(); return send(togetherText(key, name)); }
  // 영상은 그 영상함을 열어야 올릴 수 있으므로 먼저 연다
  if (key !== box.id) { share.close(); menu.close(); return openWindow(`${box.link(key, name)}#share`); }
  $('share-choices').hidden = true;
  $('share-text').textContent = '함께 볼 준비를 하고 있습니다. 잠시만 기다려 주세요.';
  try { await openRoom(); } catch (err) {
    console.error(err);
    $('share-choices').hidden = false;
    $('share-text').textContent = '준비하지 못했습니다. 인터넷 연결을 확인하고 다시 눌러 주세요.';
    return;
  }
  startRoom();
  $('share-text').textContent = '준비됐습니다. 이미 넣은 영상을 올리는 동안 이 화면을 켜 두세요. 링크는 지금 보내도 됩니다.';
  $('share-send').textContent = send === sendKakao ? '카카오톡으로 보내기' : '링크 보내기';
  $('share-ready').hidden = false;
};
$('share-send').onclick = () => { share.close(); target.send(togetherText(target.key, target.name)); };
$('share-empty').onclick = () => { share.close(); target.send(emptyText(target.key, target.name)); };
$('share-close').append(icon('close'));
$('share-close').onclick = () => share.close();
if (location.hash === '#share') {
  history.replaceState(null, '', `${location.pathname}${location.search}#/`);
  openShare(sendKakao);
}

function drawBoxes() {
  const list = box.others();
  $('box-list').replaceChildren(...list.map(([key, name]) => h('li', {},
    h('button', { class: 'box-open', type: 'button', onclick: () => openWindow(box.link(key, name)) }, name, h('span', {}, box.room(key) ? '함께 보는 영상함' : app ? '열기' : '새 창으로 열기')),
    h('button', { class: 'link', type: 'button', 'aria-label': `${name} 카카오톡으로 공유`, onclick: () => openShare(sendKakao, key, name) }, '카톡 공유'),
    key ? h('button', {
      class: 'icon', type: 'button', 'aria-label': `${name} 삭제`, title: '삭제',
      onclick: () => {
        if (!confirm(`"${name}" 영상함과 그 안의 영상, 제목, 글자를 모두 삭제할까요?\n되돌릴 수 없습니다. 갤러리의 원본과 함께 보는 곳에 올린 영상은 그대로입니다.`)) return;
        box.remove(key);
        drawBoxes();
      },
    }, icon('trash')) : null)));
  $('box-list').hidden = !list.length;
}

function drawShortcut() {
  const help = $('shortcut-help'), button = $('shortcut');
  if (app) {
    help.textContent = '이 영상함을 여는 아이콘을 홈 화면에 만듭니다.';
    button.hidden = false;
    return;
  }
  button.hidden = installed() || !install;
  if (installed()) help.textContent = '바로가기로 열려 있습니다.';
  else if (install) help.textContent = '아이콘을 눌러 앱처럼 바로 엽니다.';
  else if (isApple) help.textContent = '사파리 아래쪽의 공유 버튼을 누르고 "홈 화면에 추가"를 고르세요. 영상은 추가한 아이콘으로 연 뒤에 넣으세요.';
  else help.textContent = '브라우저 메뉴(⋮)에서 "홈 화면에 추가" 또는 "앱 설치"를 고르세요. 이미 만들었다면 메뉴에 나오지 않습니다.';
}

addEventListener('beforeinstallprompt', e => { e.preventDefault(); install = e; drawShortcut(); });
addEventListener('appinstalled', () => { install = null; drawShortcut(); toast('바로가기를 만들었습니다'); });

$('menu').append(icon('menu'));
$('menu-close').append(icon('close'));
$('menu').onclick = () => {
  $('box-name').value = box.name();
  $('new-name').value = '';
  drawBoxes();
  drawShortcut();
  $('own-section').hidden = !box.owner();
  $('got-link').hidden = !app;
  menu.showModal();
};
$('menu-close').onclick = () => menu.close();
$('box-name').onchange = e => { box.rename(e.target.value); e.target.value = box.name(); };
$('box-name').onkeydown = e => { if (e.key === 'Enter' && !e.isComposing) e.target.blur(); };
$('new-box').onsubmit = e => {
  e.preventDefault();
  openWindow(box.create($('new-name').value));
  $('new-name').value = '';
  drawBoxes();
};
$('reset').onclick = () => {
  if (confirm('모든 영상함의 영상, 제목, 글자를 지우고 처음부터 시작할까요?\n되돌릴 수 없습니다. 갤러리의 원본과 함께 보는 곳에 올린 영상은 그대로입니다.')) box.startOver();
};
$('shortcut').onclick = async () => {
  if (app) { if (!app.pin(box.name(), box.link())) toast('이 휴대폰에서는 바로가기를 만들 수 없습니다'); return; }
  await install.prompt();
  install = null;
  drawShortcut();
};
$('kakao').onclick = () => openShare(sendKakao);
$('share').onclick = () => openShare(sendOther);
$('own-link').onclick = () => sendKakao(`내 기기 연결 링크 (나만 쓰기)\n${box.ownerLink()}`);

// 갤럭시용 앱은 카카오톡에서 누른 링크를 직접 받지 못하므로 붙여넣어 연다
$('got-link').onsubmit = e => {
  e.preventDefault();
  const url = $('got-url').value.match(/https?:\/\/\S+/)?.[0] ?? '', home = new URL('./', document.baseURI).href;
  if (!url.startsWith(home)) return toast('이 앱의 링크가 아닙니다. 받은 링크를 다시 복사해 주세요');
  const same = url.split('#')[0] === location.href.split('#')[0];
  location.href = url;
  if (same) location.reload();
};
