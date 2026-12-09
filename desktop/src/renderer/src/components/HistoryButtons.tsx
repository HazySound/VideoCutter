import { useState } from 'react'
import { AlertDialog, Dialog } from 'radix-ui'
import { History, RotateCcw } from 'lucide-react'
import type { BackupEntry, BackupKind } from '../../../shared/api'
import { api } from '../lib/api'
import { useStore } from '../store'
import Button from './Button'

const TEXT: Record<BackupKind, { reset: string; ask: string; restoreTitle: string }> = {
  timeline: { reset: '작업 초기화', ask: '자르고 붙인 작업을 초기화할까요?', restoreTitle: '백업에서 복원: 자르고 붙이기' },
  segments: { reset: '목록 초기화', ask: '추출 목록을 초기화할까요?', restoreTitle: '백업에서 복원: 추출 목록' },
}

export const DIALOG_OVERLAY = 'fixed inset-0 z-50 bg-ink/30'
export const DIALOG_PANEL = 'fixed left-1/2 top-1/2 z-50 w-[28rem] -translate-x-1/2 -translate-y-1/2 rounded-2xl border border-line bg-paper p-5 shadow-soft outline-none'
export const DIALOG_BUTTON = 'h-9 rounded-lg px-4 font-bold transition disabled:opacity-35'

/**
 * "Reset" and "restore" for one kind of work (the edit, or the extract list).
 * Resetting asks first and backs up what was there; restoring picks a backup.
 */
export default function HistoryButtons({ kind, canReset }: { kind: BackupKind; canReset: boolean }) {
  const busy = useStore((s) => s.progress !== null)
  const { resetWork, restoreWork } = useStore.getState()
  const text = TEXT[kind]
  /** null = the restore dialog is closed */
  const [backups, setBackups] = useState<BackupEntry[] | null>(null)
  const [picked, setPicked] = useState('')
  const [asking, setAsking] = useState(false)

  const openRestore = async (): Promise<void> => {
    const list = await api.listBackups(kind)
    setBackups(list)
    setPicked(list[0]?.name ?? '')
  }
  const restore = (name: string): void => {
    setBackups(null)
    if (name) void restoreWork(kind, name)
  }

  return (
    <div className="flex">
      <Button label={text.reset} disabled={!canReset || busy} onClick={() => setAsking(true)}>
        <RotateCcw size={15} />
      </Button>
      <AlertDialog.Root open={asking} onOpenChange={setAsking}>
        <AlertDialog.Portal>
          <AlertDialog.Overlay className={DIALOG_OVERLAY} />
          <AlertDialog.Content className={DIALOG_PANEL}>
            <AlertDialog.Title className="font-bold">{text.ask}</AlertDialog.Title>
            <AlertDialog.Description className="mt-1 text-ink-2">
              지금 상태는 자동으로 백업되어, 옆의 복원 버튼으로 다시 불러올 수 있습니다.
            </AlertDialog.Description>
            <div className="mt-5 flex justify-end gap-2">
              <AlertDialog.Cancel className={`${DIALOG_BUTTON} bg-raised hover:bg-line`}>취소</AlertDialog.Cancel>
              <AlertDialog.Action className={`${DIALOG_BUTTON} bg-danger text-white hover:brightness-110`} onClick={() => void resetWork(kind)}>
                초기화
              </AlertDialog.Action>
            </div>
          </AlertDialog.Content>
        </AlertDialog.Portal>
      </AlertDialog.Root>

      <Button label="백업에서 복원" disabled={busy} onClick={() => void openRestore()}>
        <History size={15} />
      </Button>
      <Dialog.Root open={backups !== null} onOpenChange={(open) => { if (!open) setBackups(null) }}>
        <Dialog.Portal>
          <Dialog.Overlay className={DIALOG_OVERLAY} />
          <Dialog.Content className={DIALOG_PANEL}>
            <Dialog.Title className="font-bold">{text.restoreTitle}</Dialog.Title>
            <Dialog.Description className="mt-1 text-ink-2">
              {backups?.length ? '복원할 백업을 고르세요. 최근 것이 위에 있습니다.' : '저장된 백업이 없습니다.'}
            </Dialog.Description>
            {!!backups?.length && (
              <ul role="listbox" aria-label="백업 목록" className="mt-3 max-h-56 space-y-0.5 overflow-y-auto rounded-xl bg-raised p-1">
                {backups.map((b) => (
                  <li key={b.name}>
                    <button
                      type="button"
                      role="option"
                      aria-selected={b.name === picked}
                      onClick={() => setPicked(b.name)}
                      onDoubleClick={() => restore(b.name)}
                      className={`tnum w-full rounded-lg px-3 py-1.5 text-left ${b.name === picked ? 'bg-accent text-white' : 'hover:bg-line'}`}
                    >
                      {b.label}
                    </button>
                  </li>
                ))}
              </ul>
            )}
            <div className="mt-5 flex justify-end gap-2">
              <Dialog.Close className={`${DIALOG_BUTTON} bg-raised hover:bg-line`}>{backups?.length ? '취소' : '닫기'}</Dialog.Close>
              {!!backups?.length && (
                <button type="button" className={`${DIALOG_BUTTON} bg-accent text-white hover:brightness-110`} disabled={!picked} onClick={() => restore(picked)}>
                  복원
                </button>
              )}
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    </div>
  )
}
