import { useEffect, useState } from 'react'
import { AlertDialog } from 'radix-ui'
import { api, onEvent } from '../lib/api'
import { useStore } from '../store'
import { DIALOG_BUTTON, DIALOG_OVERLAY, DIALOG_PANEL } from './controls'

/**
 * "A new version is out": what changed, and whether to update now. Once the update
 * starts, the dialog can't be closed — it covers the window until the installer takes over.
 */
export default function UpdateDialog() {
  const offer = useStore((s) => s.update)
  const open = useStore((s) => s.updateOpen)
  const exporting = useStore((s) => s.progress !== null)
  const { setUpdateOpen } = useStore.getState()
  /** null = still asking; a number = downloading, in percent; 'installing' = handing over to the installer */
  const [stage, setStage] = useState<null | number | 'installing'>(null)
  const [problem, setProblem] = useState('')

  useEffect(() => onEvent('updateProgress', (percent) =>
    setStage((now) => (typeof now === 'number' ? (percent >= 100 ? 'installing' : percent) : now))), [])

  if (!offer) return null
  const busy = stage !== null

  const start = (): void => {
    setProblem('')
    setStage(0)
    void api.startUpdate().then((failed) => {
      // only a failure comes back: on success the app closes for the installer
      if (failed) {
        setProblem(failed)
        setStage(null)
      }
    })
  }

  return (
    <AlertDialog.Root open={open} onOpenChange={(next) => { if (!busy) setUpdateOpen(next) }}>
      <AlertDialog.Portal>
        <AlertDialog.Overlay className={DIALOG_OVERLAY} />
        <AlertDialog.Content className={DIALOG_PANEL} onEscapeKeyDown={(e) => { if (busy) e.preventDefault() }}>
          <AlertDialog.Title className="text-lg font-bold">새 버전 {offer.version}이 나왔습니다</AlertDialog.Title>
          <AlertDialog.Description className="mt-1 text-ink-2">
            {stage === null && '지금 업데이트하면 프로그램이 잠깐 꺼졌다가 새 버전으로 다시 켜집니다. 하던 작업은 저장됩니다.'}
            {typeof stage === 'number' && '새 버전을 내려받는 중입니다. 끝날 때까지 기다려 주세요.'}
            {stage === 'installing' && '다 받았습니다. 곧 프로그램이 꺼지고 설치 창이 열립니다. 설치가 끝나면 새 버전으로 다시 켜집니다.'}
          </AlertDialog.Description>

          {stage === null && offer.notes && (
            <div className="mt-3">
              <h3 className="mb-1 text-xs font-bold text-ink-2">바뀐 점</h3>
              <p className="max-h-56 overflow-y-auto whitespace-pre-wrap rounded-xl bg-raised px-3 py-2 leading-relaxed">{offer.notes}</p>
            </div>
          )}

          {busy && (
            <div className="mt-4">
              <div
                role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={stage === 'installing' ? 100 : Math.round(stage)}
                className="h-3 overflow-hidden rounded-full bg-raised"
              >
                <div className="h-full rounded-full bg-accent transition-[width] duration-200" style={{ width: `${stage === 'installing' ? 100 : stage}%` }} />
              </div>
              <p className="tnum mt-1 text-right text-ink-2">{stage === 'installing' ? '100%' : `${Math.round(stage)}%`}</p>
            </div>
          )}

          {problem && <p className="mt-3 text-danger">{problem}</p>}
          {stage === null && exporting && <p className="mt-3 text-ink-2">내보내기가 끝난 뒤에 업데이트할 수 있습니다.</p>}

          {stage === null && (
            <div className="mt-5 flex justify-end gap-2">
              <AlertDialog.Cancel className={`${DIALOG_BUTTON} bg-raised hover:bg-line`}>나중에</AlertDialog.Cancel>
              <button type="button" disabled={exporting} className={`${DIALOG_BUTTON} bg-accent text-white hover:brightness-110`} onClick={start}>
                지금 업데이트
              </button>
            </div>
          )}
        </AlertDialog.Content>
      </AlertDialog.Portal>
    </AlertDialog.Root>
  )
}
