# VideoCutter 로드맵 v2 — pywebview 전환 + 멀티소스 편집

작성: 2026-09-12. 사용자 승인: 2026-09-12 (탭 통합·의존성·Python 업그레이드 전부 동의).

## 목표

1. **멀티소스 편집**: 영상 여러 개를 한 타임라인에서 자르고 붙인다.
2. **UI 전면 교체**: CustomTkinter → pywebview(HTML/JS). 기존 기능은 하나도 잃지 않는다.
3. 기존 불편사항 해결 + 디자인 개선(frontend-design 활용).

## 진단 (2026-09-12 코드 전수 분석)

- `core/`(17개 모듈)에 tkinter import 0건 → 그대로 재사용. 예외: `config.py`의 `apply_window_icon`/`load_fonts`(Tk/GDI 의존, ui로 분리).
- `app.py` 2,406줄 중 약 1,900줄이 도메인 로직: 자막 소스축↔타임라인축 변환(`_tl_to_src`/`_src_to_tl`/`_push_subtitles`), undo 스택, 탭별 `SessionState`, 구간별 순차 인코딩 큐(`_seg_*`), 파일명 정책, 설정. **웹 전환 전에 core로 내린다.**
- 단일 소스 가정: `Clip`에 소스 참조 없음, `Timeline.fps` 단일, `exporter` 입력 1개(`-i`)·`[0:v]` 하드코딩, 자막 cue가 소스축인데 어느 소스인지 없음, `data/<video_id>/info.json`이 곧 프로젝트.
- VLC(HWND 임베딩)는 WebView2와 공존 불가 → HTML5 `<video>`로 교체. `video_player.py`·`vlc_bootstrap.py`(VLC 160MB 다운로드) 폐기 가능.
- 필름스트립 썸네일은 코드에 없음(클립 블록은 단색). 웹 전환 시 신규.
- 버그: (1) `gsync._target_files`가 data/ 루트 .json만 묶어 `data/<video_id>/info.json` 작업 이력이 드라이브 백업에서 빠짐. (2) `segment_store.load`의 `Segment(**s)`가 미지 키에 TypeError → 스키마 확장 시 구버전 크래시. (3) 빈 타임라인 export 가드가 app.py에만 있음. (4) `_on_export`가 Cutter busy를 확인하지 않음.
- 미사용 코드: `core/extract_cache.py` 전체, `Timeline.trim_clip`, `subtitle.to_srt`, `EncodedLibrary.update_path/prune_missing`, `EncodePanel.on_seek` 경로.

## 목표 구조 (3계층)

```
core/      순수 도메인 (헤드리스 테스트 대상)
           + project.py(sources 맵 + 출력 캔버스 w/h/fps), subtitle_axis.py, undo.py,
             session.py, extract_jobs.py, media_probe.py(포맷 판정·프록시)
backend/   api.py(pywebview js_api), events.py(Python→JS 푸시; 기존 after(0,…) 지점),
           media_server.py(로컬 HTTP Range 서버: 원본/프록시/폰트)
web/       Vite + React + TypeScript + Tailwind + shadcn/radix + zustand + lucide
           타임라인은 직접 Canvas (스냅 10px, 휠 줌 1.2x, 클릭=선택만, 드래그 6px 임계 재정렬)
           자막 WYSIWYG = HTML 오버레이 div (object-fit contain 사각형 기준 x,y 0~1, 앵커 중앙 = ASS \an5\pos)
```

### 재생 (2단계 스파이크로 검증됨)
- 런타임 규칙: `playback_plan()`이 native면 원본 그대로, remux/proxy면 `data/proxy/`에 mp4 생성 후 그걸 재생. `<video>`가 error를 내면(판정 실패) proxy로 자동 폴백.
- `<video>` + 로컬 Range 서버. 브라우저가 못 여는 포맷(avi, 일부 hevc/mkv)은 ffmpeg remux(`-c copy`) → 실패 시 NVENC 720p 프록시.
- 프레임 정확 seek(VLC보다 개선). 멀티소스 미리보기 = `<video>` 2개 A/B 더블버퍼, 클립 경계에서 스왑.

### 멀티소스 데이터 모델
- `Clip.source_id`, `sources{id: {path, video_id, fps, w, h, has_audio, proxy_path}}`, 프로젝트 캔버스(w, h, fps), `cue.source_id`.
- exporter: 소스별 `-i` + 클립별 `scale/pad/fps/setsar` 정규화 + 무음 소스 `anullsrc`.
- 저장 = **"프로젝트는 처음 연 영상"**: `data/<video_id>/info.json`에 `sources` 추가(파일 개념 안 늘림). 구버전은 로드 시 자동 마이그레이션(source_id 없으면 기본 소스).

### 화면 구성 (탭 3개 → 단일 워크스페이스, 승인됨)
상단 툴바 / 좌측 미디어 빈(불러온 영상·추출 목록·내보낸 영상) / 중앙 프리뷰+자막 오버레이 / 우측 인스펙터(선택 대상별: 클립·자막·내보내기) / 하단 타임라인(클립 트랙+자막 트랙+파형). 구간 추출·인코딩(자막 import→번인)은 패널과 작업으로 유지. **편집 자막 기능 제거 금지.**

