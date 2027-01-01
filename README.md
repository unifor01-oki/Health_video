# Health_video by oki

받은 동영상을 날짜별로 모아 하루를 한 편으로 이어 보고, 영상 위에 글자를 넣는 웹앱. 설계는 `docs/PRD.md`.

**바로 쓰기: https://unifor01-oki.github.io/Health_video/**

## 다른 이름, 다른 용도로 쓰기
- 앱의 메뉴(☰)에서 이름을 바꾸거나, 새 영상함을 새 창으로 연다. 영상함마다 영상과 제목이 따로 보관된다.
- "이 이름으로 링크 보내기"로 받은 사람은 자기 기기에서 같은 이름의 빈 영상함으로 시작한다. 영상은 전달되지 않는다.
- 직접 링크를 만들 수도 있다: `?box=trip01&name=가족 여행` (box는 영문 소문자와 숫자 4~24자)

## 휴대폰 갤러리
- 가져오기: 추가 > 갤러리, 카메라, 내 파일(안드로이드), 사진 보관함(아이폰)
- 공유로 보내기: 바로가기를 설치한 안드로이드에서 갤러리 > 공유 > 이 앱 (`sw.js`의 `receive`)
- 내보내기: 만든 MP4를 갤러리(안드로이드) 또는 사진 앱(아이폰)에 저장하거나 보낸다

## 바로가기
메뉴(☰) > 바로가기. 아이폰은 사파리 공유 버튼 > 홈 화면에 추가.

## 인터넷 주소 대신 PC에서 직접 실행하기
`실행.bat` (Node.js 필요) → http://localhost:5178, 끄려면 `종료.bat`. 영상은 주소별로 따로 보관된다.

## 구조
- `js/app.js` 화면과 편집, `js/player.js` 이어보기, `js/texts.js` 글자 표시와 편집기
- `js/box.js` 영상함 이름과 구분, `js/menu.js` 메뉴와 바로가기
- `js/render.js` MP4 합치기와 글자 새기기, `js/save.js` 저장 창
- `js/media.js` 날짜 인식, 길이·썸네일 추출, `js/db.js` 저장
- `sw.js` 인터넷 없이 열기, `server.mjs` 로컬 서버

## 주의
영상은 브라우저 안에만 보관된다. 브라우저 데이터를 지우면 사라지므로 원본을 지우지 않는다.

라이브러리: Mediabunny, @mediabunny/aac-encoder 1.66.8 (MPL-2.0, `js/vendor/`). aac-encoder.js는 불러오는 경로만 `./mediabunny.js`로 바꿨다. 원본: https://github.com/Vanilagy/mediabunny

글꼴: Gowun Batang, Pretendard (SIL OFL 1.1, 각 폴더에 라이선스 포함)
