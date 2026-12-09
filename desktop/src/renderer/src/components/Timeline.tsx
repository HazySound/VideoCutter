import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ContextMenu } from 'radix-ui'
import { ListPlus, Magnet, Scissors, Trash2, X } from 'lucide-react'
import { trackPieces } from '../../../core/subtitleAxis'
import { clipDuration, clipStart, totalDuration } from '../../../core/timeline'
import { formatClock, formatShort, parseTime } from '../../../core/time'
import { canCommitMarks, marksOnTimeline, useStore } from '../store'
import Button from './Button'
import { sourceColor } from './Sidebar'

/*
 * The timeline, drawn on a canvas. Interaction rules:
 *  - ruler strip (top): click or drag to scrub; dragging the playhead scrubs too
 *  - click a clip = select it (the playhead stays put); drag it ≥ 6px = reorder
 *  - wheel = zoom around the cursor; Shift+wheel (or a sideways wheel) = pan
 *  - with snapping on, the playhead sticks to clip edges, range marks and subtitle edges within 10px
 *  - subtitles are the strips in the lane under the clips (one per stretch a subtitle shows in);
 *    they follow their footage through every edit. Click one to select that subtitle.
 *  - subtitles read from a file get a thinner lane of their own below that, only while
 *    they are switched on. It is for looking at: nothing in it can be grabbed.
 *  - the marked range (start/end for the extract list) is the shaded band; drag
 *    either flag to move it (the preview follows). A mark is grabbed anywhere in
 *    its column except on the playhead's knob, which always scrubs.
 *  - whenever the playhead moves out of view the timeline scrolls to it
 */
const RULER_H = 26
const CLIP_Y = RULER_H + 8
const CLIP_H = 46
const SUB_Y = CLIP_Y + CLIP_H + 6
const SUB_H = CLIP_H // the subtitle track is as tall as the clip track
const FILE_Y = SUB_Y + SUB_H + 6
const FILE_H = 28
const PAD = 12
const GAP = 3
const SNAP_PX = 10
const DRAG_PX = 6
const MAX_ZOOM = 80
const TICK_STEPS = [100, 200, 500, 1000, 2000, 5000, 10000, 15000, 30000, 60000, 120000, 300000, 600000]

type Drag =
  | { kind: 'scrub' }
  /** offset = where in the mark's hit area it was grabbed, so it doesn't jump */
  | { kind: 'mark'; which: 'in' | 'out'; offset: number }
  | { kind: 'clip'; id: string; startX: number; moved: boolean; insertAt: number }

const cssVar = (name: string): string =>
  getComputedStyle(document.documentElement).getPropertyValue(name).trim()

