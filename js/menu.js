// 메뉴: 이름 바꾸기, 새 영상함, 바로가기, 링크 보내기

import * as box from './box.js';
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

const message = (key, name) => `"${name}" 영상함입니다. 눌러서 열면 바로 쓸 수 있습니다.\n${box.link(key, name)}`;

async function copy(text, done) {
  try { await navigator.clipboard.writeText(text); menu.close(); toast(done); } catch { prompt('이 내용을 복사하세요', text); }
}

// 갤럭시용 앱은 카카오톡을 바로 열고, 휴대폰 브라우저는 공유 창을 연다.
// PC 카카오톡은 웹에서 열 수 없어 붙여넣을 내용을 복사해 준다.
async function shareKakao(key = box.id, name = box.name()) {
  const text = message(key, name);
  if (app) { if (!app.kakao?.(text)) app.send(text); return; }
  if (!isPhone || !navigator.share) return copy(text, '복사했습니다. 카카오톡 대화창에 붙여넣기(Ctrl+V) 하세요');
  try { await navigator.share({ text }); } catch (err) {
    if (err.name !== 'AbortError') copy(text, '복사했습니다. 카카오톡 대화창에 붙여넣으세요');
  }
}

function drawBoxes() {
  const list = box.others();
  $('box-list').replaceChildren(...list.map(([key, name]) => h('li', {},
    h('button', { class: 'box-open', type: 'button', onclick: () => openWindow(box.link(key, name)) }, name, h('span', {}, '새 창으로 열기')),
    h('button', { class: 'link', type: 'button', 'aria-label': `${name} 카카오톡으로 공유`, onclick: () => shareKakao(key, name) }, '카톡 공유'),
    key ? h('button', {
      class: 'icon', type: 'button', 'aria-label': `${name} 삭제`, title: '삭제',
      onclick: () => {
        if (!confirm(`"${name}" 영상함과 그 안의 영상, 제목, 글자를 모두 삭제할까요?\n되돌릴 수 없습니다. 갤러리의 원본과 구글 드라이브에 있는 것은 그대로입니다.`)) return;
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
  if (confirm('모든 영상함의 영상, 제목, 글자를 지우고 처음부터 시작할까요?\n되돌릴 수 없습니다. 갤러리의 원본과 구글 드라이브에 있는 것은 그대로이며, 드라이브 연결은 해제됩니다.')) box.startOver();
};
$('shortcut').onclick = async () => {
  if (app) { if (!app.pin(box.name(), box.link())) toast('이 휴대폰에서는 바로가기를 만들 수 없습니다'); return; }
  await install.prompt();
  install = null;
  drawShortcut();
};
$('kakao').onclick = () => shareKakao();
$('share').onclick = async () => {
  if (app) return app.send(`${box.name()}\n${box.link()}`);
  try {
    if (navigator.share && isPhone) await navigator.share({ title: box.name(), url: box.link() });
    else { await navigator.clipboard.writeText(box.link()); toast('링크를 복사했습니다. 받은 사람은 빈 영상함으로 시작합니다'); }
  } catch (err) { if (err.name !== 'AbortError') prompt('이 주소를 복사하세요', box.link()); }
};
