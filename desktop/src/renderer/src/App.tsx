import { useEffect, useState } from 'react'
import { AnimatePresence, motion } from 'motion/react'
import { Tooltip } from 'radix-ui'
import { api, onEvent, pathForFile } from './lib/api'
import { useStore } from './store'
import Notice from './components/Notice'
import UpdateDialog from './components/UpdateDialog'
import RightPanel from './components/RightPanel'
import Sidebar from './components/Sidebar'
import Stage from './components/Stage'
import Timeline from './components/Timeline'
import TitleBar from './components/TitleBar'

const isTyping = (): boolean => {
  const el = document.activeElement as HTMLElement | null
  if (!el) return false
  // a checkbox or slider that was just clicked keeps the focus, but nobody is typing in it
  if (el.tagName === 'INPUT') return !['checkbox', 'radio', 'range', 'button'].includes((el as HTMLInputElement).type)
  return el.tagName === 'TEXTAREA' || el.isContentEditable
}

/** Keyboard shortcuts for the whole window (ignored while typing in a field). */
function onKeyDown(e: KeyboardEvent): void {
  // the size of everything on screen: works anywhere, even while typing
  const scaleStep = (e.ctrlKey || e.metaKey) && ({ '=': 1, '+': 1, '-': -1, '0': 0 } as const)[e.key]
  if (scaleStep !== undefined && scaleStep !== false) {
    e.preventDefault()
    useStore.getState().stepUiScale(scaleStep)
    return
  }
  if (isTyping() || document.querySelector('[role="dialog"], [role="alertdialog"]')) return
  const s = useStore.getState()
  const ctrl = e.ctrlKey || e.metaKey
  // letters by their place on the keyboard, so they work while Korean input is on
  const key = /^Key[A-Z]$/.test(e.code) ? e.code.slice(3).toLowerCase() : e.key.toLowerCase()
  const frameMs = 1000 / (s.project?.timeline.fps || 30)
  const actions: Record<string, (() => void) | undefined> = ctrl
    ? {
        o: () => void s.openVideo(),
        w: () => void s.closeVideo(),
        z: () => void (e.shiftKey ? s.redo() : s.undo()),
        y: () => void s.redo(),
      }
    : {
        ' ': () => s.project && s.setPlaying(!s.playing),
        arrowleft: () => s.seekTo(s.playhead - s.seekStepMs),
        arrowright: () => s.seekTo(s.playhead + s.seekStepMs),
        ',': () => s.seekTo(s.playhead - frameMs),
        '.': () => s.seekTo(s.playhead + frameMs),
        s: () => s.project && void s.splitAtPlayhead(),
        '[': () => s.setMark('in'),
        ']': () => s.setMark('out'),
        i: () => s.setMark('in'),
        o: () => s.setMark('out'),
        enter: () => void s.commitMarks(),
        escape: () => s.clearMarks(),
        delete: () => void s.deleteSelected(),
        backspace: () => void s.deleteSelected(),
      }
  const action = actions[key]
  if (!action) return
  // Space on a focused checkbox would also tick it: the shortcut wins
  e.preventDefault()
  action()
}

export default function App() {
  const status = useStore((s) => s.status)
  const [dropping, setDropping] = useState(false)
  const uiScale = useStore((s) => s.settings?.uiScale ?? 1)
  // the OS window buttons don't grow with the window's contents: the title bar leaves room by this
  useEffect(() => document.documentElement.style.setProperty('--zoom', String(uiScale)), [uiScale])

  useEffect(() => {
    const { setProject, setStatus, setProgress, setDrive, setUpdate, loadSettings, loadFonts } = useStore.getState()
    void api.getProject().then(setProject)
    void loadSettings()
    void loadFonts()
    const offStatus = onEvent('status', setStatus)
    const offProgress = onEvent('progress', setProgress)
    const offProject = onEvent('project', setProject)
    void api.driveStatus().then(setDrive)
    const offDrive = onEvent('drive', setDrive)
    void api.updateOffer().then(setUpdate)
    void api.appVersion().then((version) => useStore.setState({ version }))
    const offUpdate = onEvent('update', setUpdate)
    window.addEventListener('keydown', onKeyDown)
    return () => {
      offStatus()
      offProgress()
      offProject()
      offDrive()
      offUpdate()
      window.removeEventListener('keydown', onKeyDown)
    }
  }, [])

  return (
    <Tooltip.Provider delayDuration={350}>
      <div
        className="flex h-full flex-col"
        onDragOver={(e) => {
          e.preventDefault()
          setDropping(true)
        }}
        onDragLeave={(e) => {
          // gone from the window (not just onto another part of it): relatedTarget is what the drag moved onto
          if (!(e.relatedTarget instanceof Node) || !e.currentTarget.contains(e.relatedTarget)) setDropping(false)
        }}
        onDrop={(e) => {
          e.preventDefault()
          setDropping(false)
          const file = e.dataTransfer.files[0]
          // a question on screen (e.g. the update) comes first
          if (file && !document.querySelector('[role="alertdialog"]')) void useStore.getState().openVideo(pathForFile(file))
        }}
      >
        <TitleBar />
        <div className="flex min-h-0 flex-1">
          <Sidebar />
          <Stage />
          <RightPanel />
        </div>
        <Timeline />
        <footer className="flex h-7 shrink-0 items-center border-t border-line px-4 text-xs text-ink-2">
          <AnimatePresence mode="wait">
            {status && (
              <motion.span
                key={status}
                initial={{ opacity: 0, y: 4 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }}
                transition={{ duration: 0.18 }}
                className="truncate"
              >
                {status}
              </motion.span>
            )}
          </AnimatePresence>
        </footer>
        <Notice />
        <UpdateDialog />
        <AnimatePresence>
          {dropping && (
            <motion.div
              initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}
              className="pointer-events-none fixed inset-3 z-40 grid place-items-center rounded-3xl border-2 border-dashed border-accent bg-accent-soft/80 text-xl font-bold text-accent"
            >
              여기에 놓으면 영상을 엽니다
            </motion.div>
          )}
        </AnimatePresence>
      </div>
    </Tooltip.Provider>
  )
}
