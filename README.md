# Health_video

받은 동영상을 날짜별로 모아 하루를 한 편으로 이어 보는 웹앱. 설계는 `docs/PRD.md`.

## 실행
- PC: `실행.bat` 더블클릭 → http://localhost:5178. 창 없이 뒤에서 실행되며, 끄려면 `종료.bat`.
- 한 번 연 뒤에는 서버가 꺼져 있어도 같은 주소로 열린다(`sw.js`).
- 휴대폰: HTTPS 주소에 배포한 뒤 접속해 홈 화면에 추가한다.
- 구글 드라이브 연결: `docs/구글설정.md`

Node.js가 필요하다. 설치할 패키지나 빌드 과정은 없다.

## 구조
- `js/media.js` 날짜 인식, 길이·썸네일 추출
- `js/db.js` IndexedDB 저장
- `js/player.js` 이어보기
- `js/app.js` 화면과 편집
- `js/auth.js` 구글 로그인, `js/drive.js` 드라이브 통신
- `js/sync.js` 동기화 절차, `js/merge.js` 기기 간 목록 병합 규칙, `js/cloud.js` 드라이브 창
- `js/ui.js` 공용 도구
- `server.mjs` 앱 파일을 보여 주는 로컬 서버(영상은 거치지 않음)

## 주의
영상은 접속 주소별로 브라우저 안에 보관된다. 주소나 브라우저가 바뀌면 목록이 비어 보이며, 드라이브에 올린 것은 다시 연결하면 나타난다.

글꼴: Gowun Batang, Pretendard (SIL OFL 1.1, 각 폴더에 라이선스 포함)
