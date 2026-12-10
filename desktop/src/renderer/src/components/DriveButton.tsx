import { useEffect, useState } from 'react'
import { AlertDialog, Dialog } from 'radix-ui'
import { Cloud, CloudAlert, CloudOff, RefreshCw, X } from 'lucide-react'
import type { DriveStatus, DriveVersion } from '../../../shared/api'
import { api } from '../lib/api'
import { useStore } from '../store'
import Button from './Button'
import { DIALOG_BUTTON, DIALOG_OVERLAY, DIALOG_PANEL } from './controls'

/** "오늘 14:32" / "12월 8일 14:32" */
function when(iso: string): string {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return iso
  const time = `${d.getHours()}:${String(d.getMinutes()).padStart(2, '0')}`
  return d.toDateString() === new Date().toDateString() ? `오늘 ${time}` : `${d.getMonth() + 1}월 ${d.getDate()}일 ${time}`
}

const BUSY: Record<NonNullable<DriveStatus['busy']>, string> = {
  login: '로그인 중', backup: '백업 중', restore: '복원 중', sync: '동기화 중',
}

/** What the title-bar button says about the backup, at a glance. */
function summary(s: DriveStatus): { text: string; tone: string; icon: React.ReactNode } {
  if (s.busy) return { text: BUSY[s.busy], tone: 'text-ink-2', icon: <RefreshCw size={15} className="animate-spin" /> }
  if (s.problem) return { text: '백업 확인 필요', tone: 'text-danger', icon: <CloudAlert size={17} /> }
  if (!s.linked) return { text: '백업 꺼짐', tone: 'text-ink-2', icon: <CloudOff size={17} className="text-danger" /> }
  return { text: '백업 켜짐', tone: 'text-accent', icon: <Cloud size={17} fill="currentColor" className="live-cloud text-on" /> }
}

/**
 * Title bar: the state of the Google Drive backup, and the window to set it up
 * (sign in / out, back up now, go back to an earlier backup).
 */
