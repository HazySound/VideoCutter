import { useEffect } from 'react'
import { api, on, type Project } from './lib/api'
import { useStore } from './store'
import Toolbar from './components/Toolbar'
import MediaBin from './components/MediaBin'
import Preview from './components/Preview'
import Inspector from './components/Inspector'
import Timeline from './components/Timeline'

const SEEK_STEP_MS = 5000

function isTyping(): boolean {
  const el = document.activeElement
  return !!el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || (el as HTMLElement).isContentEditable)
}

export default function App() {
  const { setProject, setStatus, status } = useStore()

  // Initial state + Python-pushed events.
  useEffect(() => {
    api.get_project().then(setProject)
    const offStatus = on('status', (p) => setStatus((p as { text: string }).text ?? ''))
    const offProject = on('project', (p) => setProject(p as Project))
    ;(window as unknown as { __vcStore: typeof useStore }).__vcStore = useStore  // smoke-test hook
    return () => { offStatus(); offProject() }
  }, [setProject, setStatus])

  // Keyboard: Space play/pause, ←/→ ±5s, ,/. one frame, S split, Delete, Ctrl+Z/Y.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (isTyping()) return
      const s = useStore.getState()
      const frame = 1000 / (s.project.fps || 30)
      if (e.key === ' ') { e.preventDefault(); if (s.project.loaded) s.setPlaying(!s.playing) }
      else if (e.key === 'ArrowLeft') { e.preventDefault(); s.seekTo(s.playhead - SEEK_STEP_MS) }
      else if (e.key === 'ArrowRight') { e.preventDefault(); s.seekTo(s.playhead + SEEK_STEP_MS) }
      else if (e.key === ',') { s.seekTo(s.playhead - frame) }
      else if (e.key === '.') { s.seekTo(s.playhead + frame) }
      else if (e.key === 's' || e.key === 'S') { if (s.project.loaded) void s.splitAtPlayhead() }
      else if (e.key === 'Delete' || e.key === 'Backspace') { void s.deleteSelected() }
      else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault(); if (e.shiftKey) void s.redo(); else void s.undo()
      }
      else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') { e.preventDefault(); void s.redo() }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  return (
    <div className="flex h-full flex-col">
      <Toolbar />
      <div className="flex min-h-0 flex-1">
        <MediaBin />
        <Preview />
        <Inspector />
      </div>
      <Timeline />
      <footer className="flex h-6 items-center border-t border-line bg-panel px-3 text-ink-2">
        <span className="truncate">{status}</span>
      </footer>
    </div>
  )
}
