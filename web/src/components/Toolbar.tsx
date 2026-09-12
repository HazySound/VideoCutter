import { FolderOpen, Magnet, Redo2, Settings, Undo2 } from 'lucide-react'
import { useStore } from '../store'

function IconButton({ title, onClick, disabled, active, children }: {
  title: string; onClick?: () => void; disabled?: boolean; active?: boolean; children: React.ReactNode
}) {
  return (
    <button
      title={title}
      aria-label={title}
      aria-pressed={active}
      onClick={onClick}
      disabled={disabled}
      className={`grid h-8 w-8 place-items-center rounded-md transition-colors
        ${active ? 'bg-accent text-accent-ink' : 'text-ink-2 hover:bg-raised hover:text-ink'}
        disabled:opacity-35 disabled:hover:bg-transparent`}
    >
      {children}
    </button>
  )
}

export default function Toolbar() {
  const { project, snap, toggleSnap, undo, redo, openVideo, busy } = useStore()
  return (
    <header className="flex h-11 items-center gap-2 border-b border-line bg-panel px-3">
      <span className="mr-2 font-bold tracking-tight">VideoCutter</span>
      <button
        onClick={openVideo}
        disabled={busy}
        className="flex h-8 items-center gap-1.5 rounded-md bg-raised px-3 text-ink hover:bg-line disabled:opacity-50"
      >
        <FolderOpen size={15} strokeWidth={1.75} />
        영상 열기
      </button>
      <div className="mx-2 h-5 w-px bg-line" />
      <IconButton title="실행 취소 (Ctrl+Z)" onClick={undo} disabled={!project.can_undo || busy}>
        <Undo2 size={16} strokeWidth={1.75} />
      </IconButton>
      <IconButton title="다시 실행 (Ctrl+Y)" onClick={redo} disabled={!project.can_redo || busy}>
        <Redo2 size={16} strokeWidth={1.75} />
      </IconButton>
      <div className="mx-2 h-5 w-px bg-line" />
      <IconButton title={snap ? '스냅 켜짐' : '스냅 꺼짐'} onClick={toggleSnap} active={snap}>
        <Magnet size={16} strokeWidth={1.75} />
      </IconButton>
      <div className="flex-1" />
      <IconButton title="설정" disabled>
        <Settings size={16} strokeWidth={1.75} />
      </IconButton>
    </header>
  )
}
