import { useEffect, useMemo, useRef, useState } from 'react'
import { Bold, ChevronLeft, ChevronRight, FileDown, FileUp, Plus, X } from 'lucide-react'
import {
  baseFor, charStyles, clearRange, MAX_FONT_SIZE, MIN_FONT_SIZE, retext, styleRange,
  type Cue, type SubtitleStyle, type TextSpan, type TextStyle,
} from '../../../core/subtitle'
import { cueDisplayRange, cueRows, type CueRow } from '../../../core/subtitleAxis'
import { formatShort } from '../../../core/time'
import { useStore } from '../store'
import BigButton from './BigButton'
import Button from './Button'
import { Toggle } from './ExportPanel'
import FontPicker from './FontPicker'
import { TimeField } from './Timeline'

/** how long typing must pause before the text is saved */
const TEXT_SAVE_MS = 250

/** Right panel, "자막" tab: the subtitle file (if any), the list of hand-made subtitles, and the editor for the selected one. */
export default function SubtitlePanel() {
  const tl = useStore((s) => s.project!.timeline)
  const track = useStore((s) => s.project!.subtitles)
  const selectedCue = useStore((s) => s.selectedCue)
  const { addCue, saveSubtitleFile } = useStore.getState()
  const rows = useMemo(() => cueRows(track, tl), [track, tl])
  const cue = track.cues.find((c) => c.id === selectedCue)

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <FileSubtitles />
      <div className="px-3 pt-2">
        <BigButton hint="지금 재생 위치에서 시작하는 자막을 만듭니다" onClick={() => void addCue()}>
          <Plus size={16} />
          지금 위치에 자막 추가
        </BigButton>
      </div>
      <div className="flex items-center py-1 pl-4 pr-2">
        <h2 className="mr-auto font-bold">자막 목록 ({track.cues.length}개)</h2>
        <Button label="자막 파일(.ass)로 저장" disabled={track.cues.length === 0} onClick={() => void saveSubtitleFile()}>
          <FileDown size={15} />
          <span className="pr-1 text-xs">파일로 저장</span>
        </Button>
      </div>
      <ol className="min-h-16 flex-1 space-y-0.5 overflow-y-auto px-2 pb-2">
        {rows.length === 0 && (
          <li className="px-2 py-5 text-center leading-relaxed text-ink-3">
            자막이 없습니다.
            <br />
            자막을 넣을 곳에 재생 위치를 두고
            <br />
            <b className="text-ink-2">지금 위치에 자막 추가</b>를 누르세요.
          </li>
        )}
        {rows.map((row) => <Row key={row.key} row={row} selected={row.cue.id === selectedCue} />)}
      </ol>
      <div className="max-h-[66%] shrink-0 overflow-y-auto border-t border-line px-3 py-2">
        {cue ? <CueEditor key={cue.id} cue={cue} /> : (
          <p className="py-3 text-center leading-relaxed text-ink-3">
            자막을 추가하거나 목록에서 고르면
            <br />
            여기서 글자와 모양을 바꿀 수 있습니다.
          </p>
        )}
      </div>
    </div>
  )
}

/**
 * The subtitles read from a file: a layer of their own, kept apart from the
 * list below. One switch shows / hides them (preview and exports alike), one
 * look is shared by all of them, and another file replaces them.
 */
