# VideoCutter

영상 자르기·이어붙이기·자막 편집기 (Windows). 설치 파일은 [Releases](https://github.com/HazySound/VideoCutter/releases) 에 있고,
설치한 뒤에는 새 버전을 프로그램이 알아서 받아 설치한다.

## 개발

Node.js 가 필요하다. 모든 명령은 `desktop/` 에서 실행한다.

```
npm install
npm run dev        # 개발용 실행
npm run typecheck  # 타입 검사
npm test           # 자동 테스트 (창을 띄우지 않음)
npm run dist       # 설치 파일 → desktop/dist/VideoCutter-Setup-<버전>.exe
```

구글 드라이브 백업을 쓰려면 `desktop/resources/google_oauth.json` (OAuth 클라이언트 설정)이 있어야 한다.
이 파일은 깃에 올리지 않으므로 다른 PC 에서는 따로 복사한다. 없으면 백업 기능만 꺼진다.

## 구조 (`desktop/src`)

| 폴더 | 내용 |
|---|---|
| `core/` | 순수 로직: 타임라인, 추출 목록, 자막, ffmpeg 인자 만들기. Electron 과 화면에 의존하지 않고 테스트 대상의 대부분 |
| `main/` | Electron 메인: 작업 저장(`session.ts`), 내보내기(`exportService.ts`, `jobs.ts`), 미리보기(`media.ts`, 옛 형식은 `mpvPreview.ts`), 구글 드라이브(`drive*.ts`, `google*.ts`), 자동 업데이트(`updater.ts`) |
| `shared/api.ts` | 화면과 메인 사이의 약속. 화면이 부를 수 있는 것은 전부 여기에 적혀 있다 |
| `preload/` | 화면에 `invoke` 통로 하나만 열어 준다 |
| `renderer/src/` | React 화면. 상태는 `store.ts`, 공용 부품은 `components/controls.tsx` |

작업 기록은 `%APPDATA%\VideoCutter\data\<영상 id>\info.json` 에 영상별로 저장된다.

## 새 버전 내기

설치 파일에 mpv 엔진이 들어가야 하므로, 처음 한 번 `desktop/native/README.md` 대로 준비한다.

1. `desktop/package.json` 의 `version` 을 올린다.
2. `npm run dist`
3. 태그 `v<버전>` 으로 릴리즈를 만들고 `desktop/dist` 의 세 파일을 올린다:
   `VideoCutter-Setup-<버전>.exe`, `VideoCutter-Setup-<버전>.exe.blockmap`, `latest.yml`

설치된 프로그램은 켠 직후 한 번(그리고 제목 옆 버전 표시를 누를 때) 릴리즈를 확인한다. 새 버전이 있으면 버전과 릴리즈 글(바뀐 점)을 보여 주고 물어본 뒤에 내려받아 설치한다. 릴리즈 글이 그대로 사용자에게 보이므로 바뀐 점을 알기 쉽게 적는다.

## 라이선스

GPL-3.0-or-later (`LICENSE`). 설치 파일에 아래 것들이 함께 들어간다.

- mpv (libmpv, [shinchiro 빌드](https://github.com/shinchiro/mpv-winbuild-cmake)): GPL. 옛 형식 영상의 미리보기
- FFmpeg (`ffmpeg-static`): GPL 빌드. 추출·내보내기
- `desktop/native/mpv-addon`: [electron-mpv-video](https://github.com/yscoder/electron-mpv-video) 의 네이티브 모듈을 고쳐 씀, MIT (`desktop/native/mpv-addon/LICENSE`)
- Pretendard 글꼴: SIL OFL 1.1

## 문서

- `docs/ROADMAP.md`: 개발 계획
- `desktop/PARITY.md`: 예전(Python) 버전과의 동작 대조표. 일부러 다르게 한 점과 알고 남긴 점이 적혀 있다
