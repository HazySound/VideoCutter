import { useRef, useState } from 'react'
import { PANEL_WIDTH, PANEL_WIDTH_MAX, PANEL_WIDTH_MIN } from '../../../shared/api'
import { useStore } from '../store'
import ExportPanel from './ExportPanel'
import SubtitlePanel from './SubtitlePanel'

/** The right-hand panel: subtitles or the extract list. It switches by itself to whichever was just added to. */
export default function RightPanel() {
  const project = useStore((s) => s.project)
  const tab = useStore((s) => s.rightTab)
  const saved = useStore((s) => s.settings?.panelWidth ?? PANEL_WIDTH)
  /** the width while its edge is being dragged (rem) */
  const [dragged, setDragged] = useState<number | null>(null)
  const grip = useRef<{ x: number; width: number } | null>(null)
  const { setRightTab, updateSettings } = useStore.getState()
  if (!project) return null
  const width = dragged ?? saved

  const tabs = [
    { id: 'subs', label: '자막', count: project.subtitles.cues.length },
    { id: 'extract', label: '추출 목록', count: project.segments.length },
  ] as const
  return (
    <aside className="relative flex shrink-0 flex-col border-l border-line bg-paper" style={{ width: `${width}rem` }}>
      <div
        role="separator"
        aria-orientation="vertical"
        title="끌어서 너비 조절 (두 번 누르면 처음 너비로)"
        className="absolute -left-1 top-0 z-10 h-full w-2 cursor-col-resize transition-colors hover:bg-accent/30"
        onPointerDown={(e) => {
          e.currentTarget.setPointerCapture(e.pointerId)
          grip.current = { x: e.clientX, width }
        }}
        onPointerMove={(e) => {
          if (!grip.current) return
          const rem = parseFloat(getComputedStyle(document.documentElement).fontSize)
          const next = grip.current.width + (grip.current.x - e.clientX) / rem
          setDragged(Math.min(PANEL_WIDTH_MAX, Math.max(PANEL_WIDTH_MIN, next)))
        }}
        onPointerUp={() => {
          grip.current = null
          if (dragged !== null) void updateSettings({ panelWidth: Math.round(dragged * 10) / 10 }).then(() => setDragged(null))
        }}
        onDoubleClick={() => void updateSettings({ panelWidth: PANEL_WIDTH })}
      />
      <div role="tablist" aria-label="오른쪽 패널" className="mx-2 mt-2 flex rounded-xl bg-raised p-0.5">
        {tabs.map((t) => (
          <button
            key={t.id}
            type="button"
            role="tab"
            aria-selected={tab === t.id}
            onClick={() => setRightTab(t.id)}
            className={`h-8 flex-1 rounded-[10px] transition-colors ${tab === t.id ? 'bg-paper font-bold shadow-soft' : 'text-ink-2 hover:text-ink'}`}
          >
            {t.label} <span className="tnum text-ink-3">{t.count}</span>
          </button>
        ))}
      </div>
      {tab === 'subs' ? <SubtitlePanel /> : <ExportPanel />}
    </aside>
  )
}
