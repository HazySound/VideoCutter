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
| `main/` | Electron 메인: 작업 저장(`session.ts`), 내보내기(`exportService.ts`, `jobs.ts`), 미리보기(`media.ts`), 구글 드라이브(`drive*.ts`, `google*.ts`), 자동 업데이트(`updater.ts`) |
| `shared/api.ts` | 화면과 메인 사이의 약속. 화면이 부를 수 있는 것은 전부 여기에 적혀 있다 |
| `preload/` | 화면에 `invoke` 통로 하나만 열어 준다 |
| `renderer/src/` | React 화면. 상태는 `store.ts`, 공용 부품은 `components/controls.tsx` |

작업 기록은 `%APPDATA%\VideoCutter\data\<영상 id>\info.json` 에 영상별로 저장된다.

## 새 버전 내기

1. `desktop/package.json` 의 `version` 을 올린다.
2. `npm run dist`
3. 태그 `v<버전>` 으로 릴리즈를 만들고 `desktop/dist` 의 세 파일을 올린다:
   `VideoCutter-Setup-<버전>.exe`, `VideoCutter-Setup-<버전>.exe.blockmap`, `latest.yml`

설치된 프로그램은 켤 때와 4시간마다 릴리즈를 확인해 새 버전을 받고, 끌 때(또는 "새 버전 설치" 버튼으로) 설치한다.

## 문서

- `docs/ROADMAP.md`: 개발 계획
- `desktop/PARITY.md`: 예전(Python) 버전과의 동작 대조표. 일부러 다르게 한 점과 알고 남긴 점이 적혀 있다
