import { AnimatePresence, motion } from 'motion/react'
import { CircleCheck, FolderOpen, TriangleAlert, X } from 'lucide-react'
import { formatShort } from '../../../core/time'
import { api } from '../lib/api'
import { useStore } from '../store'
import Button from './Button'

const CARD = 'fixed bottom-10 right-4 z-40 w-96 rounded-2xl border border-line bg-paper p-4 shadow-soft'
const MOTION = {
  initial: { opacity: 0, y: 16, scale: 0.98 },
  animate: { opacity: 1, y: 0, scale: 1 },
  exit: { opacity: 0, y: 8 },
  transition: { duration: 0.25, ease: [0.22, 1, 0.36, 1] as const },
}

/**
 * The card in the bottom-right corner: progress while files are being written
 * (with cancel), then the result until dismissed. Shared by every export.
 */
export default function Notice() {
  const progress = useStore((s) => s.progress)
  const notice = useStore((s) => s.notice)
  const { dismissNotice, cancelExport } = useStore.getState()
  const percent = Math.round((progress?.fraction ?? 0) * 100)

  return (
    <AnimatePresence mode="wait">
      {progress ? (
        <motion.div key="progress" role="status" {...MOTION} className={`${CARD} space-y-2`}>
          <div className="flex items-baseline justify-between gap-2">
            <span className="truncate font-bold">
              {progress.total > 1 && <span className="tnum">{progress.index + 1}/{progress.total} </span>}
              {progress.title}
            </span>
            <span className="tnum shrink-0">{percent}%</span>
          </div>
          <div className="h-2 overflow-hidden rounded-full bg-line" role="progressbar" aria-valuenow={percent} aria-valuemin={0} aria-valuemax={100}>
            <motion.div className="h-full rounded-full bg-accent" animate={{ width: `${percent}%` }} transition={{ ease: 'linear', duration: 0.15 }} />
          </div>
          <div className="flex items-center justify-between">
            <span className="tnum text-xs text-ink-2">
              경과 {formatShort(progress.elapsedMs)}{progress.etaMs > 0 && `, 남은 시간 약 ${formatShort(progress.etaMs)}`}
            </span>
            <Button outlined label="작업 취소" variant="danger" onClick={() => void cancelExport()}>
              <span className="px-1">취소</span>
            </Button>
          </div>
        </motion.div>
      ) : notice && (
        <motion.div key="notice" role="status" {...MOTION} className={CARD}>
          <div className="flex items-start gap-3">
            {notice.tone === 'ok'
              ? <CircleCheck size={20} className="mt-0.5 shrink-0 text-accent" />
              : <TriangleAlert size={20} className="mt-0.5 shrink-0 text-danger" />}
            <div className="min-w-0 flex-1">
              <p className="font-bold">{notice.title}</p>
              {notice.lines.length > 0 && (
                <ul className="mt-1 max-h-40 space-y-0.5 overflow-y-auto text-xs text-ink-2">
                  {notice.lines.map((line) => <li key={line} className="break-words">{line}</li>)}
                </ul>
              )}
              {notice.showFolder && (
                <div className="mt-2 flex">
                  <Button label="저장 폴더 열기" active onClick={() => void api.openOutputDir().then((problem) => problem && useStore.getState().setStatus(problem))}>
                    <FolderOpen size={15} />
                    <span className="pr-1">폴더 열기</span>
                  </Button>
                </div>
              )}
            </div>
            <Button label="닫기" onClick={dismissNotice}>
              <X size={15} />
            </Button>
          </div>
        </motion.div>
      )}
    </AnimatePresence>
  )
}