function FileSubtitles() {
  const track = useStore((s) => s.project!.fileSubtitles)
  const on = useStore((s) => s.project!.fileSubtitlesOn)
  const name = useStore((s) => s.project!.fileSubtitleName)
  const draft = useStore((s) => s.fileDraft)
  const { importSubtitleFile, setFileDraft, setFileStyle, setFileSubtitlesOn } = useStore.getState()
  const [styling, setStyling] = useState(false)
  const [pickingFont, setPickingFont] = useState(false)
  const count = track.cues.length
  const saved = track.style
  const style: SubtitleStyle = draft ? { ...saved, ...draft } : saved

  if (count === 0) {
    return (
      <div className="flex items-center gap-1 px-3 pt-2 text-ink-2">
        <span className="mr-auto text-xs">자막 파일(.srt .smi .ass)이 있으면</span>
        <Button label="자막 파일을 골라 이 영상에 얹습니다. 직접 쓴 자막과는 따로 관리됩니다" onClick={() => void importSubtitleFile()}>
          <FileUp size={15} />
          <span className="pr-1 text-xs">자막 파일 불러오기</span>
        </Button>
      </div>
    )
  }

  /** A slider / colour picker: show the value while it moves, save it when let go. */
  const live = (change: Partial<SubtitleStyle>): void => setFileDraft(change)
  const save = (change: Partial<SubtitleStyle>): void => {
    const key = Object.keys(change)[0] as keyof SubtitleStyle
    if (change[key] !== saved[key]) void setFileStyle(change)
    else setFileDraft(null)
  }

  return (
    <div className="mx-3 mt-2 rounded-lg bg-raised p-2">
      <div className="flex items-center gap-1">
        <div className="shrink-0 font-bold">
          <Toggle label="파일 자막" checked={on} onChange={(next) => void setFileSubtitlesOn(next)} />
        </div>
        <span className="min-w-0 flex-1 truncate pl-1 text-xs text-ink-2" title={name || undefined}>
          {count}줄{name && ` · ${name}`}
        </span>
        <Button label="파일 자막의 글꼴·크기·색·테두리·배경 (전체 공통)" active={styling} disabled={!on} onClick={() => setStyling(!styling)}>
          <span className="px-1 text-xs">스타일</span>
        </Button>
        <Button label="다른 자막 파일 불러오기 (지금 것과 바뀝니다)" onClick={() => void importSubtitleFile()}>
          <FileUp size={15} />
        </Button>
      </div>
      <p className="mt-1 text-xs text-ink-3">
        {on ? '켜짐: 미리보기에 보이고, 내보내는 영상에도 입혀집니다.' : '꺼짐: 미리보기에도, 내보내는 영상에도 나오지 않습니다.'}
      </p>
      {styling && on && (
        <div className="mt-2 space-y-2">
          <div className="flex items-center gap-1">
            <button
              type="button"
              title="글꼴 고르기"
              onClick={() => setPickingFont(true)}
              className="h-8 min-w-0 flex-1 truncate rounded-lg border border-line bg-white px-2 text-left hover:border-accent"
              style={{ fontFamily: `"${style.font_family}", "Pretendard", sans-serif` }}
            >
              {style.font_family}
            </button>
            <Field
              label="글자 크기"
              width="w-12"
              value={String(style.font_size)}
              onCommit={(text) => {
                const size = Math.round(Number(text))
                if (Number.isFinite(size)) void setFileStyle({ font_size: Math.max(MIN_FONT_SIZE, Math.min(MAX_FONT_SIZE, size)) })
              }}
            />
            <Button label="굵게" active={style.bold} onClick={() => void setFileStyle({ bold: !style.bold })}>
              <Bold size={15} />
            </Button>
            <ColorButton label="글자 색" value={style.color} onLive={(color) => live({ color })} onCommit={(color) => save({ color })} />
          </div>
          <div className="flex items-center gap-2">
            <div className="w-[5.5rem] shrink-0">
              <Toggle label="테두리" checked={style.outline_width > 0} onChange={(next) => void setFileStyle({ outline_width: next ? 2 : 0 })} />
            </div>
            <Slider label="테두리 두께" min={0} max={10} value={style.outline_width} onLive={(v) => live({ outline_width: v })} onCommit={(v) => save({ outline_width: v })} />
            <ColorButton label="테두리 색" value={style.outline_color} onLive={(c) => live({ outline_color: c })} onCommit={(c) => save({ outline_color: c })} />
          </div>
          <div className="flex items-center gap-2">
            <div className="w-[5.5rem] shrink-0">
              <Toggle label="배경" checked={style.box} onChange={(next) => void setFileStyle({ box: next })} />
            </div>
            <Slider label="배경 진하기" min={0} max={100} value={style.box_opacity} onLive={(v) => live({ box_opacity: v })} onCommit={(v) => save({ box_opacity: v })} />
            <ColorButton label="배경 색" value={style.box_color} onLive={(c) => live({ box_color: c })} onCommit={(c) => save({ box_color: c })} />
          </div>
          {style.box && style.outline_width > 0 && <p className="text-xs text-ink-3">배경을 켜면 테두리는 보이지 않습니다.</p>}
        </div>
      )}
      <FontPicker
        open={pickingFont}
        current={style.font_family}
        sample={(track.cues[0]?.text ?? '').split('\n')[0].slice(0, 18)}
        onClose={() => setPickingFont(false)}
        onPick={(family) => void setFileStyle({ font_family: family })}
      />
    </div>
  )
}

