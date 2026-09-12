import { useEffect, useRef, useState } from 'react'
import { Pause, Play } from 'lucide-react'
import { api } from '../lib/api'
import { clipStart, formatMs, locate, totalDuration } from '../lib/time'
import { useStore } from '../store'

/**
 * The preview is a seek-sequencer: one <video> plays the source while we map
 * its currentTime onto the edited timeline; at a clip's end we jump to the next
 * clip's in-point. (Multi-source A/B double-buffering comes in phase 4.)
 */
export default function Preview() {
  const videoRef = useRef<HTMLVideoElement>(null)
  const { project, playing, setPlaying, playhead, setPlayhead, seekSeq, setStatus } = useStore()
  const [srcUrl, setSrcUrl] = useState<string>('')
  const [ready, setReady] = useState(false)
  const clipsRef = useRef(project.clips)
  clipsRef.current = project.clips
  const playingRef = useRef(playing)
  playingRef.current = playing
  const seekingRef = useRef(false)

  // Load the primary source's playable URL whenever the project (video) changes.
  useEffect(() => {
    let cancelled = false
    setReady(false)
    if (!project.loaded || !project.primary_id) { setSrcUrl(''); return }
    api.media_url(project.primary_id).then((r) => {
      if (cancelled) return
      if (r.error) { setStatus(r.error); setSrcUrl(''); return }
      setSrcUrl(r.url ?? '')
    })
    return () => { cancelled = true }
  }, [project.video_id, project.primary_id, project.loaded, setStatus])

  // External seek (timeline scrub, keys, edits): position the video.
  useEffect(() => {
    const v = videoRef.current
    if (!v || !ready) return
    const loc = locate(clipsRef.current, playhead)
    if (!loc) return
    const t = loc.sourceMs / 1000
    if (Math.abs(v.currentTime - t) > 0.004) {
      seekingRef.current = true
      v.currentTime = t
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [seekSeq, ready])

  // Play / pause requests.
  useEffect(() => {
    const v = videoRef.current
    if (!v || !ready) return
    if (playing) {
      const clips = clipsRef.current
      const dur = totalDuration(clips)
      if (useStore.getState().playhead >= dur - 1) {   // at the end: start over
        useStore.getState().seekTo(0)
      }
      v.play().catch(() => setPlaying(false))
    } else {
      v.pause()
    }
  }, [playing, ready, setPlaying])

  // Sequencer loop while playing.
  useEffect(() => {
    const v = videoRef.current
    if (!v) return
    let raf = 0
    const tick = () => {
      if (playingRef.current && !seekingRef.current) {
        const clips = clipsRef.current
        const cur = locate(clips, useStore.getState().playhead)
        if (cur) {
          const c = clips[cur.index]
          const srcMs = v.currentTime * 1000
          if (srcMs >= c.src_out_ms - 1 || srcMs < c.src_in_ms - 500) {
            // reached this clip's out point: jump to the next clip (or stop)
            if (cur.index + 1 < clips.length) {
              const n = clips[cur.index + 1]
              seekingRef.current = true
              v.currentTime = n.src_in_ms / 1000
              setPlayhead(clipStart(clips, cur.index + 1))
            } else {
              v.pause()
              setPlaying(false)
              setPlayhead(totalDuration(clips))
            }
          } else {
            setPlayhead(clipStart(clips, cur.index) + (srcMs - c.src_in_ms))
          }
        }
      }
      raf = requestAnimationFrame(tick)
    }
    raf = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(raf)
  }, [setPlayhead, setPlaying])

  const dur = totalDuration(project.clips)
  const canvas = project.canvas
  const clipCount = project.clips.length
  const curClip = locate(project.clips, playhead)?.index

  return (
    <section className="flex min-w-0 flex-1 flex-col bg-bg">
      <div className="relative flex min-h-0 flex-1 items-center justify-center p-4">
        {srcUrl ? (
          <video
            ref={videoRef}
            src={srcUrl}
            preload="auto"
            playsInline
            className="max-h-full max-w-full bg-black shadow-[0_0_0_1px_var(--color-line)]"
            style={canvas ? { aspectRatio: `${canvas.width} / ${canvas.height}` } : undefined}
            onLoadedMetadata={() => { setReady(true) }}
            onSeeked={() => { seekingRef.current = false }}
            onError={() => setStatus('이 영상을 재생할 수 없습니다.')}
          />
        ) : (
          <div className="grid aspect-video max-h-full w-full max-w-4xl place-items-center border border-line text-ink-3">
            {project.loaded ? '미리보기를 준비하는 중…' : '영상을 열어 시작하세요'}
          </div>
        )}
      </div>
      <div className="flex h-12 items-center gap-3 border-t border-line px-4">
        <button
          onClick={() => setPlaying(!playing)}
          disabled={!ready}
          title="재생/일시정지 (Space)"
          className="grid h-8 w-8 place-items-center rounded-md bg-raised hover:bg-line disabled:opacity-40"
        >
          {playing ? <Pause size={15} /> : <Play size={15} className="translate-x-px" />}
        </button>
        <span className="tnum text-xl leading-none">{formatMs(playhead)}</span>
        <span className="tnum text-ink-2">/ {formatMs(dur)}</span>
        <div className="flex-1" />
        {project.loaded && (
          <span className="tnum text-ink-2">
            클립 {curClip !== undefined ? curClip + 1 : '-'} / {clipCount}
            {canvas && <> · {canvas.width}×{canvas.height}</>}
          </span>
        )}
      </div>
    </section>
  )
}
