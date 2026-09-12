import { Film } from 'lucide-react'
import { useStore } from '../store'
import { formatShort } from '../lib/time'

export const SOURCE_COLORS = ['var(--color-src-a)', 'var(--color-src-b)', 'var(--color-src-c)', 'var(--color-src-d)']

export function sourceColor(index: number): string {
  return SOURCE_COLORS[index % SOURCE_COLORS.length]
}

function baseName(p: string): string {
  return p.split(/[\\/]/).pop() ?? p
}

export default function MediaBin() {
  const { project, openVideo } = useStore()
  return (
    <aside className="flex w-64 shrink-0 flex-col border-r border-line bg-panel">
      <div className="flex h-9 items-center px-3 text-ink-2">불러온 영상</div>
      {project.sources.length === 0 ? (
        <button
          onClick={openVideo}
          className="mx-3 mt-1 flex flex-col items-center gap-2 rounded-md border border-dashed border-line px-3 py-8 text-ink-2 hover:border-ink-3 hover:text-ink"
        >
          <Film size={22} strokeWidth={1.5} />
          <span>영상을 열면 여기에 나타납니다</span>
        </button>
      ) : (
        <ul className="px-2">
          {project.sources.map((s, i) => (
            <li key={s.id} className="flex items-center gap-2.5 rounded-md px-2 py-2 hover:bg-raised">
              <span className="h-8 w-1 shrink-0 rounded-sm" style={{ background: sourceColor(i) }} />
              <div className="min-w-0 flex-1">
                <div className="truncate" title={s.path}>{baseName(s.path)}</div>
                <div className="tnum text-ink-2">
                  {formatShort(s.duration_ms)} · {s.width}×{s.height} · {Math.round(s.fps * 100) / 100}fps
                </div>
              </div>
            </li>
          ))}
        </ul>
      )}
    </aside>
  )
}
