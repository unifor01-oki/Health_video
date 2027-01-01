// "MP4로 저장" 창: 만드는 과정을 보여 주고, 다 되면 저장하거나 보낸다.

import * as db from './db.js';
import { render } from './render.js';
import { $, h, clock, isApple, isPhone, size } from './ui.js';

const dialog = $('save-dialog');
let stopper = null, done = null, url = null;

const MESSAGES = {
  load: '저장 기능을 불러오지 못했습니다. 인터넷에 연결한 뒤 다시 시도해 주세요.',
  video: '이 브라우저는 영상 만들기를 지원하지 않습니다. PC나 안드로이드의 최신 크롬에서 열어 주세요.',
  sound: '이 브라우저는 영상의 소리를 처리하지 못합니다. PC나 안드로이드의 최신 크롬에서 열어 주세요.',
  none: '이 기기에서 읽을 수 있는 영상이 없습니다.',
};

export const canSend = Boolean(navigator.canShare?.({ files: [new File(['0'], 'a.mp4', { type: 'video/mp4' })] }));
export const saving = () => Boolean(stopper);

function say(lines, buttons) {
  $('save-body').replaceChildren(...lines.filter(Boolean).map(t => h('p', {}, t)));
  $('save-actions').replaceChildren(...buttons.filter(Boolean));
}

const button = (text, onclick, primary) => h('button', { class: `btn${primary ? ' btn-primary' : ''}`, type: 'button', onclick }, text);

// 윈도우와 휴대폰에서 쓸 수 없는 문자를 뺀 파일 이름
const fileName = (date, title) => `${[date, title.replace(/[\\/:*?"<>|\p{Cc}]/gu, ' ').replace(/\s+/g, ' ').trim()].filter(Boolean).join(' ')}.mp4`;

export async function saveDay({ date, title, clips }) {
  await done?.discard();
  done = null;
  stopper = new AbortController();
  const { signal } = stopper, bar = $('save-bar'), began = performance.now();
  $('save-heading').textContent = 'MP4로 만드는 중';
  $('save-video').hidden = true;
  bar.hidden = false;
  bar.style.setProperty('--part', 0);
  const status = h('p', {}, '영상을 읽고 있습니다');
  say([], [button('취소', () => stopper?.abort())]);
  $('save-body').append(status, h('p', {}, '끝날 때까지 이 화면을 켜 두세요.'));
  dialog.showModal();

  const lock = await navigator.wakeLock?.request('screen').catch(() => null);
  let shown = 0;
  try {
    const sources = [];
    for (const c of clips) {
      const file = await db.getFile(c.id);
      if (file) sources.push({ file, texts: c.texts });
    }
    const out = await render(sources, {
      signal,
      onProgress: part => {
        const now = performance.now();
        if (now - shown < 200 && part < 1) return;
        shown = now;
        bar.style.setProperty('--part', part);
        const left = (now - began) / 1000 * (1 - part) / part;
        status.textContent = `${Math.floor(part * 100)}%${part > 0.03 && now - began > 3000 ? `, 약 ${clock(Math.ceil(left))} 남음` : ''}`;
      },
    });
    done = out;
    const name = fileName(date, title);
    const file = new File([out.file], name, { type: 'video/mp4' });
    url = URL.createObjectURL(file);
    $('save-heading').textContent = '영상이 완성됐습니다';
    $('save-video').src = url;
    $('save-video').hidden = false;
    const share = () => navigator.share({ files: [file] }).catch(() => {});
    say([
      `${clock(out.duration)}, ${out.width}×${out.height}, ${size(file.size)}`,
      isApple && canSend ? '아래 버튼을 누르고 "비디오 저장"을 고르면 사진 앱에 들어갑니다.' : isPhone ? '갤러리의 다운로드(Download) 앨범에 저장됩니다.' : '',
      out.skipped ? `이 기기에서 읽을 수 없는 영상 ${out.skipped}개는 빠졌습니다.` : '',
    ], [
      button('닫기', () => dialog.close()),
      canSend && isPhone && !isApple && button('보내기', share),
      isApple && canSend ? button('사진 앱에 저장·보내기', share, true)
        : h('a', { class: 'btn btn-primary', href: url, download: name }, isPhone ? '갤러리에 저장' : '파일로 저장'),
    ]);
  } catch (err) {
    if (err.name === 'AbortError') dialog.close();
    else {
      console.error(err);
      $('save-heading').textContent = '영상을 만들지 못했습니다';
      say([MESSAGES[err.code] ?? (err.name === 'QuotaExceededError'
        ? '저장 공간이 부족합니다. 기기의 공간을 비운 뒤 다시 시도해 주세요.'
        : '만드는 중에 문제가 생겼습니다. 다른 앱을 닫고 다시 시도해 주세요.')], [button('닫기', () => dialog.close(), true)]);
    }
  } finally {
    bar.hidden = true;
    stopper = null;
    lock?.release().catch(() => {});
  }
}

// 만드는 중에는 실수로 닫히지 않게 한다
dialog.addEventListener('cancel', e => { if (stopper) e.preventDefault(); });
dialog.addEventListener('close', () => {
  $('save-video').pause();
  $('save-video').removeAttribute('src');
  $('save-video').load();
  // 내려받기가 끝날 시간을 둔다. 임시 파일은 다음에 만들 때 지운다
  if (url) setTimeout(URL.revokeObjectURL, 600000, url);
  url = null;
});