export default function Timeline() {
  const wrapRef = useRef<HTMLDivElement>(null)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const drag = useRef<Drag | null>(null)
  const project = useStore((s) => s.project)
  const playhead = useStore((s) => s.playhead)
  const selectedClip = useStore((s) => s.selectedClip)
  const snap = useStore((s) => s.settings?.snap ?? true)
  const marks = useStore((s) => s.marks)
  const editingSegment = useStore((s) => s.editingSegment)
  const canCommit = useStore(canCommitMarks)
  const selectedCue = useStore((s) => s.selectedCue)
  const {
    selectCue,
    seekTo, selectClip, moveClip, setPlaying, toggleSnap, splitAtPlayhead, deleteSelected,
    setMark, dragMark, typeMark, clearMarks, commitMarks, addClipToExtract,
  } = useStore.getState()
  const [zoom, setZoom] = useState(1)
  const [scrollX, setScrollX] = useState(0)
  const [width, setWidth] = useState(800)
  /** timeline ms where a dragged clip would land (shown as a line) */
  const [insertLine, setInsertLine] = useState<number | null>(null)

  const tl = project?.timeline
  /** where the marks sit on the timeline right now (they are stored as moments of the video) */
  const shown = useMemo(() => (tl ? marksOnTimeline(tl, marks) : null), [tl, marks])
  const track = project?.subtitles
  /** every stretch of the timeline a subtitle shows in */
  const subs = useMemo(() => (tl && track ? trackPieces(track, tl) : []), [tl, track])
  const fileTrack = project?.fileSubtitlesOn ? project.fileSubtitles : null
  const fileSubs = useMemo(() => (tl && fileTrack ? trackPieces(fileTrack, tl) : []), [tl, fileTrack])
  const fileLane = !!fileTrack && fileTrack.cues.length > 0
  const HEIGHT = (fileLane ? FILE_Y + FILE_H : SUB_Y + SUB_H) + 8
  const clips = tl?.clips ?? []
  const duration = Math.max(1, totalDuration(clips))
  const viewW = Math.max(1, width - 2 * PAD)
  const contentW = viewW * zoom
  const maxScroll = Math.max(0, contentW - viewW)
  const pxPerMs = contentW / duration
  const msToX = useCallback((ms: number) => PAD + ms * pxPerMs - scrollX, [pxPerMs, scrollX])
  const xToMs = useCallback((x: number) => (x - PAD + scrollX) / pxPerMs, [pxPerMs, scrollX])

  useEffect(() => {
    const el = wrapRef.current
    if (!el) return
    const observer = new ResizeObserver(() => setWidth(el.clientWidth))
    observer.observe(el)
    return () => observer.disconnect()
  }, [])

  useEffect(() => {
    if (scrollX > maxScroll) setScrollX(maxScroll)
  }, [scrollX, maxScroll])

  // Keep the playhead in view whenever it moves (playback, scrubbing, keys). Only then:
  // zooming or panning away from a resting playhead must not jump back to it.
  useEffect(() => {
    const x = msToX(playhead)
    if (x < PAD || x > width - PAD) setScrollX(Math.max(0, Math.min(playhead * pxPerMs - viewW * 0.1, maxScroll)))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [playhead])

  /**
   * Snap to clip edges — and, for the playhead, to the range marks and subtitle edges.
   * (A range mark being dragged sticks to clip edges only.)
   */
  const snapMs = (ms: number, playheadTargets = true): number => {
    if (!snap) return ms
    let best = ms
    let bestDist = SNAP_PX / pxPerMs
    let acc = 0
    const edges = [0, ...clips.map((c) => (acc += clipDuration(c))),
      ...(playheadTargets ? [shown?.in, shown?.out, ...subs.flatMap((p) => [p.tlStart, p.tlEnd])] : [])]
    for (const edge of edges) {
      if (edge == null) continue
      const dist = Math.abs(edge - ms)
      if (dist < bestDist) {
        bestDist = dist
        best = edge
      }
    }
    return best
  }

  /** The range mark whose grab area contains x (the start wins where the two overlap). */
  const markUnder = (x: number): 'in' | 'out' | null => {
    if (shown && shown.in !== null && x >= msToX(shown.in) - 7 && x <= msToX(shown.in) + 15) return 'in'
    if (shown && shown.out !== null && x >= msToX(shown.out) - 15 && x <= msToX(shown.out) + 7) return 'out'
    return null
  }
  const onKnob = (x: number, y: number): boolean => y <= 14 && Math.abs(x - msToX(playhead)) <= 7

  /** The subtitle strip under x (the selected subtitle's first, where strips overlap). */
  const subUnder = (x: number): (typeof subs)[number] | undefined => {
    const ms = xToMs(x)
    const under = subs.filter((p) => ms >= p.tlStart && ms < p.tlEnd)
    return under.find((p) => p.cue.id === selectedCue) ?? under[0]
  }

  /** Index of the clip under x (-1 = none). */
  const clipAt = (x: number): number => {
    const ms = xToMs(x)
    let acc = 0
    for (let i = 0; i < clips.length; i++) {
      const d = clipDuration(clips[i])
      if (ms >= acc && ms < acc + d) return i
      acc += d
    }
    return -1
  }

  /** Where a clip dropped at x would be inserted (before the clip whose middle is right of x). */
  const insertIndexAt = (x: number): number => {
    const ms = xToMs(x)
    let acc = 0
    for (let i = 0; i < clips.length; i++) {
      const d = clipDuration(clips[i])
      if (ms < acc + d / 2) return i
      acc += d
    }
    return clips.length
  }

  // --- drawing ---
  useEffect(() => {
    const cv = canvasRef.current
    const g = cv?.getContext('2d')
    if (!cv || !g) return
    const dpr = window.devicePixelRatio || 1
    cv.width = Math.floor(width * dpr)
    cv.height = Math.floor(HEIGHT * dpr)
    g.setTransform(dpr, 0, 0, dpr, 0, 0)
    g.clearRect(0, 0, width, HEIGHT)
    g.font = '13px Pretendard, sans-serif'
    const ink = cssVar('--color-ink')
    const ink2 = cssVar('--color-ink-2')
    const line = cssVar('--color-line')
    const accent = cssVar('--color-accent')
    if (!tl) return

    // ruler: a labelled tick about every 90px, four minor ticks between
    const step = TICK_STEPS.find((s) => s >= 90 / pxPerMs) ?? TICK_STEPS[TICK_STEPS.length - 1]
    for (let t = Math.max(0, Math.floor(xToMs(0) / step) * step); t <= duration; t += step) {
      const x = Math.round(msToX(t))
      if (x > width + 40) break
      g.fillStyle = line
      g.fillRect(x, RULER_H - 7, 1, 7)
      for (let k = 1; k < 5; k++) g.fillRect(Math.round(msToX(t + (step / 5) * k)), RULER_H - 3, 1, 3)
      g.fillStyle = ink2
      g.fillText(formatShort(t), x + 4, RULER_H - 9)
    }
    g.fillStyle = line
    g.fillRect(0, RULER_H, width, 1)

    // clips
    let acc = 0
    for (const c of clips) {
      const d = clipDuration(c)
      const x0 = msToX(acc)
      const w = Math.max(2, d * pxPerMs - GAP)
      acc += d
      if (x0 + w < 0 || x0 > width) continue
      const selected = c.id === selectedClip
      g.fillStyle = cssVar(sourceColor(tl, c.source_id))
      g.globalAlpha = selected ? 1 : 0.78
      g.beginPath()
      g.roundRect(x0, CLIP_Y, w, CLIP_H, 8)
      g.fill()
      g.globalAlpha = 1
      if (selected) {
        g.strokeStyle = ink
        g.lineWidth = 2
        g.beginPath()
        g.roundRect(x0 + 1, CLIP_Y + 1, w - 2, CLIP_H - 2, 7)
        g.stroke()
      }
      if (w > 52) {
        g.fillStyle = ink
        g.fillText(formatShort(d), x0 + 9, CLIP_Y + CLIP_H - 10)
      }
    }

    // subtitle track: a faint lane, then a block per stretch with its first line
    g.fillStyle = ink
    g.globalAlpha = 0.05
    g.beginPath()
    g.roundRect(Math.max(0, msToX(0)), SUB_Y, Math.min(width, msToX(duration)) - Math.max(0, msToX(0)), SUB_H, 8)
    g.fill()
    g.globalAlpha = 1
    for (const p of subs) {
      const x0 = msToX(p.tlStart)
      const w = Math.max(2, (p.tlEnd - p.tlStart) * pxPerMs)
      if (x0 + w < 0 || x0 > width) continue
      g.fillStyle = cssVar('--color-sub')
      g.beginPath()
      g.roundRect(x0, SUB_Y, w, SUB_H, 8)
      g.fill()
      if (p.cue.id === selectedCue) {
        g.strokeStyle = ink
        g.lineWidth = 2
        g.beginPath()
        g.roundRect(x0 + 1, SUB_Y + 1, w - 2, SUB_H - 2, 7)
        g.stroke()
      }
      if (w > 30) {
        g.save()
        g.beginPath()
        g.rect(x0, SUB_Y, w - 6, SUB_H)
        g.clip()
        g.fillStyle = ink
        g.fillText(p.cue.text.split('\n')[0], x0 + 9, SUB_Y + SUB_H / 2 + 4)
        g.restore()
      }
    }

    // file subtitles: the same again, thinner and in their own colour
    if (fileLane) {
      g.fillStyle = ink
      g.globalAlpha = 0.05
      g.beginPath()
      g.roundRect(Math.max(0, msToX(0)), FILE_Y, Math.min(width, msToX(duration)) - Math.max(0, msToX(0)), FILE_H, 6)
      g.fill()
      g.globalAlpha = 1
      for (const p of fileSubs) {
        const x0 = msToX(p.tlStart)
        const w = Math.max(2, (p.tlEnd - p.tlStart) * pxPerMs)
        if (x0 + w < 0 || x0 > width) continue
        g.fillStyle = cssVar('--color-filesub')
        g.beginPath()
        g.roundRect(x0, FILE_Y, w, FILE_H, 6)
        g.fill()
        if (w > 30) {
          g.save()
          g.beginPath()
          g.rect(x0, FILE_Y, w - 6, FILE_H)
          g.clip()
          g.fillStyle = ink
          g.fillText(p.cue.text.split('\n')[0], x0 + 9, FILE_Y + FILE_H / 2 + 4)
          g.restore()
        }
      }
    }

    // the marked range: a shaded band with a flag at each end (a lone mark is just its flag)
    const flag = (ms: number, dir: 1 | -1): void => {
      const x = Math.round(msToX(ms))
      g.fillRect(x - 1, 0, 2, HEIGHT)
      g.beginPath()
      g.moveTo(x, 0)
      g.lineTo(x + 11 * dir, 0)
      g.lineTo(x, 13)
      g.fill()
    }
    g.fillStyle = accent
    if (shown?.joined) {
      g.globalAlpha = 0.18
      g.fillRect(msToX(shown.in!), 0, (shown.out! - shown.in!) * pxPerMs, HEIGHT)
      g.globalAlpha = 1
    }
    if (shown && shown.in !== null) flag(shown.in, 1)
    if (shown && shown.out !== null) flag(shown.out, -1)

    // where a dragged clip will land
    if (insertLine !== null) {
      g.fillStyle = accent
      g.beginPath()
      g.roundRect(Math.round(msToX(insertLine)) - 2, CLIP_Y - 4, 4, CLIP_H + 8, 2)
      g.fill()
    }

    // playhead
    const px = Math.round(msToX(playhead))
    if (px >= 0 && px <= width) {
      g.fillStyle = ink
      g.fillRect(px - 1, 6, 2, HEIGHT - 6)
      g.beginPath()
      g.roundRect(px - 6, 0, 12, 12, [3, 3, 6, 6])
      g.fill()
    }
  }, [width, tl, clips, playhead, selectedClip, msToX, xToMs, pxPerMs, duration, insertLine, shown, subs, selectedCue, fileSubs, fileLane, HEIGHT])

  // --- interaction ---
  const localX = (e: React.MouseEvent<HTMLCanvasElement>): number => e.clientX - e.currentTarget.getBoundingClientRect().left

  const onPointerDown = (e: React.PointerEvent<HTMLCanvasElement>): void => {
    if (!tl) return
    const x = localX(e)
    const y = e.clientY - e.currentTarget.getBoundingClientRect().top
    const i = y >= CLIP_Y && y <= CLIP_Y + CLIP_H ? clipAt(x) : -1
    if (e.button === 2) { // right click: select what the menu will act on
      if (i >= 0) selectClip(clips[i].id)
      return
    }
    e.currentTarget.setPointerCapture(e.pointerId)
    const mark = onKnob(x, y) ? null : markUnder(x)
    if (mark) {
      drag.current = { kind: 'mark', which: mark, offset: x - msToX(shown![mark]!) }
    } else if (y >= SUB_Y && y <= SUB_Y + SUB_H && subUnder(x)) {
      selectCue(subUnder(x)!.cue.id)
    } else if (y <= RULER_H || Math.abs(x - msToX(playhead)) <= 5) {
      drag.current = { kind: 'scrub' }
      setPlaying(false)
      seekTo(snapMs(xToMs(x)))
    } else if (i >= 0) {
      selectClip(clips[i].id)
      drag.current = { kind: 'clip', id: clips[i].id, startX: x, moved: false, insertAt: i }
    } else {
      selectClip(null)
    }
  }

  const onPointerMove = (e: React.PointerEvent<HTMLCanvasElement>): void => {
    const d = drag.current
    const x = localX(e)
    if (!d) {
      const y = e.clientY - e.currentTarget.getBoundingClientRect().top
      e.currentTarget.style.cursor = !onKnob(x, y) && markUnder(x) ? 'ew-resize' : ''
      return
    }
    if (d.kind === 'mark') {
      dragMark(d.which, snapMs(xToMs(x - d.offset), false))
    } else if (d.kind === 'scrub') {
      seekTo(snapMs(Math.max(0, Math.min(xToMs(x), duration))))
    } else if (d.moved || Math.abs(x - d.startX) >= DRAG_PX) {
      d.moved = true
      d.insertAt = insertIndexAt(x)
      setInsertLine(clipStart(clips, d.insertAt))
    }
  }

  const onPointerUp = (): void => {
    const d = drag.current
    drag.current = null
    setInsertLine(null)
    if (d?.kind !== 'clip' || !d.moved) return
    const from = clips.findIndex((c) => c.id === d.id)
    const to = d.insertAt > from ? d.insertAt - 1 : d.insertAt
    if (to !== from) void moveClip(d.id, to)
  }

  const onWheel = (e: React.WheelEvent<HTMLCanvasElement>): void => {
    if (e.shiftKey || Math.abs(e.deltaX) > Math.abs(e.deltaY)) {
      const delta = e.deltaX || e.deltaY
      setScrollX((s) => Math.max(0, Math.min(s + delta, maxScroll)))
      return
    }
    const x = localX(e)
    const msUnderCursor = xToMs(x)
    const z = Math.max(1, Math.min(MAX_ZOOM, zoom * (e.deltaY < 0 ? 1.2 : 1 / 1.2)))
    setZoom(z)
    setScrollX(Math.max(0, Math.min(msUnderCursor * ((viewW * z) / duration) - (x - PAD), viewW * z - viewW)))
  }

  const menuItem = 'flex cursor-default items-center gap-2 rounded-md px-2 py-1.5 outline-none data-[highlighted]:bg-raised data-[disabled]:opacity-40'

  return (
    <div className="shrink-0 border-t border-line bg-paper">
      <div className="flex h-11 items-center gap-1 px-3">
        <Button label="재생 위치에서 자르기" shortcut="S" variant="primary" disabled={!tl} onClick={() => void splitAtPlayhead()}>
          <Scissors size={15} />
          <span className="pr-1">자르기</span>
        </Button>
        <Button label="선택한 클립 삭제" shortcut="Delete" variant="danger" disabled={!selectedClip || clips.length <= 1} onClick={() => void deleteSelected()}>
          <Trash2 size={15} />
          <span className="pr-1">삭제</span>
        </Button>
        <span className="mx-1 h-4 w-px bg-line" />
        <Button label={snap ? '달라붙기 켜짐: 클립 경계, 구간 표시, 자막 시작·끝에 달라붙습니다' : '달라붙기 꺼짐'} active={snap} disabled={!tl} onClick={toggleSnap}>
          <Magnet size={15} />
        </Button>
        <span className="mx-1 h-4 w-px bg-line" />
        <Button label="재생 위치를 구간 시작으로" shortcut="[" disabled={!tl} onClick={() => setMark('in')}>
          <span className="px-1">시작</span>
        </Button>
        <TimeField label="구간 시작 시간" value={shown?.in ?? null} disabled={!tl} onCommit={(ms) => typeMark('in', ms)} />
        <Button label="재생 위치를 구간 끝으로" shortcut="]" disabled={!tl} onClick={() => setMark('out')}>
          <span className="px-1">끝</span>
        </Button>
        <TimeField label="구간 끝 시간" value={shown?.out ?? null} disabled={!tl} onCommit={(ms) => typeMark('out', ms)} />
        <Button
          label={editingSegment
            ? (canCommit ? '바꾼 구간을 추출 목록에 적용' : '구간을 바꾸면 적용할 수 있습니다')
            : '표시한 구간을 추출 목록에 추가'}
          shortcut="Enter"
          variant={canCommit ? 'primary' : 'plain'}
          disabled={!canCommit}
          onClick={() => void commitMarks()}
        >
          <ListPlus size={16} />
          <span className="pr-1">{editingSegment ? '구간 수정 적용' : '목록에 추가'}</span>
        </Button>
        {(marks.in !== null || marks.out !== null) && (
          <Button label="구간 표시 지우기" shortcut="Esc" onClick={clearMarks}>
            <X size={15} />
          </Button>
        )}
        <span className="ml-auto min-w-0 truncate pl-2 text-xs text-ink-3">
          {tl && '휠로 확대, 클립을 끌어 순서 바꾸기, 구간 깃발을 끌어 조정, 아래 줄은 자막' + (fileLane ? ', 맨 아래 줄은 파일 자막' : '')}
        </span>
      </div>
      <ContextMenu.Root>
        <ContextMenu.Trigger asChild disabled={!tl}>
          <div ref={wrapRef}>
            <canvas
              ref={canvasRef}
              style={{ width, height: HEIGHT, display: 'block', touchAction: 'none' }}
              onPointerDown={onPointerDown}
              onPointerMove={onPointerMove}
              onPointerUp={onPointerUp}
              onPointerCancel={onPointerUp}
              onWheel={onWheel}
            />
          </div>
        </ContextMenu.Trigger>
        <ContextMenu.Portal>
          <ContextMenu.Content className="z-50 min-w-44 rounded-xl border border-line bg-paper p-1 shadow-soft">
            <ContextMenu.Item className={menuItem} onSelect={() => void splitAtPlayhead()}>
              <Scissors size={15} /> 재생 위치에서 자르기
            </ContextMenu.Item>
            <ContextMenu.Item
              className={menuItem}
              disabled={!selectedClip}
              onSelect={() => selectedClip && void addClipToExtract(selectedClip)}
            >
              <ListPlus size={15} /> 이 클립을 추출 목록에 추가
            </ContextMenu.Item>
            <ContextMenu.Item
              className={`${menuItem} text-danger`}
              disabled={!selectedClip || clips.length <= 1}
              onSelect={() => void deleteSelected()}
            >
              <Trash2 size={15} /> 클립 삭제
            </ContextMenu.Item>
          </ContextMenu.Content>
        </ContextMenu.Portal>
      </ContextMenu.Root>
      {zoom > 1 && (
        <div
          className="overflow-x-auto"
          onScroll={(e) => setScrollX(e.currentTarget.scrollLeft)}
          ref={(el) => { if (el && Math.abs(el.scrollLeft - scrollX) > 1) el.scrollLeft = scrollX }}
        >
          <div style={{ width: contentW + 2 * PAD, height: 1 }} />
        </div>
      )}
    </div>
  )
}

/**
 * A time on the timeline (a range mark, a subtitle's start or end), editable by typing (SS, MM:SS.mmm, HH:MM:SS.mmm). Applies
 * on Enter or when focus leaves; text that isn't a time, or a refused time, goes
 * back to the current value. Esc abandons the edit.
 */
export function TimeField({ label, value, disabled, onCommit }: {
  label: string
  /** timeline ms; null = not set */
  value: number | null
  disabled: boolean
  onCommit: (ms: number) => boolean
}) {
  const current = value === null ? '' : formatClock(value)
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
    if (text === null || text.trim() === '' || text === current) return
    const ms = parseTime(text)
    if (ms !== null) onCommit(ms)
  }

  return (
    <input
      aria-label={label}
      title={`${label} (직접 입력 가능)`}
      placeholder="—"
      disabled={disabled}
      value={draft ?? current}
      onFocus={(e) => e.currentTarget.select()}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={finish}
      onKeyDown={(e) => {
        if (e.key === 'Escape') abandoned.current = true
        if (e.key === 'Enter' || e.key === 'Escape') e.currentTarget.blur()
      }}
      className="tnum h-7 w-[6.2rem] rounded-md border border-line bg-white px-1 text-center outline-none focus:border-accent disabled:opacity-40"
    />
  )
}