function Row({ row, selected }: { row: CueRow; selected: boolean }) {
  const { selectCue, removeCue } = useStore.getState()
  const { cue, piece } = row
  const scattered = !!piece && piece.parts > 1
  const preview = cue.text.replace(/\s+/g, ' ').trim()
  return (
    <li>
      <div
        role="button"
        tabIndex={0}
        onClick={() => selectCue(cue.id, piece?.tlStart)}
        onKeyDown={(e) => { if (e.key === 'Enter') selectCue(cue.id, piece?.tlStart) }}
        className={`group flex items-center gap-2 rounded-lg py-0.5 pl-2 transition-colors ${selected ? 'bg-accent-soft' : 'hover:bg-raised'}`}
      >
        <span className="tnum shrink-0 text-xs text-ink-2">
          {piece ? `${formatShort(piece.tlStart)}→${formatShort(piece.tlEnd)}` : '삭제된 부분'}
          {scattered && ` (${piece.part + 1}/${piece.parts})`}
        </span>
        <span className={`min-w-0 flex-1 truncate ${cue.spans ? 'text-accent' : ''}`} title={cue.spans ? '글자마다 다른 모양이 들어간 자막' : undefined}>
          {cue.spans && '● '}
          {preview || <span className="text-ink-3">(빈 자막)</span>}
        </span>
        <span className="shrink-0 opacity-0 transition-opacity group-focus-within:opacity-100 group-hover:opacity-100" onClick={(e) => e.stopPropagation()}>
          <Button
            label={scattered ? '이 부분의 자막만 삭제' : '자막 삭제'}
            variant="danger"
            onClick={() => void (scattered ? removeCue(cue.id, piece.srcStart, piece.srcEnd) : removeCue(cue.id))}
          >
            <X size={15} />
          </Button>
        </span>
      </div>
    </li>
  )
}

const LABEL = 'w-9 shrink-0 text-ink-2'
export const SECTION = 'mt-3 mb-1 text-xs font-bold text-ink-2'

