import { useEffect, useRef, useState } from 'react'
import { AnimatePresence, motion } from 'motion/react'
import { ChevronLeft, ChevronRight, FolderOpen, Pause, Play, Rewind, FastForward } from 'lucide-react'
import { clipStart, effectiveCanvas, locate, totalDuration } from '../../../core/timeline'
import { formatMs } from '../../../core/time'
import { api } from '../lib/api'
import { useStore } from '../store'
import Button from './Button'
import MpvVideo, { type PreviewPlayer } from './MpvVideo'
import SubtitleOverlay from './SubtitleOverlay'

/** choices for how far ← / → move, in seconds */
const SEEK_STEPS = [1, 3, 5, 10, 30, 60]

/**
 * The preview. It is a seek-sequencer: one <video> (or, for files Chromium cannot
 * play, an MpvVideo standing in for it) plays the source file while
 * we map its currentTime onto the edited timeline; when playback reaches a
 * clip's out-point we jump to the next clip's in-point. Nothing is rendered
 * until export, so edits show instantly.
 */
export default function Stage() {
  const videoRef = useRef<PreviewPlayer>(null)
  const project = useStore((s) => s.project)
  const playing = useStore((s) => s.playing)
  const playhead = useStore((s) => s.playhead)
  const seekSeq = useStore((s) => s.seekSeq)
  const seekStepMs = useStore((s) => s.seekStepMs)
  const { setPlaying, setPlayhead, seekTo, setStatus, openVideo, setSeekStep } = useStore.getState()
  const [srcUrl, setSrcUrl] = useState('')
  /** this video is played by mpv, not by a <video> */
  const [useMpv, setUseMpv] = useState(false)
  const [ready, setReady] = useState(false)
  /** true between asking the video to seek and it arriving — playback math pauses meanwhile */
  const seeking = useRef(false)
  /** this video already fell back to a converted copy once */
  const triedConverting = useRef(false)

  const clips = project?.timeline.clips ?? []
  const duration = totalDuration(clips)
  const primaryId = project?.timeline.primary
  const videoId = project?.videoId
  const canvas = project ? effectiveCanvas(project.timeline) : null

  // A new video: ask the main process for something the <video> can play.
  useEffect(() => {
    let stale = false
    setReady(false)
    setSrcUrl('')
    setUseMpv(false)
    triedConverting.current = false
    if (!primaryId) return
    void api.mediaUrl(primaryId).then((r) => {
      if (stale) return
      if (!r.ok) setStatus(r.error)
      else if ('mpv' in r) setUseMpv(true)
      else setSrcUrl(r.url)
    })
    return () => { stale = true }
  }, [videoId, primaryId, setStatus])

  // The user moved the playhead (timeline, keys, an edit): put the video there.
  useEffect(() => {
    const v = videoRef.current
    const s = useStore.getState()
    const loc = locate(s.project?.timeline.clips ?? [], s.playhead)
    if (!v || !ready || !loc) return
    const t = loc.sourceMs / 1000
    if (Math.abs(v.currentTime - t) > 0.004) {
      seeking.current = true
      v.currentTime = t
    }
  }, [seekSeq, ready])

  // Play / pause.
  useEffect(() => {
    const v = videoRef.current
    if (!v || !ready) return
    if (!playing) {
      v.pause()
      return
    }
    const s = useStore.getState()
    if (s.playhead >= totalDuration(s.project?.timeline.clips ?? []) - 1) s.seekTo(0) // at the end: start over
    v.play().catch(() => setPlaying(false))
  }, [playing, ready, setPlaying])

  // While playing: follow the video, hopping from clip to clip.
  useEffect(() => {
    if (!playing) return
    let raf = 0
    const tick = (): void => {
      raf = requestAnimationFrame(tick)
      const v = videoRef.current
      const s = useStore.getState()
      const list = s.project?.timeline.clips ?? []
      const cur = locate(list, s.playhead)
      if (!v || !cur || seeking.current) return
      const clip = list[cur.index]
      const srcMs = v.currentTime * 1000
      if (srcMs < clip.src_out_ms - 1 && srcMs >= clip.src_in_ms - 500) {
        setPlayhead(clipStart(list, cur.index) + Math.max(0, srcMs - clip.src_in_ms))
      } else if (cur.index + 1 < list.length) {
        seeking.current = true
        v.currentTime = list[cur.index + 1].src_in_ms / 1000
        setPlayhead(clipStart(list, cur.index + 1))
      } else {
        setPlaying(false)
        setPlayhead(totalDuration(list))
      }
    }
    raf = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(raf)
  }, [playing, setPlayhead, setPlaying])

  const frameMs = 1000 / (project?.timeline.fps || 30)

  return (
    <section className="flex min-w-0 flex-1 flex-col">
      <div className="min-h-0 flex-1 p-4 pb-2">
        <div className="relative grid h-full place-items-center overflow-hidden rounded-2xl bg-mat shadow-soft">
          {srcUrl && (
            <video
              ref={(el) => { videoRef.current = el }}
              src={srcUrl}
              preload="auto"
              playsInline
              className="h-full w-full object-contain"
              onLoadedMetadata={() => setReady(true)}
              onSeeked={() => { seeking.current = false }}
              onClick={() => useStore.getState().selectCue(null)}
              onError={() => {
                // This PC can't play the file as it is (e.g. no decoder for it): ask once for a converted copy.
                if (triedConverting.current || !primaryId) return setStatus('이 영상을 재생할 수 없습니다.')
                triedConverting.current = true
                setReady(false)
                void api.mediaUrl(primaryId, true).then((r) => {
                  if (useStore.getState().project?.timeline.primary !== primaryId) return
                  if (!r.ok) setStatus(r.error)
                  else if ('mpv' in r) { setSrcUrl(''); setUseMpv(true) }
                  else setSrcUrl(r.url)
                })
              }}
            />
          )}
          {useMpv && primaryId && canvas && (
            <MpvVideo
              ref={videoRef}
              sourceId={primaryId}
              aspect={canvas.width / canvas.height}
              className="h-full w-full object-contain"
              onReady={() => setReady(true)}
              onSeeked={() => { seeking.current = false }}
              onClick={() => useStore.getState().selectCue(null)}
              onError={() => setStatus('이 영상을 재생할 수 없습니다.')}
            />
          )}
          {ready && <SubtitleOverlay />}
          <AnimatePresence>
            {!project && (
              <motion.div
                key="empty"
                initial={{ opacity: 0, y: 8 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0 }}
                transition={{ duration: 0.35, ease: [0.22, 1, 0.36, 1] }}
                className="absolute inset-0 grid place-items-center"
              >
                <div className="flex flex-col items-center gap-4 text-center text-paper">
                  <p className="text-lg">영상을 여기에 끌어다 놓으세요</p>
                  <motion.button
                    type="button"
                    whileTap={{ scale: 0.96 }}
                    onClick={() => void openVideo()}
                    className="flex items-center gap-2 rounded-xl bg-paper px-5 py-2.5 font-bold text-ink shadow-soft transition-colors hover:bg-white"
                  >
                    <FolderOpen size={18} />
                    영상 열기
                  </motion.button>
                  <button
                    type="button"
                    title="예전 VideoCutter 프로그램 폴더를 고르면, 영상마다 해 둔 편집·추출 목록·자막과 저장 위치 설정을 이 프로그램으로 복사합니다. 예전 폴더는 그대로 남습니다."
                    onClick={() => void useStore.getState().importOldData()}
                    className="mt-3 text-paper/60 underline underline-offset-4 transition-colors hover:text-paper"
                  >
                    예전 프로그램의 작업 기록 가져오기
                  </button>
                </div>
              </motion.div>
            )}
            {project && !ready && (
              <motion.p
                key="loading"
                initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}
                className="absolute text-paper/70"
              >
                미리보기를 준비하는 중…
              </motion.p>
            )}
          </AnimatePresence>
        </div>
      </div>

      <div className="flex h-14 shrink-0 items-center gap-1 px-5">
        <div className="tnum flex min-w-0 flex-1 basis-0 items-baseline gap-2 overflow-hidden whitespace-nowrap">
          <span className="text-xl font-bold leading-none">{formatMs(playhead)}</span>
          <span className="text-ink-3">/ {formatMs(duration)}</span>
        </div>
        <div className="flex shrink-0 items-center justify-center gap-1">
          <Button label={`${seekStepMs / 1000}초 뒤로`} shortcut="←" disabled={!ready} onClick={() => seekTo(playhead - seekStepMs)}>
            <Rewind size={17} />
          </Button>
          <Button label="한 프레임 뒤로" shortcut="," disabled={!ready} onClick={() => seekTo(playhead - frameMs)}>
            <ChevronLeft size={18} />
          </Button>
          <motion.button
            type="button"
            aria-label={playing ? '일시정지' : '재생'}
            disabled={!ready}
            whileTap={{ scale: 0.92 }}
            onClick={() => setPlaying(!playing)}
            className="mx-1 grid h-10 w-10 place-items-center rounded-full bg-accent text-white shadow-soft transition hover:brightness-110 disabled:opacity-35"
          >
            {playing ? <Pause size={18} fill="currentColor" /> : <Play size={18} fill="currentColor" className="translate-x-px" />}
          </motion.button>
          <Button label="한 프레임 앞으로" shortcut="." disabled={!ready} onClick={() => seekTo(playhead + frameMs)}>
            <ChevronRight size={18} />
          </Button>
          <Button label={`${seekStepMs / 1000}초 앞으로`} shortcut="→" disabled={!ready} onClick={() => seekTo(playhead + seekStepMs)}>
            <FastForward size={17} />
          </Button>
        </div>
        <div className="flex min-w-0 flex-1 basis-0 items-center justify-end gap-2">
          <span className="min-w-0 truncate text-xs text-ink-3" title={canvas ? `${canvas.width}×${canvas.height}, ${Number(canvas.fps.toFixed(2))}fps` : undefined}>
            이동 단위(초)
          </span>
          <div role="radiogroup" aria-label="화살표 키로 이동하는 단위(초)" className="flex shrink-0 rounded-lg bg-raised p-0.5">
            {SEEK_STEPS.map((sec) => (
              <button
                key={sec}
                type="button"
                role="radio"
                aria-checked={seekStepMs === sec * 1000}
                onClick={() => setSeekStep(sec * 1000)}
                className={`tnum h-6 min-w-7 rounded-md px-1 text-xs transition-colors ${seekStepMs === sec * 1000 ? 'bg-paper font-bold shadow-soft' : 'text-ink-2 hover:text-ink'}`}
              >
                {sec}
              </button>
            ))}
          </div>
        </div>
      </div>
    </section>
  )
}
