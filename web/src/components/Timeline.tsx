import { useCallback, useEffect, useRef, useState } from 'react'
import { useStore } from '../store'
import { clipDuration, formatShort, totalDuration } from '../lib/time'
import { SOURCE_COLORS } from './MediaBin'

/*
 * Canvas timeline (rules carried over from the CTk clip bar):
 *  - ruler strip on top: click/drag scrubs; dragging the playhead scrubs too
 *  - clip click = select only (playhead does not move); drag ≥6px = reorder
 *  - wheel = zoom around the cursor (×1.2, 1..80); Shift+wheel = pan
 *  - snap: playhead sticks to clip edges + subtitle edges within 10px
 */
const RULER_H = 24
const CLIP_H = 56
const SUB_H = 12
const PAD = 8
const GAP = 2
const SNAP_PX = 10
const DRAG_PX = 6
const TICK_STEPS = [100, 200, 500, 1000, 2000, 5000, 10000, 15000, 30000, 60000, 120000, 300000, 600000]
const HEIGHT = RULER_H + 10 + CLIP_H + 6 + SUB_H + 10

type Drag =
  | { kind: 'scrub' }
  | { kind: 'clip'; id: string; startX: number; moved: boolean; insertAt: number }
  | null

function cssVar(name: string): string {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim() || '#888'
}