export default function DriveButton() {
  const status = useStore((s) => s.drive)
  const [open, setOpen] = useState(false)
  const [versions, setVersions] = useState<DriveVersion[] | null>(null)
  /** what the last button press led to */
  const [note, setNote] = useState('')
  /** the version being asked about */
  const [restoring, setRestoring] = useState<DriveVersion | null>(null)
  /** just restored: offer to make it what every PC follows */
  const [restored, setRestored] = useState<DriveVersion | null>(null)

  const linked = status?.linked ?? false
  const loadVersions = async (): Promise<void> => {
    setVersions(null)
    setVersions(await api.driveVersions())
  }
  // the history is read whenever the window opens, and again once signed in
  useEffect(() => {
    if (open && linked) void loadVersions()
    if (!open) {
      setNote('')
      setRestored(null)
    }
  }, [open, linked])

  if (!status) return null
  const busy = status.busy !== null
  const look = summary(status)

  const login = async (): Promise<void> => {
    setNote('')
    const after = await api.driveLogin()
    if (after.linked) setNote('연결되었습니다. 이제 작업이 자동으로 백업됩니다.')
  }
  const backupNow = async (): Promise<void> => {
    setNote('')
    const result = await api.driveBackupNow()
    setNote(result === 'done' ? '백업했습니다.' : result === 'unchanged' ? '바뀐 내용이 없어 새로 백업하지 않았습니다. (이미 최신 상태)' : '')
    if (result === 'done') void loadVersions()
  }
  const restore = async (version: DriveVersion): Promise<void> => {
    setNote('')
    if (await api.driveRestore(version.name)) setRestored(version)
    else setNote('복원하지 못했습니다. 그 백업이 더 이상 없을 수 있어 목록을 새로 불러왔습니다.')
    void loadVersions()
  }
  const makeCurrent = async (version: DriveVersion): Promise<void> => {
    setRestored(null)
    setNote((await api.driveMakeCurrent(version.name)) ? '다른 PC에서도 이 내용으로 시작합니다.' : '')
  }

  return (
    <Dialog.Root open={open} onOpenChange={setOpen}>
      <Button
        label={linked
          ? `구글 드라이브 백업 켜짐${status.lastBackupAt ? ` · 마지막 백업 ${when(status.lastBackupAt)}` : ''}`
          : '구글 드라이브 백업 설정'}
        onClick={() => setOpen(true)}
      >
        <span className={`flex items-center gap-1.5 px-1 ${look.tone}`}>
          {look.icon}
          <span className="text-xs">{look.text}</span>
        </span>
      </Button>
      <Dialog.Portal>
        <Dialog.Overlay className={DIALOG_OVERLAY} />
        <Dialog.Content className={`${DIALOG_PANEL} flex max-h-[88vh] w-[32rem] flex-col`}>
          <div className="flex items-start gap-2">
            <div className="min-w-0 flex-1">
              <Dialog.Title className="text-lg font-bold">구글 드라이브 백업</Dialog.Title>
              <Dialog.Description className="mt-1 text-ink-2">
                한 번 로그인해 두면 작업 기록이 구글 드라이브에 자동으로 백업되고, 다른 PC에서도 이어서 작업할 수 있습니다.
                영상 파일은 올라가지 않고, 편집·추출 목록·자막 같은 작업 기록만 올라갑니다.
              </Dialog.Description>
            </div>
            <Dialog.Close asChild>
              <button type="button" aria-label="닫기" className="grid h-8 w-8 shrink-0 place-items-center rounded-lg text-ink-2 hover:bg-raised">
                <X size={17} />
              </button>
            </Dialog.Close>
          </div>

          <div className="mt-4 flex items-center gap-3 rounded-xl bg-raised p-3">
            <span className={`h-3 w-3 shrink-0 rounded-full ${linked ? 'bg-accent' : 'bg-ink-3'}`} />
            <div className="min-w-0 flex-1">
              <div className="font-bold">
                {status.busy === 'login' ? '브라우저에서 구글 로그인을 마쳐 주세요…' : linked ? '연결됨' : '연결 안 됨'}
              </div>
              <div className="text-xs text-ink-2">
                {status.busy && status.busy !== 'login' ? `${BUSY[status.busy]}…`
                  : linked ? (status.lastBackupAt ? `마지막 백업: ${when(status.lastBackupAt)}` : '아직 백업한 적이 없습니다.')
                    : status.busy === 'login' ? '로그인 창이 안 보이면 브라우저를 확인해 보세요.' : '로그인하면 바로 백업을 시작합니다.'}
              </div>
            </div>
            {status.busy === 'login' ? (
              <button type="button" className={`${DIALOG_BUTTON} bg-paper hover:bg-line`} onClick={() => void api.driveCancelLogin()}>취소</button>
            ) : linked ? (
              <button type="button" disabled={busy} className={`${DIALOG_BUTTON} bg-paper hover:bg-line`} onClick={() => void api.driveLogout().then(() => setNote('로그아웃했습니다. 드라이브에 올라간 백업은 그대로 남아 있습니다.'))}>
                로그아웃
              </button>
            ) : (
              <button type="button" disabled={busy || !status.configured} className={`${DIALOG_BUTTON} bg-accent text-white hover:brightness-110`} onClick={() => void login()}>
                구글 로그인
              </button>
            )}
          </div>
          {!status.configured && (
            <p className="mt-2 text-danger">이 프로그램에 구글 연동 설정 파일이 들어 있지 않아 로그인할 수 없습니다.</p>
          )}
          {status.problem && <p className="mt-2 text-danger">{status.problem}</p>}
          {note && <p className="mt-2 text-accent">{note}</p>}

          {restored && (
            <div className="mt-3 rounded-xl border border-accent bg-accent-soft p-3">
              <p className="font-bold">{when(restored.time)} 백업으로 되돌렸습니다.</p>
              <p className="mt-1 text-ink-2">이 내용을 다른 PC에서도 기본으로 쓰게 할까요?</p>
              <div className="mt-2 flex justify-end gap-2">
                <button type="button" className={`${DIALOG_BUTTON} bg-paper hover:bg-line`} onClick={() => setRestored(null)}>이 PC만</button>
                <button type="button" disabled={busy} className={`${DIALOG_BUTTON} bg-accent text-white hover:brightness-110`} onClick={() => void makeCurrent(restored)}>모든 PC에 적용</button>
              </div>
            </div>
          )}

          {linked && (
            <>
              <div className="mt-4 flex items-center gap-1">
                <h3 className="mr-auto font-bold">백업 내역</h3>
                <Button label="백업 내역 다시 불러오기" disabled={busy} onClick={() => void loadVersions()}>
                  <RefreshCw size={15} />
                </Button>
                <button type="button" disabled={busy} className={`${DIALOG_BUTTON} bg-raised hover:bg-line`} onClick={() => void backupNow()}>지금 백업</button>
              </div>
              <p className="text-xs text-ink-3">원하는 시점으로 되돌릴 수 있습니다. 되돌려도 지금 상태는 백업으로 따로 보관됩니다. 10분마다, 그리고 프로그램을 끌 때 자동으로 백업합니다.</p>
              <ol className="mt-2 min-h-24 flex-1 space-y-0.5 overflow-y-auto rounded-xl bg-raised p-1.5">
                {versions === null && <li className="px-2 py-4 text-center text-ink-3">불러오는 중…</li>}
                {versions?.length === 0 && <li className="px-2 py-4 text-center text-ink-3">아직 백업이 없습니다.</li>}
                {versions?.map((v, i) => (
                  <li key={v.name} className="flex items-center gap-2 rounded-lg py-0.5 pl-3 pr-1 hover:bg-paper">
                    <span className="tnum flex-1">
                      {when(v.time)}
                      {i === 0 && <span className="ml-2 text-xs text-ink-3">최신</span>}
                    </span>
                    <Button outlined label="이 시점의 작업 기록으로 되돌리기" disabled={busy} onClick={() => setRestoring(v)}>
                      <span className="px-1">복원</span>
                    </Button>
                  </li>
                ))}
              </ol>
            </>
          )}

          <AlertDialog.Root open={restoring !== null} onOpenChange={(o) => { if (!o) setRestoring(null) }}>
            <AlertDialog.Portal>
              <AlertDialog.Overlay className={DIALOG_OVERLAY} />
              <AlertDialog.Content className={DIALOG_PANEL}>
                <AlertDialog.Title className="font-bold">{restoring && when(restoring.time)} 백업으로 되돌릴까요?</AlertDialog.Title>
                <AlertDialog.Description className="mt-1 text-ink-2">
                  모든 영상의 작업 기록이 그 시점의 것으로 바뀝니다. 지금 상태는 백업으로 따로 보관되어 다시 돌아올 수 있습니다.
                </AlertDialog.Description>
                <div className="mt-5 flex justify-end gap-2">
                  <AlertDialog.Cancel className={`${DIALOG_BUTTON} bg-raised hover:bg-line`}>취소</AlertDialog.Cancel>
                  <AlertDialog.Action className={`${DIALOG_BUTTON} bg-accent text-white hover:brightness-110`} onClick={() => restoring && void restore(restoring)}>
                    되돌리기
                  </AlertDialog.Action>
                </div>
              </AlertDialog.Content>
            </AlertDialog.Portal>
          </AlertDialog.Root>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
