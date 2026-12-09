import { motion } from 'motion/react'
import { Film } from 'lucide-react'
import { clipDuration, clipStart, primarySource, sourceKey, totalDuration, type Timeline } from '../../../core/timeline'
import { formatShort } from '../../../core/time'
import { useStore } from '../store'
import BigButton from './BigButton'
import HistoryButtons from './HistoryButtons'

/** Clip tint per source video (CSS variable names), in the order sources were added. */
export const SOURCE_COLORS = ['--color-src-a', '--color-src-b', '--color-src-c', '--color-src-d']

export function sourceColor(tl: Timeline, sourceId: string): string {
  const i = Math.max(0, tl.sources.findIndex((s) => s.id === sourceKey(tl, sourceId)))
  return SOURCE_COLORS[i % SOURCE_COLORS.length]
}

/**
 * Left panel: the edit — its clips in playback order (click one to select it and
 * jump there) and the button that saves the whole edit as one video.
 */
export default function Sidebar() {
  const project = useStore((s) => s.project)
  const selectedClip = useStore((s) => s.selectedClip)
  const exporting = useStore((s) => s.progress !== null)
  const volume = useStore((s) => s.volume)
  const { selectClip, seekTo, setPlaying, exportTimeline } = useStore.getState()
  if (!project) return null

  const tl = project.timeline
  const original = primarySource(tl)?.duration_ms ?? 0
  const edited = totalDuration(tl.clips)
  /** what this export adds to the picture and sound (chosen in the right panel) */
  const extras = [
    project.subtitles.cues.length > 0 && '직접 쓴 자막',
    project.fileSubtitlesOn && project.fileSubtitles.cues.length > 0 && '파일 자막',
    volume > 1 && `음량 ${volume.toFixed(1)}배`,
  ].filter((x): x is string => !!x)

  return (
    <aside className="flex w-64 shrink-0 flex-col border-r border-line bg-paper">
      <div className="flex items-center justify-between py-1.5 pl-4 pr-2">
        <h2 className="font-bold">클립 {tl.clips.length}개</h2>
        <HistoryButtons kind="timeline" canReset={tl.clips.length > 1 || edited !== original} />
      </div>
      <ol className="min-h-0 flex-1 space-y-1 overflow-y-auto px-2 pb-2">
        {tl.clips.map((c, i) => {
          const selected = c.id === selectedClip
          return (
            <motion.li key={c.id} layout transition={{ duration: 0.22, ease: [0.22, 1, 0.36, 1] }}>
              <button
                type="button"
                onClick={() => {
                  setPlaying(false)
                  selectClip(c.id)
                  seekTo(clipStart(tl.clips, i))
                }}
                className={`flex w-full items-center gap-3 rounded-lg px-2 py-2 text-left transition-colors
                  ${selected ? 'bg-accent-soft' : 'hover:bg-raised'}`}
              >
                <span
                  className="tnum grid h-7 w-7 shrink-0 place-items-center rounded-md text-xs font-bold"
                  style={{ background: `var(${sourceColor(tl, c.source_id)})` }}
                >
                  {i + 1}
                </span>
                <span className="tnum min-w-0 flex-1 truncate">
                  {formatShort(c.src_in_ms)} – {formatShort(c.src_out_ms)}
                </span>
                <span className="tnum text-ink-3">{formatShort(clipDuration(c))}</span>
              </button>
            </motion.li>
          )
        })}
      </ol>
      <dl className="tnum grid grid-cols-2 gap-y-1 border-t border-line px-4 py-3 text-ink-2">
        <dt>원본 길이</dt>
        <dd className="text-right">{formatShort(original)}</dd>
        <dt>편집 후 길이</dt>
        <dd className="text-right font-bold text-ink">{formatShort(edited)}</dd>
      </dl>
      <div className="px-4 pb-3">
        <BigButton
          primary
          hint="위 클립들을 순서대로 이어 붙여 영상 파일 하나로 저장합니다"
          disabled={exporting}
          onClick={() => void exportTimeline()}
        >
          <Film size={16} />
          편집한 영상 내보내기
        </BigButton>
        {extras.length > 0 && <p className="mt-1 text-xs text-ink-3">함께 들어감: {extras.join(', ')}</p>}
      </div>
    </aside>
  )
}
