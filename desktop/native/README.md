# mpv 엔진 (미리보기용)

크로미움이 재생하지 못하는 영상(옛 avi, wmv, mpg 등)을 변환 없이 미리 보려고 mpv 를 붙인다.
`mpv-addon/` 은 mpv 를 Node 에서 쓰게 해 주는 작은 C++ 모듈이고, mpv 자체(`libmpv/`)는 저장소에 넣지 않는다.
모듈이 빌드돼 있지 않으면 프로그램은 예전처럼 미리보기용 변환으로 동작한다.

## 준비 (한 번)

1. Visual Studio Build Tools 의 "C++를 사용한 데스크톱 개발" 설치.
2. https://github.com/shinchiro/mpv-winbuild-cmake/releases 에서 `mpv-dev-x86_64-<날짜>.7z` (`v3` 아닌 것)를 받아 풀고 이렇게 놓는다.

   ```
   native/libmpv/include/mpv/*.h
   native/libmpv/bin/libmpv-2.dll
   ```
3. "x64 Native Tools Command Prompt" 에서 링크용 라이브러리를 만든다.

   ```
   powershell -ExecutionPolicy Bypass -File native\create-libmpv-import-lib.ps1 -DllPath native\libmpv\bin\libmpv-2.dll -OutputPath native\libmpv\lib\mpv.lib
   ```
4. `npm run build:mpv`

mpv 를 새 버전으로 바꿀 때는 2~4 를 다시 한다.
