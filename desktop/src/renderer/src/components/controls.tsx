/** Small controls shared by the panels: switches, sliders, text / time fields, colour swatches, dialog looks. */
import { useEffect, useRef, useState } from 'react'
import { Switch } from 'radix-ui'
import { formatClock, parseTime } from '../../../core/time'

// The look every dialog shares.
export const DIALOG_OVERLAY = 'fixed inset-0 z-50 bg-ink/30'
export const DIALOG_PANEL = 'fixed left-1/2 top-1/2 z-50 w-[28rem] -translate-x-1/2 -translate-y-1/2 rounded-2xl border border-line bg-paper p-5 shadow-soft outline-none'
export const DIALOG_BUTTON = 'h-9 rounded-lg px-4 font-bold transition disabled:opacity-35'

export function Toggle({ label, hint, checked, onChange }: { label: string; hint?: string; checked: boolean; onChange: (on: boolean) => void }) {
  return (
    <label className="flex cursor-pointer items-start gap-2">
      <Switch.Root
        checked={checked}
        onCheckedChange={onChange}
        className="mt-0.5 h-5 w-9 shrink-0 rounded-full bg-line transition-colors data-[state=checked]:bg-accent"
      >
        <Switch.Thumb className="block h-4 w-4 translate-x-0.5 rounded-full bg-white shadow-soft transition-transform data-[state=checked]:translate-x-[18px]" />
      </Switch.Root>
      <span>
        {label}
        {hint && <span className="block text-xs text-ink-3">{hint}</span>}
      </span>
    </label>
  )
}

/** A short text box that applies on Enter or when focus leaves — only if the text was changed. Esc abandons. */
export function Field({ label, value, width, disabled, onCommit }: {
  label: string
  value: string
  width: string
  disabled?: boolean
  onCommit: (text: string) => void
}) {
  /** null = not being edited */
  const [draft, setDraft] = useState<string | null>(null)
  const abandoned = useRef(false)
  const finish = (): void => {
    const text = draft
    setDraft(null)
    if (abandoned.current) {
      abandoned.current = false
      return
    }
    if (text !== null && text.trim() !== '' && text !== value) onCommit(text.trim())
  }
  return (
    <input
      aria-label={label}
      title={label}
      disabled={disabled}
      value={draft ?? value}
      onFocus={(e) => e.currentTarget.select()}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={finish}
      onKeyDown={(e) => {
        if (e.key === 'Escape') abandoned.current = true
        if (e.key === 'Enter' || e.key === 'Escape') e.currentTarget.blur()
      }}
      className={`tnum h-7 ${width} shrink-0 rounded-md border border-line bg-white px-1 text-center outline-none focus:border-accent disabled:opacity-40`}
    />
  )
}

export function Slider({ label, min, max, step = 1, value, format = String, onLive, onCommit }: {
  label: string
  min: number
  max: number
  step?: number
  value: number
  /** how the value is written next to the slider */
  format?: (v: number) => string
  onLive: (v: number) => void
  onCommit: (v: number) => void
}) {
  const commit = (e: React.SyntheticEvent<HTMLInputElement>): void => onCommit(Number(e.currentTarget.value))
  return (
    <>
      <input
        type="range"
        aria-label={label}
        title={label}
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(e) => onLive(Number(e.target.value))}
        onPointerUp={(e) => {
          commit(e)
          e.currentTarget.blur() // so Space / arrow keys go back to the player
        }}
        onKeyUp={commit}
        onBlur={commit}
        className="min-w-0 flex-1 accent-accent"
      />
      <span className="tnum min-w-7 shrink-0 text-right text-xs text-ink-2">{format(value)}</span>
    </>
  )
}

/** A swatch that opens the colour picker. `onLive` follows the picker; `onCommit` fires when it closes. */
export function ColorButton({ label, value, onLive, onCommit }: {
  label: string
  value: string
  onLive?: (color: string) => void
  onCommit: (color: string) => void
}) {
  const input = useRef<HTMLInputElement>(null)
  const commit = useRef(onCommit)
  commit.current = onCommit
  useEffect(() => {
    const el = input.current
    if (!el) return
    // React's onChange is the "input" event; the real "change" only fires when the picker is closed
    const done = (): void => commit.current(el.value.toUpperCase())
    el.addEventListener('change', done)
    return () => el.removeEventListener('change', done)
  }, [])
  useEffect(() => {
    const hex = /^#[0-9a-fA-F]{6}$/.test(value) ? value.toLowerCase() : '#ffffff'
    if (input.current && input.current.value !== hex) input.current.value = hex
  }, [value])
  return (
    <label title={label} className="relative h-7 w-9 shrink-0 cursor-pointer overflow-hidden rounded-md border border-line" style={{ backgroundColor: value }}>
      <input
        ref={input}
        type="color"
        aria-label={label}
        defaultValue={value.toLowerCase()}
        onInput={(e) => onLive?.(e.currentTarget.value.toUpperCase())}
        className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
      />
    </label>
  )
}

/**
 * A time on the timeline (a range mark, a subtitle's start or end), editable by typing (SS, MM:SS.mmm, HH:MM:SS.mmm). Applies
 * on Enter or when focus leaves; text that isn't a time, or a refused time, goes
 * back to the current value. Esc abandons the edit.
 */
export function TimeField({ label, value, disabled, onCommit }: {
  label: string
  /** timeline ms; null = not set */
  value: number | null
  disabled: boolean
  onCommit: (ms: number) => boolean
}) {
  const current = value === null ? '' : formatClock(value)
  /** null = not being edited */
  const [draft, setDraft] = useState<string | null>(null)
  const abandoned = useRef(false)

  const finish = (): void => {
    const text = draft
    setDraft(null)
    if (abandoned.current) {
      abandoned.current = false
      return
    }
    if (text === null || text.trim() === '' || text === current) return
    const ms = parseTime(text)
    if (ms !== null) onCommit(ms)
  }

  return (
    <input
      aria-label={label}
      title={`${label} (직접 입력 가능)`}
      placeholder="—"
      disabled={disabled}
      value={draft ?? current}
      onFocus={(e) => e.currentTarget.select()}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={finish}
      onKeyDown={(e) => {
        if (e.key === 'Escape') abandoned.current = true
        if (e.key === 'Enter' || e.key === 'Escape') e.currentTarget.blur()
      }}
      className="tnum h-7 w-[6.2rem] rounded-md border border-line bg-white px-1 text-center outline-none focus:border-accent disabled:opacity-40"
    />
  )
}