function CueEditor({ cue }: { cue: Cue }) {
  const tl = useStore((s) => s.project!.timeline)
  const track = useStore((s) => s.project!.subtitles)
  const draftStyle = useStore((s) => (s.cueDraft?.id === cue.id ? s.cueDraft.style : undefined))
  const { setCueText, retimeCue, setCueStyle, setCueDraft, applyCueStyleToAll } = useStore.getState()
  const saved = baseFor(track, cue)
  const base: SubtitleStyle = draftStyle ? { ...saved, ...draftStyle } : saved
  const range = cueDisplayRange(tl, cue)
  const frameMs = Math.max(1, Math.round(1000 / (tl.fps || 30)))
  const [pickingFont, setPickingFont] = useState(false)

  // --- text: typed here, saved after a pause (and at the latest when this editor goes away) ---
  const [local, setLocal] = useState<{ text: string; spans: TextSpan[] | null }>({ text: cue.text, spans: cue.spans })
  const latest = useRef(local)
  latest.current = local
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const backdrop = useRef<HTMLDivElement>(null)
  /** the characters picked in the text box — kept while the style controls are used */
  const [sel, setSel] = useState<[number, number]>([0, 0])

  const flush = (): void => {
    if (timer.current === null) return
    clearTimeout(timer.current)
    timer.current = null
    void setCueText(cue.id, latest.current.text, latest.current.spans)
  }
  useEffect(() => flush, []) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    // the cue changed from outside (undo, a drag in the preview): show that, unless typing is still pending
    if (timer.current === null) setLocal({ text: cue.text, spans: cue.spans })
  }, [cue.text, cue.spans])

  const onType = (text: string): void => {
    setLocal({ text, spans: retext(local, text) })
    if (timer.current !== null) clearTimeout(timer.current)
    timer.current = setTimeout(flush, TEXT_SAVE_MS)
  }
  const saveSpans = (spans: TextSpan[] | null): void => {
    if (timer.current !== null) clearTimeout(timer.current)
    timer.current = null
    setLocal({ text: local.text, spans })
    void setCueText(cue.id, local.text, spans)
  }

  const from = Math.min(sel[0], local.text.length)
  const to = Math.min(sel[1], local.text.length)
  const picked = to > from
  /** Size / colour / bold go to the picked characters, or to the whole subtitle when none are picked. */
  const applyText = (change: TextStyle): void => {
    if (picked) saveSpans(styleRange(local, from, to, change))
    else void setCueStyle(cue.id, change)
  }
  const styles = charStyles(local)
  const shown = (prop: 'bold'): boolean => (picked ? styles[from]?.[prop] ?? base[prop] : base[prop])
  const readSelection = (e: React.SyntheticEvent<HTMLTextAreaElement>): void =>
    setSel([e.currentTarget.selectionStart, e.currentTarget.selectionEnd])

  /** A slider / colour picker: show the value while it moves, save it when let go. */
  const live = (change: Partial<SubtitleStyle>): void => setCueDraft({ id: cue.id, style: change })
  const save = (change: Partial<SubtitleStyle>): void => {
    const key = Object.keys(change)[0] as keyof SubtitleStyle
    if (change[key] !== saved[key]) void setCueStyle(cue.id, change)
    else setCueDraft(null)
  }

  return (
    <div>
      <div className="relative h-[4.6rem] overflow-hidden rounded-lg bg-mat">
        {/* the text in its colours, behind a see-through text box that does the typing */}
        <div ref={backdrop} aria-hidden className="pointer-events-none absolute inset-0 overflow-hidden whitespace-pre-wrap break-words px-2 py-1.5">
          {segments(local.text, styles, base.color, from, to).map((seg, i) => (
            <span key={i} style={{ color: seg.color, backgroundColor: seg.picked ? 'rgb(106 165 255 / 0.45)' : undefined, textShadow: '0 0 2px rgb(255 255 255 / 0.35)' }}>
              {seg.text}
            </span>
          ))}
          {'\n'}
        </div>
        <textarea
          aria-label="자막 글자"
          value={local.text}
          spellCheck={false}
          onChange={(e) => { onType(e.target.value); readSelection(e) }}
          onSelect={readSelection}
          onKeyUp={readSelection}
          onMouseUp={readSelection}
          onBlur={flush}
          onScroll={(e) => { if (backdrop.current) backdrop.current.scrollTop = e.currentTarget.scrollTop }}
          className="absolute inset-0 h-full w-full resize-none bg-transparent px-2 py-1.5 text-transparent caret-white outline-none selection:bg-transparent selection:text-transparent [&::-webkit-scrollbar]:hidden"
        />
      </div>
      <p className="mt-1 text-xs text-ink-3">
        {picked ? `고른 ${to - from}글자에만 크기·색·굵기가 적용됩니다.` : '글자를 끌어서 고르면 그 글자만 크기·색·굵기를 바꿀 수 있습니다.'}
      </p>

      <div className="mt-2 space-y-1">
        {(['start', 'end'] as const).map((which) => (
          <div key={which} className="flex items-center gap-1">
            <span className={LABEL}>{which === 'start' ? '시작' : '끝'}</span>
            <TimeField
              label={which === 'start' ? '자막 시작 시간' : '자막 끝 시간'}
              value={range ? range[which] : null}
              disabled={!range}
              onCommit={(ms) => { void retimeCue(cue.id, which === 'start' ? { startTl: ms } : { endTl: ms }); return true }}
            />
            <Button
              label={which === 'start' ? '지금 재생 위치를 자막 시작으로' : '지금 재생 위치를 자막 끝으로'}
              onClick={() => {
                const at = Math.round(useStore.getState().playhead)
                void retimeCue(cue.id, which === 'start' ? { startTl: at } : { endTl: at })
              }}
            >
              <span className="px-1 text-xs">현재</span>
            </Button>
            <Button label="한 프레임 앞으로 당기기" onClick={() => void retimeCue(cue.id, { nudge: { which, ms: -frameMs } })}>
              <ChevronLeft size={15} />
            </Button>
            <Button label="한 프레임 뒤로 밀기" onClick={() => void retimeCue(cue.id, { nudge: { which, ms: frameMs } })}>
              <ChevronRight size={15} />
            </Button>
          </div>
        ))}
        <div className="flex items-center gap-1">
          <span className={LABEL}>길이</span>
          <Field
            label="자막 길이(초)"
            width="w-[6.2rem]"
            value={range ? ((range.end - range.start) / 1000).toFixed(3) : ''}
            disabled={!range}
            onCommit={(text) => {
              const seconds = Number(text)
              if (Number.isFinite(seconds) && seconds > 0) void retimeCue(cue.id, { durationMs: Math.round(seconds * 1000) })
            }}
          />
          <span className="text-ink-2">초</span>
          {!range && <span className="ml-1 text-xs text-ink-3">편집에서 삭제된 부분의 자막</span>}
        </div>
      </div>

      <h3 className={SECTION}>글꼴{picked ? ' (고른 글자)' : ''}</h3>
      <div className="flex items-center gap-1">
        <button
          type="button"
          title="글꼴 고르기 (자막 전체에 적용)"
          onClick={() => setPickingFont(true)}
          className="h-8 min-w-0 flex-1 truncate rounded-lg border border-line bg-white px-2 text-left hover:border-accent"
          style={{ fontFamily: `"${base.font_family}", "Pretendard", sans-serif` }}
        >
          {base.font_family}
        </button>
        <Field
          label="글자 크기"
          width="w-12"
          value={String(picked ? styles[from]?.font_size ?? base.font_size : base.font_size)}
          onCommit={(text) => {
            const size = Math.round(Number(text))
            if (Number.isFinite(size)) applyText({ font_size: Math.max(MIN_FONT_SIZE, Math.min(MAX_FONT_SIZE, size)) })
          }}
        />
        <Button label="굵게" active={shown('bold')} onClick={() => applyText({ bold: !shown('bold') })}>
          <Bold size={15} />
        </Button>
        <ColorButton
          label="글자 색"
          value={picked ? styles[from]?.color ?? base.color : base.color}
          onLive={picked ? undefined : (color) => live({ color })}
          onCommit={(color) => (picked ? applyText({ color }) : save({ color }))}
        />
      </div>
      <div className="mt-1 flex gap-1">
        <Button label="이 자막의 글꼴·크기·색·테두리·배경을 모든 자막에 똑같이 적용" onClick={() => void applyCueStyleToAll(cue.id)}>
          <span className="px-1 text-xs">모든 자막에 적용</span>
        </Button>
        <Button
          label={picked ? '고른 글자에만 준 모양 지우기' : '글자마다 따로 준 모양 모두 지우기'}
          disabled={!local.spans}
          onClick={() => saveSpans(picked ? clearRange(local, from, to) : null)}
        >
          <span className="px-1 text-xs">{picked ? '고른 글자 기본값으로' : '글자별 모양 지우기'}</span>
        </Button>
      </div>

      <h3 className={SECTION}>테두리와 배경 (자막 전체)</h3>
      <div className="space-y-2">
        <div className="flex items-center gap-2">
          <div className="w-[5.5rem] shrink-0">
            <Toggle
              label="테두리"
              checked={base.outline_width > 0}
              onChange={(on) => void setCueStyle(cue.id, { outline_width: on ? 2 : 0 })}
            />
          </div>
          <Slider
            label="테두리 두께"
            min={0} max={10}
            value={base.outline_width}
            onLive={(v) => live({ outline_width: v })}
            onCommit={(v) => save({ outline_width: v })}
          />
          <ColorButton label="테두리 색" value={base.outline_color} onLive={(c) => live({ outline_color: c })} onCommit={(c) => save({ outline_color: c })} />
        </div>
        <div className="flex items-center gap-2">
          <div className="w-[5.5rem] shrink-0">
            <Toggle label="배경" checked={base.box} onChange={(on) => void setCueStyle(cue.id, { box: on })} />
          </div>
          <Slider
            label="배경 진하기"
            min={0} max={100}
            value={base.box_opacity}
            onLive={(v) => live({ box_opacity: v })}
            onCommit={(v) => save({ box_opacity: v })}
          />
          <ColorButton label="배경 색" value={base.box_color} onLive={(c) => live({ box_color: c })} onCommit={(c) => save({ box_color: c })} />
        </div>
        {base.box && base.outline_width > 0 && <p className="text-xs text-ink-3">배경을 켜면 테두리는 보이지 않습니다.</p>}
      </div>
      <p className="mt-3 text-xs text-ink-3">미리보기에서 자막을 끌면 위치가, 모서리를 끌면 크기가 바뀝니다.</p>

      <FontPicker
        open={pickingFont}
        current={base.font_family}
        sample={local.text.split('\n')[0].slice(0, 18)}
        onClose={() => setPickingFont(false)}
        onPick={(family) => void setCueStyle(cue.id, { font_family: family })}
      />
    </div>
  )
}

