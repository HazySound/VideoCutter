import { useEffect, useState } from 'react'
import { AArrowDown, AArrowUp, FolderOpen, Redo2, Scissors, Undo2, X } from 'lucide-react'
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
  const { stepUiScale, setStatus, setUpdateOpen } = useStore.getState()
  const [version, setVersion] = useState('')
  const [checking, setChecking] = useState(false)
  useEffect(() => void api.appVersion().then(setVersion), [])
  const checkForUpdate = (): void => {
    if (update) return setUpdateOpen(true)
    setChecking(true)
    setStatus('새 버전이 있는지 확인하는 중입니다…')
    // a newer version opens its own dialog; anything else is told in the status line
    void api.checkForUpdate().then((message) => setStatus(message ?? '')).finally(() => setChecking(false))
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
        <Button
          label={update ? `새 버전 ${update.version}이 나왔습니다. 누르면 업데이트할 수 있습니다` : '지금 버전입니다. 누르면 새 버전이 있는지 확인합니다'}
          active={!!update}
          disabled={checking || !version}
          onClick={checkForUpdate}
        >
          <span className="tnum px-0.5 text-xs">{update ? `v${version} → ${update.version} 업데이트` : `v${version}`}</span>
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