## 단계 순서

| 단계 | 내용 | 검증 |
|---|---|---|
| 0 안전망 ✅ (2026-09-12) | core 테스트, 버그 4개 수정, app.py 도메인 로직 core 이관, Python 3.13 | CTk 앱이 그대로 동작 |
| 1 멀티소스 core ✅ (2026-09-12) | `Clip.source_id`, `Timeline.sources/primary/canvas`, `cue.source_id`, exporter `plan_inputs`+conform 필터+anullsrc, `ensure_primary_source` 자동 마이그레이션 | tests/test_export_integration.py 실제 2소스 인코딩 통과 |
| 2 재생 스파이크 ✅ GO (2026-09-12) | `backend/media_server.py`(토큰 기반 Range 서버), `core/media_probe.py`(native/remux/proxy 판정 + ffmpeg 명령), `tools/playback_spike.py` | WebView2 152: mp4·mkv·mov·webm의 h264/hevc(10-bit 포함)/vp9 전부 재생+seek 정확. avi는 remux(h264, 0초)/proxy(mpeg4, NVENC 720p 1.8s/3초분) 후 재생 |
| 3 웹 UI 이식 🚧 진행 중 | 완료: backend/session.py·api.py, main_web.py, web/ 골격(툴바·미디어·프리뷰 seek-시퀀서·캔버스 타임라인·인스펙터·단축키), 재생 불가 포맷 자동 변환. 남은 것: 자막 WYSIWYG+패널+폰트 선택창, 추출 목록/자르기, 인코딩(자막 import·번인·라이브러리), 설정/드라이브, 내보내기 진행률, 우클릭 메뉴, `<video>` error→proxy 폴백 | `main.py`(구) / `main_web.py`(신) 병행, 패리티 후 교체 |
| 4 멀티소스 UI | 미디어 빈, 드래그 삽입, A/B 프리뷰, 캔버스 설정, 파형 | 사용자 테스트 |
| 5 마무리 | 불편사항, PyInstaller + web/dist 패키징, VLC 제거, WebView2 체크 | 빌드 |

이 순서인 이유: CTk에 멀티소스를 넣으면 버려질 작업이라 UI는 한 번만 만든다. core 정리를 먼저 해야 웹 백엔드가 얇은 어댑터로 남는다. 재생 호환성이 가장 큰 리스크라 UI 대공사 전에 확인한다.

## 5단계에서 잡을 불편사항
- 자르기 후 창을 닫으면 잠깐 멈췄다 닫힘(종료 시 동기 `gsync.backup` + 해시 계산이 원인일 가능성. 웹 전환 후 백그라운드 처리) — 2026-09-12 사용자 보고, 지금은 보류.
용어 불일치(자르기/구간 추출/세그먼트/추출 목록), 저장 위치 UI 4중복, undo 단위가 저장 디바운스 200ms에 묶임, 자막 선택 중 Delete가 클립 삭제, 편집 탭 음량 조절 없음, 라이브러리→탭 로드 시 기존 세션이 경고 없이 초기화, 인코딩 탭 undo 불가.

## 원칙
- CTk 쪽에 멀티소스 기능을 넣지 않는다(버려질 작업).
- 자동 exe 빌드 금지. "빌드해줘" 할 때만.
- 새 필드 추가는 구버전 JSON 마이그레이션 동반.
- 비파괴 편집·스냅·드래그 재정렬·GPU 인코딩 원칙 유지.

## 다른 PC에서 이어서 작업하기

1. 클론 후 Python 3.13 venv:
   ```
   py -3.13 -m venv venv
   venv\Scripts\pip install -r requirements.txt
   ```
   (PyCharm은 2024.2 이상이어야 3.13 인식. 인터프리터 = `venv\Scripts\python.exe`)
2. Node 22+ 설치 후 웹 UI 빌드:
   ```
   cd web && npm install && npm run build
   ```
3. `assets/google_oauth.json`은 git에 없음 — 원래 PC에서 복사 (구글 백업 안 쓰면 없어도 됨).
4. 실행: 구 UI `python main.py` / 신 UI `python main_web.py` (개발 중엔 `web`에서 `npm run dev` 켜고 `VC_DEV=1 python main_web.py`로 핫리로드).
5. 테스트: `venv\Scripts\python -m pytest`.

### pywebview 주의 (3단계에서 겪은 것)
- `js_api` 객체의 **공개 속성은 전부 JS에 노출되며 중첩 객체를 재귀 순회**한다. 창/서버/세션 같은 것은 반드시 `_`로 시작하는 이름으로 둘 것 (안 그러면 `DefaultFont.FontFamily…` 에러 폭주 + 느려짐).
- `window.x`/`window.title` 같은 창 속성을 GUI 외 스레드에서 읽으면 교착("응답 없음"). `evaluate_js`만 사용.
- 창을 띄우는 자동 테스트는 돌리지 말 것. 백엔드는 `backend/session.py`를 헤드리스로 검증하고 실제 창은 사람이 실행.
