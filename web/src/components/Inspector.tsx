import { Scissors, Trash2 } from 'lucide-react'
import { useStore } from '../store'
import { clipDuration, clipStart, formatMs } from '../lib/time'
import { sourceColor } from './MediaBin'

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-baseline justify-between gap-3 py-1">
      <span className="text-ink-2">{label}</span>
      <span className="tnum">{value}</span>
    </div>
  )
}

export default function Inspector() {
  const { project, selectedClip, splitAtPlayhead, deleteSelected, busy } = useStore()
  const idx = project.clips.findIndex((c) => c.id === selectedClip)
  const clip = idx >= 0 ? project.clips[idx] : null
  const srcIdx = clip ? project.sources.findIndex((s) => s.id === clip.source_id) : -1

  return (
    <aside className="flex w-72 shrink-0 flex-col border-l border-line bg-panel">
      <div className="flex h-9 items-center px-3 text-ink-2">{clip ? `클립 ${idx + 1}` : '선택 없음'}</div>
      <div className="px-3">
        {!project.loaded ? (
          <p className="text-ink-2">영상을 열면 타임라인에서 클립을 선택할 수 있습니다.</p>
        ) : !clip ? (
          <p className="text-ink-2">타임라인의 클립을 클릭하면 여기에 정보가 보입니다.</p>
        ) : (
          <>
            <div className="mb-2 flex items-center gap-2">
              <span className="h-3 w-3 rounded-sm" style={{ background: sourceColor(Math.max(0, srcIdx)) }} />
              <span className="truncate">{project.sources[srcIdx]?.path.split(/[\\/]/).pop()}</span>
            </div>
            <Row label="타임라인 위치" value={formatMs(clipStart(project.clips, idx))} />
            <Row label="원본 시작" value={formatMs(clip.src_in_ms)} />
            <Row label="원본 끝" value={formatMs(clip.src_out_ms)} />
            <Row label="길이" value={formatMs(clipDuration(clip))} />
            <div className="mt-3 flex gap-2">
              <button
                onClick={splitAtPlayhead}
                disabled={busy}
                className="flex h-8 flex-1 items-center justify-center gap-1.5 rounded-md bg-raised hover:bg-line disabled:opacity-50"
              >
                <Scissors size={14} strokeWidth={1.75} /> 여기서 자르기
              </button>
              <button
                onClick={deleteSelected}
                disabled={busy || project.clips.length <= 1}
                title="Delete"
                className="flex h-8 items-center justify-center gap-1.5 rounded-md bg-raised px-3 text-danger hover:bg-line disabled:opacity-50"
              >
                <Trash2 size={14} strokeWidth={1.75} />
              </button>
            </div>
          </>
        )}
      </div>
    </aside>
  )
}
