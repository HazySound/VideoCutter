import { useState } from 'react'
import { AnimatePresence, motion } from 'motion/react'
import { Switch } from 'radix-ui'
import { FolderOpen, Pencil, Scissors, X } from 'lucide-react'
import { sourceRangeOnTimeline } from '../../../core/extractPlan'
import type { Segment } from '../../../core/segments'
import { formatShort } from '../../../core/time'
import { api } from '../lib/api'
import { useStore } from '../store'
import BigButton from './BigButton'
import Button from './Button'
import HistoryButtons from './HistoryButtons'
import { Slider } from './SubtitlePanel'

/** Right panel, "추출 목록" tab: ranges to save as separate files, and where they are saved. */
export default function ExportPanel() {
  const project = useStore((s) => s.project)
  const progress = useStore((s) => s.progress)
  const unchecked = useStore((s) => s.unchecked)
  const editingSegment = useStore((s) => s.editingSegment)
  const addedSegment = useStore((s) => s.addedSegment)
  if (!project) return null

  const chosen = project.segments.filter((s) => !unchecked.includes(s.id)).length
  const total = project.segments.length
  const { exportSegments, setAllSegmentsChecked, clearMarks } = useStore.getState()

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex items-center gap-2 py-1 pl-4 pr-2">
        <h2 className="mr-auto font-bold">추출 목록 ({total}개)</h2>
        {total > 0 && (
          <label className="flex cursor-pointer items-center gap-1.5 text-ink-2">
            <input
              type="checkbox"
              checked={chosen === total}
              disabled={!!progress}
              onChange={(e) => setAllSegmentsChecked(e.target.checked)}
              className="h-4 w-4 accent-accent"
            />
            전체 선택
          </label>
        )}
        <HistoryButtons kind="segments" canReset={total > 0} />
      </div>
      {/* clicking the empty part of the list lets go of the entry being adjusted */}
      <ol
        className="min-h-0 flex-1 space-y-1 overflow-y-auto px-2 pb-2"
        onClick={(e) => { if (e.target === e.currentTarget && editingSegment) clearMarks() }}
      >
        {project.segments.length === 0 && (
          <li className="px-2 py-6 text-center leading-relaxed text-ink-3">
            따로 저장할 구간을 여기에 모읍니다.
            <br />
            타임라인 위의 <b className="text-ink-2">시작</b>, <b className="text-ink-2">끝</b> 버튼으로
            <br />
            구간을 정한 뒤 <b className="text-ink-2">목록에 추가</b>를 누르세요.
          </li>
        )}
        <AnimatePresence initial={false}>
          {project.segments.map((seg) => (
            <motion.li
              key={seg.id}
              layout
              className={seg.id === addedSegment ? 'just-added rounded-lg' : undefined}
              initial={{ opacity: 0, y: -6 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, height: 0 }}
              transition={{ duration: 0.2, ease: [0.22, 1, 0.36, 1] }}
            >
              <SegmentRow
                seg={seg}
                selected={seg.id === editingSegment}
                checked={!unchecked.includes(seg.id)}
                disabled={!!progress}
              />
            </motion.li>
          ))}
        </AnimatePresence>
      </ol>

      <div className="space-y-3 border-t border-line px-4 py-3">
        <OutputSettings />
        <BigButton
          primary
          hint="선택한 구간을 각각 따로 파일로 저장합니다"
          disabled={chosen === 0 || !!progress}
          onClick={() => void exportSegments()}
        >
          <Scissors size={16} />
          구간 추출{chosen > 0 && ` (${chosen}개)`}
        </BigButton>
      </div>
    </div>
  )
}

function SegmentRow({ seg, selected, checked, disabled }: { seg: Segment; selected: boolean; checked: boolean; disabled: boolean }) {
  const tl = useStore((s) => s.project!.timeline)
  const thumbnail = useStore((s) => s.project!.thumbnails[seg.id])
  const cuts = useStore((s) => s.project!.cutCounts[seg.id] ?? 0)
  const { selectSegment, toggleSegment, removeSegment, renameSegment } = useStore.getState()
  /** null = not renaming; otherwise the text being typed */
  const [draft, setDraft] = useState<string | null>(null)

  const at = sourceRangeOnTimeline(tl, seg.start_ms, seg.end_ms)
  const commitRename = (): void => {
    if (draft !== null && draft.trim() && draft.trim() !== seg.title) void renameSegment(seg.id, draft)
    setDraft(null)
  }

  return (
    <div
      role="button"
      tabIndex={0}
      onClick={() => selectSegment(seg.id)}
      onKeyDown={(e) => { if (e.key === 'Enter' && draft === null) selectSegment(seg.id) }}
      className={`group flex items-center gap-2 rounded-lg p-1.5 transition-colors ${selected ? 'bg-accent-soft' : 'hover:bg-raised'}`}
    >
      <input
        type="checkbox"
        aria-label={`${seg.title} 내보내기에 포함`}
        checked={checked}
        disabled={disabled}
        onClick={(e) => e.stopPropagation()}
        onChange={() => toggleSegment(seg.id)}
        className="h-4 w-4 shrink-0 accent-accent"
      />
      <div className="grid h-[2.8125rem] w-20 shrink-0 place-items-center overflow-hidden rounded-md bg-raised">
        {thumbnail && <img src={thumbnail} alt="" draggable={false} className="h-full w-full object-cover" />}
      </div>
      <div className="min-w-0 flex-1">
        {draft === null ? (
          <div className="flex items-center gap-1">
            <span className="truncate font-bold">{seg.title}</span>
            {cuts > 0 && (
              <span className="tnum shrink-0 rounded bg-raised px-1 text-xs text-ink-2" title={`이 구간을 ${cuts}번 내보냈습니다`}>
                ✂ {cuts}회
              </span>
            )}
          </div>
        ) : (
          <input
            autoFocus
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onClick={(e) => e.stopPropagation()}
            onBlur={commitRename}
            onKeyDown={(e) => {
              e.stopPropagation()
              if (e.key === 'Enter') commitRename()
              if (e.key === 'Escape') setDraft(null)
            }}
            className="w-full rounded border border-accent bg-white px-1 font-bold outline-none"
          />
        )}
        <div className="tnum truncate text-xs text-ink-2">
          {at ? `${formatShort(at.start)} – ${formatShort(at.end)}` : '편집에서 삭제된 부분'}
          <span className="text-ink-3"> ({formatShort(seg.duration_ms)})</span>
        </div>
      </div>
      <div className="flex shrink-0 opacity-0 transition-opacity group-focus-within:opacity-100 group-hover:opacity-100" onClick={(e) => e.stopPropagation()}>
        <Button label="이름 바꾸기" disabled={disabled} onClick={() => setDraft(seg.title)}>
          <Pencil size={14} />
        </Button>
        <Button label="목록에서 빼기" variant="danger" disabled={disabled} onClick={() => void removeSegment(seg.id)}>
          <X size={15} />
        </Button>
      </div>
    </div>
  )
}

