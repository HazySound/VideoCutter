import { useEffect, useMemo, useRef, useState } from 'react'
import {
  baseFor, BOX_PAD, MARGIN_H, MARGIN_V, MAX_FONT_SIZE, MIN_FONT_SIZE, PT_TO_PX, runsOf, runStyle,
  type Cue, type SubtitleStyle,
} from '../../../core/subtitle'
import { trackPieces } from '../../../core/subtitleAxis'
import { effectiveCanvas } from '../../../core/timeline'
import { useStore, type CueDraft } from '../store'

/*
 * The subtitles, drawn over the preview the way the export will burn them in.
 *
 * Sizes are in video pixels times `scale` (shown height / real height), so the
 * text keeps its size relative to the picture at any window size:
 *  - a cue without a position sits bottom-centre, MARGIN_V above the edge
 *  - a positioned cue is centred on (x, y), fractions of the picture
 *  - libass sizes a font by its full line height, CSS by its em box; for
 *    Pretendard the em box is ~0.85 of the line (same factor the old app used)
 *
 * Mouse: press a subtitle to select it, drag to move it (with snapping on it
 * sticks to the centre lines), drag a corner handle to change its font size.
 * Nothing is saved until the button is released.
 */
const EM_PER_LINE = 0.85
const CENTER_SNAP = 0.02
const DRAG_PX = 3
const FRAME = '#6aa5ff'
const GUIDE = '#f5a623'

