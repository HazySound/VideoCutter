import type { ReactNode } from 'react'
import { motion } from 'motion/react'

interface Props {
  /** the filled, accent-coloured look */
  primary?: boolean
  /** what pressing it does, shown as a tooltip */
  hint: string
  disabled?: boolean
  onClick: () => void
  children: ReactNode
}

/** A full-width action button with a text label (the panels' "do it" buttons). */
export default function BigButton({ primary, hint, disabled, onClick, children }: Props) {
  return (
    <motion.button
      type="button"
      title={hint}
      disabled={disabled}
      onClick={onClick}
      whileTap={disabled ? undefined : { scale: 0.97 }}
      className={`flex h-10 w-full items-center justify-center gap-1.5 rounded-xl font-bold transition disabled:pointer-events-none disabled:opacity-35
        ${primary ? 'bg-accent text-white shadow-soft hover:brightness-110' : 'bg-raised hover:bg-line'}`}
    >
      {children}
    </motion.button>
  )
}