/** Where exports are saved, and what goes into them (subtitles, a volume boost). */
function OutputSettings() {
  const settings = useStore((s) => s.settings)
  const videoPath = useStore((s) => s.project!.videoPath)
  const hasSubtitles = useStore((s) => s.project!.subtitles.cues.length > 0)
  const withSubtitles = useStore((s) => s.withSubtitles)
  const hasFileSubtitles = useStore((s) => s.project!.fileSubtitles.cues.length > 0)
  const fileSubtitlesOn = useStore((s) => s.project!.fileSubtitlesOn)
  const volume = useStore((s) => s.volume)
  const { updateSettings, chooseOutputDir, setWithSubtitles, setFileSubtitlesOn, setVolume } = useStore.getState()
  if (!settings) return null
  const folder = settings.saveToSource ? videoPath.replace(/[\\/][^\\/]*$/, '') : settings.outputDir

  return (
    <div className="space-y-2">
      <div className="flex items-center gap-1">
        <div className="min-w-0 flex-1">
          <div className="text-xs text-ink-3">저장 위치</div>
          <div className="truncate" title={folder}>{folder}</div>
        </div>
        <Button label="저장 폴더 바꾸기" disabled={settings.saveToSource} onClick={() => void chooseOutputDir()}>
          <span className="px-1">변경</span>
        </Button>
        <Button label="저장 폴더 열기" onClick={() => void api.openOutputDir()}>
          <FolderOpen size={16} />
        </Button>
      </div>
      <Toggle
        label="원본 영상과 같은 폴더에 저장"
        checked={settings.saveToSource}
        onChange={(on) => void updateSettings({ saveToSource: on })}
      />
      <Toggle
        label="정확하게 자르기"
        hint={settings.preciseCut
          ? '지정한 시간에 정확히 맞춰 자릅니다.'
          : '더 빠르지만 시작 부분이 몇 초 앞에서 시작될 수 있습니다.'}
        checked={settings.preciseCut}
        onChange={(on) => void updateSettings({ preciseCut: on })}
      />
      {hasSubtitles && (
        <Toggle
          label="직접 쓴 자막 입히기"
          hint={withSubtitles
            ? '자막 탭에서 쓴 자막을 화면에 입혀서 추출합니다.'
            : '직접 쓴 자막 없이 추출합니다.'}
          checked={withSubtitles}
          onChange={setWithSubtitles}
        />
      )}
      {hasFileSubtitles && (
        <Toggle
          label="파일 자막 입히기"
          hint={fileSubtitlesOn
            ? '불러온 자막 파일을 화면에 입힙니다. 미리보기에 보이는 그대로입니다.'
            : '파일 자막 없이 내보냅니다. 미리보기에서도 숨겨집니다.'}
          checked={fileSubtitlesOn}
          onChange={(on) => void setFileSubtitlesOn(on)}
        />
      )}
      <div>
        <div className="flex items-center gap-2">
          <span className="shrink-0">음량 증폭</span>
          <Slider label="음량 증폭" min={1} max={4} step={0.1} value={volume} format={(v) => `${v.toFixed(1)}배`} onLive={setVolume} onCommit={setVolume} />
        </div>
        <p className="text-xs text-ink-3">
          {volume > 1 ? `소리를 ${volume.toFixed(1)}배 키워서 내보냅니다.` : '1.0배는 원본 소리 그대로입니다.'}
        </p>
      </div>
    </div>
  )
}

export function Toggle({ label, hint, checked, onChange }: { label: string; hint?: string; checked: boolean; onChange: (on: boolean) => void }) {
  return (
    <label className="flex cursor-pointer items-start gap-2">
      <Switch.Root
        checked={checked}
        onCheckedChange={onChange}
        className="mt-0.5 h-5 w-9 shrink-0 rounded-full bg-line transition-colors data-[state=checked]:bg-accent"
      >
        <Switch.Thumb className="block h-4 w-4 translate-x-0.5 rounded-full bg-white shadow-soft transition-transform data-[state=checked]:translate-x-[18px]" />
      </Switch.Root>
      <span>
        {label}
        {hint && <span className="block text-xs text-ink-3">{hint}</span>}
      </span>
    </label>
  )
}
