import { useEffect, useState } from 'react'
import { AlertDialog } from 'radix-ui'
import { LoaderCircle } from 'lucide-react'
import { api, onEvent } from '../lib/api'
import { useStore } from '../store'
import { DIALOG_BUTTON, DIALOG_OVERLAY, DIALOG_PANEL } from './controls'

/**
 * The one window about versions: "looking…", "this is the latest", or "a new version
 * is out" with what changed and whether to update now. Once the update starts it
 * can't be closed — it covers the window until the installer takes over.
 */
export default function UpdateDialog() {
  const offer = useStore((s) => s.update)
  const open = useStore((s) => s.updateOpen)
  const check = useStore((s) => s.updateCheck)
  const version = useStore((s) => s.version)
  const exporting = useStore((s) => s.progress !== null)
  const { setUpdateOpen } = useStore.getState()
  /** null = not updating; a number = downloading, in percent; 'installing' = handing over to the installer */
  const [stage, setStage] = useState<null | number | 'installing'>(null)
  const [problem, setProblem] = useState('')

  useEffect(() => onEvent('updateProgress', (percent) =>
    setStage((now) => (typeof now === 'number' ? (percent >= 100 ? 'installing' : percent) : now))), [])

  const busy = stage !== null
  const checking = !offer && check === 'checking'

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

  const title = offer ? `새 버전 ${offer.version}이 나왔습니다`
    : checking ? '새 버전이 있는지 확인하는 중입니다'
      : check ?? ''
  const about = !offer ? null
    : stage === null ? '지금 업데이트하면 프로그램이 잠깐 꺼졌다가 새 버전으로 다시 켜집니다. 하던 작업은 저장됩니다.'
      : stage === 'installing' ? '다 받았습니다. 프로그램을 닫고 설치를 시작합니다. 설치 창이 뜰 때까지 잠시 걸릴 수 있으니 기다려 주세요.'
        : '새 버전을 내려받는 중입니다. 끝날 때까지 기다려 주세요.'

  return (
    <AlertDialog.Root open={open && (!!offer || check !== null)} onOpenChange={(next) => { if (!busy) setUpdateOpen(next) }}>
      <AlertDialog.Portal>
        <AlertDialog.Overlay className={DIALOG_OVERLAY} />
        <AlertDialog.Content className={DIALOG_PANEL} onEscapeKeyDown={(e) => { if (busy) e.preventDefault() }}>
          <AlertDialog.Title className="flex items-center gap-2 text-lg font-bold">
            {checking && <LoaderCircle size={20} className="shrink-0 animate-spin text-accent" />}
            {title}
          </AlertDialog.Title>
          <AlertDialog.Description className="mt-1 text-ink-2">
            지금 버전은 {version}입니다.{about && ` ${about}`}
          </AlertDialog.Description>

          {offer && stage === null && offer.notes && (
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
              <p className="tnum mt-1 flex items-center justify-end gap-1.5 text-ink-2">
                {stage === 'installing' && <LoaderCircle size={15} className="animate-spin" />}
                {stage === 'installing' ? '설치 준비 중' : `${Math.round(stage)}%`}
              </p>
            </div>
          )}

          {problem && <p className="mt-3 text-danger">{problem}</p>}
          {offer && stage === null && exporting && <p className="mt-3 text-ink-2">내보내기가 끝난 뒤에 업데이트할 수 있습니다.</p>}

          {!busy && (
            <div className="mt-5 flex justify-end gap-2">
              <AlertDialog.Cancel className={`${DIALOG_BUTTON} bg-raised hover:bg-line`}>{offer ? '나중에' : '닫기'}</AlertDialog.Cancel>
              {offer && (
                <button type="button" disabled={exporting} className={`${DIALOG_BUTTON} bg-accent text-white hover:brightness-110`} onClick={start}>
                  지금 업데이트
                </button>
              )}
            </div>
          )}
        </AlertDialog.Content>
      </AlertDialog.Portal>
    </AlertDialog.Root>
  )
}