const clamp01 = (v: number): number => Math.max(0, Math.min(1, v))
const withAlpha = (hex: string, opaquePct: number): string =>
  (/^#[0-9a-fA-F]{6}$/.test(hex) ? hex : '#000000') +
  Math.round(Math.max(0, Math.min(100, opaquePct)) * 2.55).toString(16).padStart(2, '0')

interface Rect { w: number; h: number }

export default function SubtitleOverlay() {
  const ref = useRef<HTMLDivElement>(null)
  const project = useStore((s) => s.project)
  const playhead = useStore((s) => s.playhead)
  const selectedCue = useStore((s) => s.selectedCue)
  const draft = useStore((s) => s.cueDraft)
  const fileDraft = useStore((s) => s.fileDraft)
  const [box, setBox] = useState<Rect>({ w: 0, h: 0 })
  /** centre lines the dragged subtitle is stuck to */
  const [guides, setGuides] = useState({ x: false, y: false })

  useEffect(() => {
    const el = ref.current
    if (!el) return
    const observer = new ResizeObserver(() => setBox({ w: el.clientWidth, h: el.clientHeight }))
    observer.observe(el)
    return () => observer.disconnect()
  }, [])

  const tl = project?.timeline
  const track = project?.subtitles
  /** the layer read from a file, while it is switched on: one shared look, nothing to grab */
  const fileTrack = project?.fileSubtitlesOn ? project.fileSubtitles : null
  const pieces = useMemo(() => (tl && track ? trackPieces(track, tl) : []), [tl, track])
  const filePieces = useMemo(() => (tl && fileTrack ? trackPieces(fileTrack, tl) : []), [tl, fileTrack])

  let content = null
  if (tl && track && box.w > 0 && box.h > 0 && pieces.length + filePieces.length > 0) {
    const canvas = effectiveCanvas(tl)
    const pw = canvas?.width || 1920
    const ph = canvas?.height || 1080
    const fit = Math.min(box.w / pw, box.h / ph)
    const rect: Rect = { w: pw * fit, h: ph * fit }
    // every cue on screen at the playhead (the end moment itself is already off); the selected one on top
    const now = (list: typeof pieces): Cue[] =>
      [...new Set(list.filter((p) => p.tlStart <= playhead && playhead < p.tlEnd).map((p) => p.cue))]
    const showing = now(pieces).sort((a, b) => Number(a.id === selectedCue) - Number(b.id === selectedCue))
    content = (
      <div className="absolute" style={{ left: (box.w - rect.w) / 2, top: (box.h - rect.h) / 2, width: rect.w, height: rect.h }}>
        {guides.x && <div className="absolute inset-y-0 left-1/2 border-l border-dashed" style={{ borderColor: GUIDE }} />}
        {guides.y && <div className="absolute inset-x-0 top-1/2 border-t border-dashed" style={{ borderColor: GUIDE }} />}
        {fileTrack && now(filePieces).map((cue) => (
          <CueBox key={cue.id} cue={cue} base={{ ...fileTrack.style, ...fileDraft }} draft={null} locked rect={rect} scale={fit} selected={false} onGuides={setGuides} />
        ))}
        {showing.map((cue) => (
          <CueBox
            key={cue.id}
            cue={cue}
            base={baseFor(track, cue)}
            draft={draft?.id === cue.id ? draft : null}
            locked={false}
            rect={rect}
            scale={fit}
            selected={cue.id === selectedCue}
            onGuides={setGuides}
          />
        ))}
      </div>
    )
  }
  return <div ref={ref} className="pointer-events-none absolute inset-0 overflow-hidden">{content}</div>
}

function CueBox({ cue, base: saved, draft, rect, scale, selected, locked, onGuides }: {
  cue: Cue
  /** the cue's saved base style */
  base: SubtitleStyle
  draft: CueDraft | null
  rect: Rect
  scale: number
  selected: boolean
  /** shown only: it can't be selected, moved or resized */
  locked: boolean
  onGuides: (g: { x: boolean; y: boolean }) => void
}) {
  const el = useRef<HTMLDivElement>(null)
  const { selectCue, setCueDraft, setCuePosition, setCueStyle } = useStore.getState()
  const base = draft?.style ? { ...saved, ...draft.style } : saved
  const x = draft?.x ?? cue.x
  const y = draft?.y ?? cue.y

  /** Follow the pointer until it is released; `move` gets each new position. */
  const track = (e: React.PointerEvent<HTMLElement>, move: (ev: PointerEvent) => void, done: () => void): void => {
    const node = e.currentTarget
    node.setPointerCapture(e.pointerId)
    const end = (): void => {
      node.removeEventListener('pointermove', move)
      node.removeEventListener('pointerup', end)
      node.removeEventListener('pointercancel', end)
      done()
    }
    node.addEventListener('pointermove', move)
    node.addEventListener('pointerup', end)
    node.addEventListener('pointercancel', end)
  }

  /** Where the box's centre is now, in pixels of the picture area. */
  const centre = (): { cx: number; cy: number; left: number; top: number } => {
    const r = el.current!.getBoundingClientRect()
    const parent = el.current!.offsetParent!.getBoundingClientRect()
    return { cx: r.left + r.width / 2 - parent.left, cy: r.top + r.height / 2 - parent.top, left: parent.left, top: parent.top }
  }

  const startMove = (e: React.PointerEvent<HTMLDivElement>): void => {
    if (e.button !== 0) return
    selectCue(cue.id)
    const from = centre()
    const pressed = { x: e.clientX, y: e.clientY }
    let last: { x: number; y: number } | null = null
    track(e, (ev) => {
      if (!last && Math.hypot(ev.clientX - pressed.x, ev.clientY - pressed.y) < DRAG_PX) return
      let nx = clamp01((from.cx + ev.clientX - pressed.x) / rect.w)
      let ny = clamp01((from.cy + ev.clientY - pressed.y) / rect.h)
      const snap = useStore.getState().settings?.snap ?? true
      const stuck = { x: snap && Math.abs(nx - 0.5) <= CENTER_SNAP, y: snap && Math.abs(ny - 0.5) <= CENTER_SNAP }
      if (stuck.x) nx = 0.5
      if (stuck.y) ny = 0.5
      onGuides(stuck)
      last = { x: nx, y: ny }
      setCueDraft({ id: cue.id, ...last })
    }, () => {
      onGuides({ x: false, y: false })
      if (last) void setCuePosition(cue.id, last.x, last.y)
    })
  }

  const startResize = (e: React.PointerEvent<HTMLDivElement>): void => {
    if (e.button !== 0) return
    e.stopPropagation()
    const from = centre()
    const distance = (ev: { clientX: number; clientY: number }): number =>
      Math.hypot(ev.clientX - from.left - from.cx, ev.clientY - from.top - from.cy)
    const startDistance = Math.max(8, distance(e))
    let last: number | null = null
    track(e, (ev) => {
      last = Math.max(MIN_FONT_SIZE, Math.min(MAX_FONT_SIZE, Math.round(saved.font_size * (distance(ev) / startDistance))))
      setCueDraft({ id: cue.id, style: { font_size: last } })
    }, () => {
      if (last !== null && last !== saved.font_size) void setCueStyle(cue.id, { font_size: last })
      else setCueDraft(null)
    })
  }

  const outline = !base.box && base.outline_width > 0
  return (
    <div
      ref={el}
      onPointerDown={locked ? undefined : startMove}
      className={locked ? 'absolute' : 'pointer-events-auto absolute cursor-move'}
      style={{
        ...(x !== null && y !== null
          ? { left: x * rect.w, top: y * rect.h, transform: 'translate(-50%, -50%)' }
          : { left: rect.w / 2, bottom: MARGIN_V * scale, transform: 'translateX(-50%)' }),
        width: 'max-content',
        maxWidth: Math.max(40, rect.w - 2 * MARGIN_H * scale),
        textAlign: 'center',
        whiteSpace: 'pre-wrap',
        textWrap: 'balance',
        lineHeight: 1 / EM_PER_LINE,
        padding: base.box ? BOX_PAD * scale : 0,
        backgroundColor: base.box ? withAlpha(base.box_color, base.box_opacity) : undefined,
        outline: selected ? `1.5px dashed ${FRAME}` : undefined,
        outlineOffset: 4,
      }}
    >
      {runsOf(cue).map((run, i) => {
        const s = runStyle(base, run.style)
        return (
          <span
            key={i}
            style={{
              fontFamily: `"${s.font_family}", "Pretendard", sans-serif`,
              fontSize: s.font_size * PT_TO_PX * scale * EM_PER_LINE,
              fontWeight: s.bold ? 700 : 400,
              fontStyle: s.italic ? 'italic' : 'normal',
              color: s.color,
              // the stroke is centred on the glyph edge; painting the fill over it leaves an outside border
              WebkitTextStroke: outline ? `${2 * base.outline_width * scale}px ${base.outline_color}` : undefined,
              paintOrder: 'stroke fill',
            }}
          >
            {run.text || ' '}
          </span>
        )
      })}
      {selected && [['-9px', undefined, '-9px', undefined], ['-9px', undefined, undefined, '-9px'],
        [undefined, '-9px', '-9px', undefined], [undefined, '-9px', undefined, '-9px']].map(([top, bottom, left, right], i) => (
        <div
          key={i}
          onPointerDown={startResize}
          title="끌어서 글자 크기 바꾸기"
          className="absolute h-2.5 w-2.5 rounded-sm border bg-white"
          style={{ top, bottom, left, right, borderColor: FRAME, cursor: i === 0 || i === 3 ? 'nwse-resize' : 'nesw-resize' }}
        />
      ))}
    </div>
  )
}
