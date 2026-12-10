import type { ReactNode } from 'react'
import { motion } from 'motion/react'
import { Tooltip } from 'radix-ui'

interface Props {
  /** what the button does — shown as its tooltip (and read by screen readers) */
  label: string
  /** keyboard shortcut shown next to the label in the tooltip */
  shortcut?: string
  onClick: () => void
  disabled?: boolean
  /** toggled-on look (e.g. snapping enabled) */
  active?: boolean
  /** 'primary' = the one filled, accent-coloured action in a group */
  variant?: 'plain' | 'primary' | 'danger'
  /** draw a border, so a button that is only words doesn't read as a label */
  outlined?: boolean
  children: ReactNode
}

const LOOK = {
  plain: 'text-ink hover:bg-raised',
  primary: 'bg-accent text-white hover:brightness-110 shadow-soft',
  danger: 'text-danger hover:bg-danger-soft',
}

/** The app's button: icon and/or text, always with a tooltip naming the action. */
export default function Button({ label, shortcut, onClick, disabled, active, variant = 'plain', outlined, children }: Props) {
  return (
    <Tooltip.Root>
      <Tooltip.Trigger asChild>
        <motion.button
          type="button"
          aria-label={label}
          aria-pressed={active}
          disabled={disabled}
          onClick={onClick}
          whileTap={disabled ? undefined : { scale: 0.94 }}
          className={`no-drag flex h-8 min-w-8 items-center justify-center gap-1.5 rounded-lg px-2 transition-colors
            disabled:pointer-events-none disabled:opacity-35
            ${outlined ? 'border border-ink-3 shadow-soft' : ''}
            ${active ? 'bg-accent-soft text-accent' : LOOK[variant]}`}
        >
          {children}
        </motion.button>
      </Tooltip.Trigger>
      <Tooltip.Portal>
        <Tooltip.Content
          sideOffset={6}
          className="z-50 flex items-center gap-2 rounded-md bg-ink px-2 py-1 text-xs text-paper shadow-soft"
        >
          {label}
          {shortcut && <kbd className="rounded bg-white/15 px-1 font-sans">{shortcut}</kbd>}
        </Tooltip.Content>
      </Tooltip.Portal>
    </Tooltip.Root>
  )
}