/** The text cut into stretches of one colour, marking the picked characters. */
function segments(text: string, styles: (TextStyle | null)[], baseColor: string, from: number, to: number,
): { text: string; color: string; picked: boolean }[] {
  const out: { text: string; color: string; picked: boolean }[] = []
  for (let i = 0; i < text.length; i++) {
    const color = styles[i]?.color ?? baseColor
    const picked = i >= from && i < to
    const last = out[out.length - 1]
    if (last && last.color === color && last.picked === picked) last.text += text[i]
    else out.push({ text: text[i], color, picked })
  }
  return out
}

/** A short text box that applies on Enter or when focus leaves — only if the text was changed. Esc abandons. */
export function Field({ label, value, width, disabled, onCommit }: {
  label: string
  value: string
  width: string
  disabled?: boolean
  onCommit: (text: string) => void
}) {
  /** null = not being edited */
  const [draft, setDraft] = useState<string | null>(null)
  const abandoned = useRef(false)
  const finish = (): void => {
    const text = draft
    setDraft(null)
    if (abandoned.current) {
      abandoned.current = false
      return
    }
    if (text !== null && text.trim() !== '' && text !== value) onCommit(text.trim())
  }
  return (
    <input
      aria-label={label}
      title={label}
      disabled={disabled}
      value={draft ?? value}
      onFocus={(e) => e.currentTarget.select()}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={finish}
      onKeyDown={(e) => {
        if (e.key === 'Escape') abandoned.current = true
        if (e.key === 'Enter' || e.key === 'Escape') e.currentTarget.blur()
      }}
      className={`tnum h-7 ${width} shrink-0 rounded-md border border-line bg-white px-1 text-center outline-none focus:border-accent disabled:opacity-40`}
    />
  )
}

