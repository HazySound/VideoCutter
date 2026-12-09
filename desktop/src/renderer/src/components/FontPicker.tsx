import { useCallback, useLayoutEffect, useRef, useState } from 'react'
import { Dialog } from 'radix-ui'
import { api } from '../lib/api'
import { useStore } from '../store'

const FALLBACK_SAMPLE = '가나다라 ABCabc 0123'

/** The preview: one line, as large as fits the box without being cut. */
function FitText({ text, fontFamily }: { text: string; fontFamily: string }) {
  const box = useRef<HTMLDivElement>(null)
  const line = useRef<HTMLSpanElement>(null)
  useLayoutEffect(() => {
    if (!box.current || !line.current) return
    const PROBE = 100 // measure at 100px, then scale to the box
    line.current.style.fontSize = `${PROBE}px`
    // the line's own height is the font's full ascent + descent, so nothing is cut above or below either
    const byWidth = (PROBE * (box.current.clientWidth - 24)) / Math.max(1, line.current.offsetWidth)
    const byHeight = (PROBE * (box.current.clientHeight - 12)) / Math.max(1, line.current.offsetHeight)
    line.current.style.fontSize = `${Math.floor(Math.min(byWidth, byHeight))}px`
  }, [text, fontFamily])
  return (
    <div ref={box} className="mt-2 grid h-28 shrink-0 place-items-center overflow-hidden rounded-lg bg-mat text-white" style={{ fontFamily }}>
      <span ref={line} className="whitespace-nowrap leading-normal">{text}</span>
    </div>
  )
}

/**
 * Pick a subtitle font: every Korean-capable font on this PC, each name written
 * in its own font. Typing filters by name; pointing at a name previews it.
 */
export default function FontPicker({ open, current, sample, onClose, onPick }: {
  open: boolean
  current: string
  /** text to preview with (the subtitle's first line) */
  sample: string
  onClose: () => void
  onPick: (family: string) => void
}) {
  const fonts = useStore((s) => s.fonts)
  const [query, setQuery] = useState('')
  const [pointed, setPointed] = useState<string | null>(null)
  const shown = fonts.filter((f) => f.family.toLowerCase().includes(query.trim().toLowerCase()))
  // the list opens scrolled so the font in use sits in the middle
  const centerCurrent = useCallback((list: HTMLUListElement | null) => {
    list?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'center' })
  }, [])
  const face = (family: string): string => `"${family}", "Pretendard", sans-serif`

  return (
    <Dialog.Root
      open={open}
      onOpenChange={(next) => {
        if (next) return
        setQuery('')
        setPointed(null)
        onClose()
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-ink/30" />
        <Dialog.Content className="fixed left-1/2 top-1/2 z-50 flex h-[40rem] max-h-[92vh] w-[27rem] -translate-x-1/2 -translate-y-1/2 flex-col rounded-2xl border border-line bg-paper p-4 shadow-soft outline-none">
          <Dialog.Title className="font-bold">글꼴 고르기</Dialog.Title>
          <Dialog.Description className="sr-only">자막에 쓸 글꼴을 고릅니다.</Dialog.Description>
          <FitText text={sample.trim() || FALLBACK_SAMPLE} fontFamily={face(pointed ?? current)} />
          <input
            autoFocus
            aria-label="글꼴 이름 검색"
            placeholder="글꼴 이름 검색…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            className="mt-2 h-9 shrink-0 rounded-lg border border-line bg-white px-2 outline-none focus:border-accent"
          />
          <ul ref={centerCurrent} role="listbox" aria-label="글꼴 목록" className="mt-2 min-h-0 flex-1 space-y-0.5 overflow-y-auto rounded-xl bg-raised p-1" onMouseLeave={() => setPointed(null)}>
            {shown.length === 0 && <li className="px-3 py-4 text-center text-ink-3">{fonts.length ? '찾는 글꼴이 없습니다.' : '글꼴 목록을 읽는 중…'}</li>}
            {shown.map((f) => (
              <li key={f.family}>
                <button
                  type="button"
                  role="option"
                  aria-selected={f.family === current}
                  onMouseEnter={() => setPointed(f.family)}
                  onClick={() => {
                    onPick(f.family)
                    setQuery('')
                    setPointed(null)
                    onClose()
                  }}
                  className={`w-full truncate rounded-lg px-3 py-1.5 text-left text-lg ${f.family === current ? 'bg-accent text-white' : 'hover:bg-line'}`}
                  style={{ fontFamily: face(f.family) }}
                >
                  {f.family}
                </button>
              </li>
            ))}
          </ul>
          <div className="mt-3 flex shrink-0 items-center justify-between gap-2">
            <button
              type="button"
              title="이 폴더에 글꼴 파일(ttf, otf)을 넣고 프로그램을 다시 켜면 목록에 나옵니다. 윈도우에 설치하지 않은 글꼴도 쓸 수 있습니다."
              onClick={() => void api.openFontsDir()}
              className="h-9 rounded-lg px-2 text-ink-2 underline-offset-2 transition hover:text-ink hover:underline"
            >
              내 글꼴 폴더 열기
            </button>
            <Dialog.Close className="h-9 rounded-lg bg-raised px-4 font-bold transition hover:bg-line">닫기</Dialog.Close>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
