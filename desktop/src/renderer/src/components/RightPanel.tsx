import { useStore } from '../store'
import ExportPanel from './ExportPanel'
import SubtitlePanel from './SubtitlePanel'

/** The right-hand panel: subtitles or the extract list. It switches by itself to whichever was just added to. */
export default function RightPanel() {
  const project = useStore((s) => s.project)
  const tab = useStore((s) => s.rightTab)
  const { setRightTab } = useStore.getState()
  if (!project) return null

  const tabs = [
    { id: 'subs', label: '자막', count: project.subtitles.cues.length },
    { id: 'extract', label: '추출 목록', count: project.segments.length },
  ] as const
  return (
    <aside className="flex w-[23rem] shrink-0 flex-col border-l border-line bg-paper">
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
