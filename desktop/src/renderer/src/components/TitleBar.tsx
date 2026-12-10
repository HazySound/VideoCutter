import { useEffect, useState } from 'react'
import { AArrowDown, AArrowUp, Download, FolderOpen, Redo2, Scissors, Undo2, X } from 'lucide-react'
import { UI_SCALE_MAX, UI_SCALE_MIN } from '../../../shared/api'
import { api } from '../lib/api'
import { useStore } from '../store'
import Button from './Button'
import DriveButton from './DriveButton'

const fileName = (path: string): string => path.split(/[\\/]/).pop() ?? path

/** Top strip: doubles as the window's drag handle. Window buttons are drawn by the OS on the right. */
export default function TitleBar() {
  const project = useStore((s) => s.project)
  const openVideo = useStore((s) => s.openVideo)
  const undo = useStore((s) => s.undo)
  const redo = useStore((s) => s.redo)
  const closeVideo = useStore((s) => s.closeVideo)
  const exporting = useStore((s) => s.progress !== null)
  const update = useStore((s) => s.update)
  const scale = useStore((s) => s.settings?.uiScale ?? 1)
  const { stepUiScale, setStatus } = useStore.getState()
  const [version, setVersion] = useState('')
  const [checking, setChecking] = useState(false)
  useEffect(() => void api.appVersion().then(setVersion), [])
  const checkForUpdate = (): void => {
    setChecking(true)
    setStatus('새 버전이 있는지 확인하는 중입니다…')
    void api.checkForUpdate().then(setStatus).finally(() => setChecking(false))
  }

  return (
    <header className="drag flex h-11 shrink-0 items-center gap-1 border-b border-line pl-3 pr-[calc(150px/var(--zoom,1))]">
      <div className="flex items-center gap-2 font-bold">
        <span className="grid h-6 w-6 place-items-center rounded-md bg-accent text-white">
          <Scissors size={14} />
        </span>
        VideoCutter
      </div>
      <span className="mr-2">
        <Button label="지금 버전입니다. 누르면 새 버전이 있는지 확인합니다" disabled={checking || !version} onClick={checkForUpdate}>
          <span className="tnum text-xs text-ink-2">v{version}</span>
        </Button>
      </span>
      <Button label="영상 열기" shortcut="Ctrl+O" disabled={exporting} onClick={() => void openVideo()}>
        <FolderOpen size={16} />
        <span className="pr-1">열기</span>
      </Button>
      <span className="mx-1 h-4 w-px bg-line" />
      <Button label="되돌리기" shortcut="Ctrl+Z" onClick={() => void undo()} disabled={!project?.canUndo}>
        <Undo2 size={16} />
      </Button>
      <Button label="다시 실행" shortcut="Ctrl+Y" onClick={() => void redo()} disabled={!project?.canRedo}>
        <Redo2 size={16} />
      </Button>
      {project && (
        <div className="ml-3 flex min-w-0 items-center gap-0.5 rounded-lg bg-raised py-0.5 pl-3 pr-0.5">
          <span className="min-w-0 truncate text-ink-2" title={project.videoPath}>
            {fileName(project.videoPath)}
          </span>
          <Button label="영상 닫기" shortcut="Ctrl+W" disabled={exporting} onClick={() => void closeVideo()}>
            <X size={15} />
          </Button>
        </div>
      )}
      <div className="ml-auto flex shrink-0 items-center pl-2">
        {update && (
          <span className="mr-2">
            <Button
              variant="primary"
              label={exporting
                ? '내보내기가 끝나면 설치할 수 있습니다'
                : `새 버전(${update})이 준비됐습니다. 누르면 프로그램이 잠깐 꺼졌다가 새 버전으로 다시 켜집니다. 누르지 않아도 프로그램을 끌 때 설치됩니다.`}
              disabled={exporting}
              onClick={() => void api.restartToUpdate()}
            >
              <Download size={15} />
              <span className="pr-1 text-xs">새 버전 설치</span>
            </Button>
          </span>
        )}
        <DriveButton />
        <span className="mx-1 h-4 w-px bg-line" />
        <Button label="화면 글씨 작게" shortcut="Ctrl+-" disabled={scale <= UI_SCALE_MIN} onClick={() => stepUiScale(-1)}>
          <AArrowDown size={17} />
        </Button>
        <Button label="화면 글씨 크기를 처음대로 (100%)" shortcut="Ctrl+0" disabled={scale === 1} onClick={() => stepUiScale(0)}>
          <span className="tnum text-xs">{Math.round(scale * 100)}%</span>
        </Button>
        <Button label="화면 글씨 크게" shortcut="Ctrl+=" disabled={scale >= UI_SCALE_MAX} onClick={() => stepUiScale(1)}>
          <AArrowUp size={17} />
        </Button>
      </div>
    </header>
  )
}
