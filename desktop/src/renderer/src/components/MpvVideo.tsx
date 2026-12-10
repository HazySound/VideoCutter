import { useEffect, useImperativeHandle, useRef, type Ref } from 'react'
import { PREVIEW_PORT, type PreviewCommand, type PreviewEvent } from '../../../shared/preview'

/** What the Stage needs from whatever shows the video: a <video> element, or MpvVideo. */
export interface PreviewPlayer {
  /** seconds into the source; setting it seeks */
  currentTime: number
  play(): Promise<void>
  pause(): void
}

// The main process hands the page its port once per page load (src/preload/index.ts).
let port: MessagePort | null = null
window.addEventListener('message', (e) => {
  if (e.source === window && e.data === PREVIEW_PORT && e.ports[0]) port = e.ports[0]
})

/** the most pictures are drawn at (the addon's limit) */
const MAX = { width: 1920, height: 1080 }

interface Props {
  ref: Ref<PreviewPlayer>
  sourceId: string
  /** width / height of the picture as it should look */
  aspect: number
  className?: string
  onReady: () => void
  onSeeked: () => void
  onError: () => void
  onClick: () => void
}

/**
 * Stands where the <video> would for files Chromium cannot play: the mpv engine
 * in the main process plays the file (and its sound) and sends each picture
 * here to draw (src/main/mpvPreview.ts).
 */
export default function MpvVideo({ ref, sourceId, aspect, className, onReady, onSeeked, onError, onClick }: Props) {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  /** the moment of the source on screen, seconds */
  const time = useRef(0)
  /** a seek is asked and has not arrived: pictures still coming are from before it */
  const seeking = useRef(false)
  const ended = useRef(false)
  const handlers = useRef({ onReady, onSeeked, onError })
  handlers.current = { onReady, onSeeked, onError }

  const send = (cmd: PreviewCommand): void => port?.postMessage(cmd)

  useImperativeHandle(ref, () => ({
    // past the end reads as "far beyond", so the Stage moves on as it does when a clip runs out
    get currentTime() { return ended.current ? Number.MAX_SAFE_INTEGER : time.current },
    set currentTime(seconds: number) {
      time.current = seconds
      seeking.current = true
      ended.current = false
      send({ op: 'seek', seconds })
    },
    play: () => { send({ op: 'play' }); return Promise.resolve() },
    pause: () => send({ op: 'pause' }),
  }), [])

  useEffect(() => {
    const p = port
    if (!p) return handlers.current.onError()
    time.current = 0
    seeking.current = false
    ended.current = false
    p.onmessage = (e: MessageEvent<PreviewEvent>) => {
      const msg = e.data
      if (msg.ev === 'ready') handlers.current.onReady()
      else if (msg.ev === 'error') handlers.current.onError()
      else if (msg.ev === 'ended') ended.current = true
      else if (msg.ev === 'seeked') {
        seeking.current = false
        handlers.current.onSeeked()
      } else {
        const canvas = canvasRef.current
        if (canvas) {
          if (canvas.width !== msg.width || canvas.height !== msg.height) {
            canvas.width = msg.width
            canvas.height = msg.height
          }
          const pixels = new Uint8ClampedArray(msg.rgba.buffer, msg.rgba.byteOffset, msg.rgba.byteLength)
          canvas.getContext('2d')!.putImageData(new ImageData(pixels, msg.width, msg.height), 0, 0)
        }
        if (!seeking.current) time.current = msg.time
        send({ op: 'ack' })
      }
    }
    send({ op: 'open', sourceId })
    return () => {
      send({ op: 'close' })
      p.onmessage = null
    }
  }, [sourceId])

  // Ask for pictures at the size they are shown (the canvas fills its box; the picture is fitted inside).
  useEffect(() => {
    const canvas = canvasRef.current!
    const fit = (): void => {
      const scale = window.devicePixelRatio || 1
      const boxW = Math.min(canvas.clientWidth * scale, MAX.width)
      const boxH = Math.min(canvas.clientHeight * scale, MAX.height)
      const width = Math.min(boxW, boxH * aspect)
      // even numbers, and never nothing
      const even = (n: number): number => Math.max(2, Math.round(n / 2) * 2)
      send({ op: 'size', width: even(width), height: even(width / aspect) })
    }
    const observer = new ResizeObserver(fit)
    observer.observe(canvas)
    return () => observer.disconnect()
  }, [aspect, sourceId])

  return <canvas ref={canvasRef} className={className} onClick={onClick} />
}