export function Slider({ label, min, max, step = 1, value, format = String, onLive, onCommit }: {
  label: string
  min: number
  max: number
  step?: number
  value: number
  /** how the value is written next to the slider */
  format?: (v: number) => string
  onLive: (v: number) => void
  onCommit: (v: number) => void
}) {
  const commit = (e: React.SyntheticEvent<HTMLInputElement>): void => onCommit(Number(e.currentTarget.value))
  return (
    <>
      <input
        type="range"
        aria-label={label}
        title={label}
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(e) => onLive(Number(e.target.value))}
        onPointerUp={(e) => {
          commit(e)
          e.currentTarget.blur() // so Space / arrow keys go back to the player
        }}
        onKeyUp={commit}
        onBlur={commit}
        className="min-w-0 flex-1 accent-accent"
      />
      <span className="tnum min-w-7 shrink-0 text-right text-xs text-ink-2">{format(value)}</span>
    </>
  )
}

/** A swatch that opens the colour picker. `onLive` follows the picker; `onCommit` fires when it closes. */
export function ColorButton({ label, value, onLive, onCommit }: {
  label: string
  value: string
  onLive?: (color: string) => void
  onCommit: (color: string) => void
}) {
  const input = useRef<HTMLInputElement>(null)
  const commit = useRef(onCommit)
  commit.current = onCommit
  useEffect(() => {
    const el = input.current
    if (!el) return
    // React's onChange is the "input" event; the real "change" only fires when the picker is closed
    const done = (): void => commit.current(el.value.toUpperCase())
    el.addEventListener('change', done)
    return () => el.removeEventListener('change', done)
  }, [])
  useEffect(() => {
    const hex = /^#[0-9a-fA-F]{6}$/.test(value) ? value.toLowerCase() : '#ffffff'
    if (input.current && input.current.value !== hex) input.current.value = hex
  }, [value])
  return (
    <label title={label} className="relative h-7 w-9 shrink-0 cursor-pointer overflow-hidden rounded-md border border-line" style={{ backgroundColor: value }}>
      <input
        ref={input}
        type="color"
        aria-label={label}
        defaultValue={value.toLowerCase()}
        onInput={(e) => onLive?.(e.currentTarget.value.toUpperCase())}
        className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
      />
    </label>
  )
}