export default function Timeline() {
  const wrapRef = useRef<HTMLDivElement>(null)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const { project, playhead, seekTo, selectedClip, selectClip, snap, moveClip, playing, setPlaying } = useStore()
  const [zoom, setZoom] = useState(1)
  const [scrollX, setScrollX] = useState(0)
  const [width, setWidth] = useState(800)
  const dragRef = useRef<Drag>(null)
  const [insertLine, setInsertLine] = useState<number | null>(null)

  const clips = project.clips
  const duration = Math.max(1, totalDuration(clips))
  const contentW = (width - 2 * PAD) * zoom
  const pxPerMs = contentW / duration
  const msToX = useCallback((ms: number) => PAD + ms * pxPerMs - scrollX, [pxPerMs, scrollX])
  const xToMs = useCallback((x: number) => (x - PAD + scrollX) / pxPerMs, [pxPerMs, scrollX])

  // Size to the container.
  useEffect(() => {
    const el = wrapRef.current
    if (!el) return
    const ro = new ResizeObserver(() => setWidth(el.clientWidth))
    ro.observe(el)
    setWidth(el.clientWidth)
    return () => ro.disconnect()
  }, [])

  // Clamp scroll when zoom/width change.
  useEffect(() => {
    const max = Math.max(0, contentW - (width - 2 * PAD))
    if (scrollX > max) setScrollX(max)
  }, [contentW, width, scrollX])

  // Keep the playhead visible while playing.
  useEffect(() => {
    if (!playing) return
    const x = msToX(playhead)
    if (x < PAD || x > width - PAD) {
      setScrollX(Math.max(0, Math.min(playhead * pxPerMs - (width - 2 * PAD) * 0.2, contentW - (width - 2 * PAD))))
    }
  }, [playhead, playing, msToX, width, pxPerMs, contentW])

  const snapMs = useCallback((ms: number): number => {
    if (!snap) return ms
    const cands: number[] = [0, duration]
    let acc = 0
    for (const c of clips) { cands.push(acc); acc += clipDuration(c) }
    for (const s of project.subtitles) { cands.push(s.start, s.end) }
    let best = ms
    let bestD = SNAP_PX / pxPerMs
    for (const c of cands) {
      const d = Math.abs(c - ms)
      if (d < bestD) { bestD = d; best = c }
    }
    return best
  }, [snap, duration, clips, project.subtitles, pxPerMs])

  const clipAtX = (x: number): number => {
    const ms = xToMs(x)
    let acc = 0
    for (let i = 0; i < clips.length; i++) {
      const d = clipDuration(clips[i])
      if (ms >= acc && ms < acc + d) return i
      acc += d
    }
    return -1
  }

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
    if (!cv) return
    const dpr = window.devicePixelRatio || 1
    cv.width = Math.floor(width * dpr)
    cv.height = Math.floor(HEIGHT * dpr)
    const g = cv.getContext('2d')!
    g.setTransform(dpr, 0, 0, dpr, 0, 0)
    const ink = cssVar('--color-ink'), ink2 = cssVar('--color-ink-2'), ink3 = cssVar('--color-ink-3')
    const line = cssVar('--color-line'), accent = cssVar('--color-accent'), subC = cssVar('--color-sub')
    const srcColors = SOURCE_COLORS.map(cssVar)
    g.clearRect(0, 0, width, HEIGHT)
    g.font = '11px Pretendard, sans-serif'

    // ruler
    const target = 90 / pxPerMs
    const step = TICK_STEPS.find((s) => s >= target) ?? TICK_STEPS[TICK_STEPS.length - 1]
    const first = Math.floor(xToMs(0) / step) * step
    g.fillStyle = ink3
    g.textBaseline = 'alphabetic'
    for (let t = Math.max(0, first); t <= duration; t += step) {
      const x = msToX(t)
      if (x < -40 || x > width + 40) continue
      g.fillStyle = line
      g.fillRect(Math.round(x), RULER_H - 6, 1, 6)
      g.fillStyle = ink2
      g.fillText(formatShort(t), Math.round(x) + 3, RULER_H - 9)
      const minor = step / 5
      for (let k = 1; k < 5; k++) {
        const mx = msToX(t + minor * k)
        g.fillStyle = line
        g.fillRect(Math.round(mx), RULER_H - 3, 1, 3)
      }
    }
    g.fillStyle = line
    g.fillRect(0, RULER_H, width, 1)

    // clips
    const clipY = RULER_H + 10
    let acc = 0
    const srcIndex = new Map(project.sources.map((s, i) => [s.id, i]))
    clips.forEach((c) => {
      const d = clipDuration(c)
      const x0 = msToX(acc), x1 = msToX(acc + d)
      acc += d
      if (x1 < 0 || x0 > width) return
      const col = srcColors[(srcIndex.get(c.source_id) ?? 0) % srcColors.length]
      const w = Math.max(1, x1 - x0 - GAP)
      g.fillStyle = col
      g.globalAlpha = c.id === selectedClip ? 1 : 0.72
      roundRect(g, x0, clipY, w, CLIP_H, 3)
      g.fill()
      g.globalAlpha = 1
      if (c.id === selectedClip) {
        g.strokeStyle = ink
        g.lineWidth = 2
        roundRect(g, x0 + 1, clipY + 1, w - 2, CLIP_H - 2, 3)
        g.stroke()
      }
      if (w > 44) {
        g.fillStyle = 'rgba(0,0,0,0.55)'
        g.fillText(formatShort(d), x0 + 6, clipY + CLIP_H - 8)
      }
    })

    // subtitle bands
    const subY = clipY + CLIP_H + 6
    g.fillStyle = subC
    for (const s of project.subtitles) {
      const x0 = msToX(s.start), x1 = msToX(s.end)
      if (x1 < 0 || x0 > width) continue
      g.globalAlpha = s.id === project.selected_sub ? 1 : 0.7
      roundRect(g, x0, subY, Math.max(2, x1 - x0 - 1), SUB_H, 2)
      g.fill()
    }
    g.globalAlpha = 1

    // insertion line while reordering
    if (insertLine !== null) {
      g.fillStyle = accent
      g.fillRect(Math.round(msToX(insertLine)) - 1, clipY - 4, 3, CLIP_H + 8)
    }

    // playhead
    const px = Math.round(msToX(playhead))
    if (px >= 0 && px <= width) {
      g.fillStyle = accent
      g.fillRect(px, 0, 2, HEIGHT)
      g.beginPath()
      g.moveTo(px - 5, 0); g.lineTo(px + 7, 0); g.lineTo(px + 1, 7)
      g.closePath()
      g.fill()
    }
  }, [width, clips, project.sources, project.subtitles, project.selected_sub, playhead, selectedClip, msToX, xToMs, pxPerMs, duration, insertLine])

  // --- interaction ---
  const onPointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const rect = e.currentTarget.getBoundingClientRect()
    const x = e.clientX - rect.left, y = e.clientY - rect.top
    e.currentTarget.setPointerCapture(e.pointerId)
    if (e.button === 2) return
    const nearHead = Math.abs(x - msToX(playhead)) <= 5
    if (y <= RULER_H || nearHead) {
      dragRef.current = { kind: 'scrub' }
      if (playing) setPlaying(false)
      seekTo(snapMs(xToMs(x)))
      return
    }
    const i = clipAtX(x)
    if (i >= 0 && y >= RULER_H + 10 && y <= RULER_H + 10 + CLIP_H) {
      selectClip(clips[i].id)
      dragRef.current = { kind: 'clip', id: clips[i].id, startX: x, moved: false, insertAt: i }
    } else {
      selectClip(null)
      dragRef.current = null
    }
  }

  const onPointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const d = dragRef.current
    if (!d) return
    const rect = e.currentTarget.getBoundingClientRect()
    const x = e.clientX - rect.left
    if (d.kind === 'scrub') {
      seekTo(snapMs(Math.max(0, Math.min(xToMs(x), duration))))
    } else {
      if (!d.moved && Math.abs(x - d.startX) < DRAG_PX) return
      d.moved = true
      d.insertAt = insertIndexAt(x)
      let acc = 0
      for (let i = 0; i < d.insertAt; i++) acc += clipDuration(clips[i])
      setInsertLine(acc)
    }
  }

  const onPointerUp = () => {
    const d = dragRef.current
    dragRef.current = null
    setInsertLine(null)
    if (d && d.kind === 'clip' && d.moved) {
      const cur = clips.findIndex((c) => c.id === d.id)
      let target = d.insertAt
      if (target > cur) target -= 1
      if (target !== cur) void moveClip(d.id, target)
    }
  }

  const onWheel = (e: React.WheelEvent<HTMLCanvasElement>) => {
    if (e.shiftKey || (Math.abs(e.deltaX) > Math.abs(e.deltaY))) {
      const delta = e.deltaX || e.deltaY
      setScrollX((s) => Math.max(0, Math.min(s + delta, contentW - (width - 2 * PAD))))
      return
    }
    const rect = e.currentTarget.getBoundingClientRect()
    const x = e.clientX - rect.left
    const msUnder = xToMs(x)
    const factor = e.deltaY < 0 ? 1.2 : 1 / 1.2
    const z = Math.max(1, Math.min(80, zoom * factor))
    const newPxPerMs = ((width - 2 * PAD) * z) / duration
    const newScroll = Math.max(0, msUnder * newPxPerMs - (x - PAD))
    setZoom(z)
    setScrollX(Math.min(newScroll, Math.max(0, (width - 2 * PAD) * z - (width - 2 * PAD))))
  }

  return (
    <div ref={wrapRef} className="border-t border-line bg-panel">
      <canvas
        ref={canvasRef}
        style={{ width, height: HEIGHT, display: 'block', cursor: 'default', touchAction: 'none' }}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        onWheel={onWheel}
        onContextMenu={(e) => e.preventDefault()}
      />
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

function roundRect(g: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  const rr = Math.min(r, w / 2, h / 2)
  g.beginPath()
  g.moveTo(x + rr, y)
  g.lineTo(x + w - rr, y)
  g.quadraticCurveTo(x + w, y, x + w, y + rr)
  g.lineTo(x + w, y + h - rr)
  g.quadraticCurveTo(x + w, y + h, x + w - rr, y + h)
  g.lineTo(x + rr, y + h)
  g.quadraticCurveTo(x, y + h, x, y + h - rr)
  g.lineTo(x, y + rr)
  g.quadraticCurveTo(x, y, x + rr, y)
  g.closePath()
}
