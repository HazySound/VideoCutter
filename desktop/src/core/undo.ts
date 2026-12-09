/**
 * Undo/redo history over whole-state snapshots.
 *
 * A snapshot is a plain JSON-able object. Points are de-duplicated on their
 * data fields only (selection is carried along but does not create a point).
 * The persisted form { stack, idx } is the `undo` field of info.json, so
 * histories survive restarts.
 */
export type Snapshot = Record<string, unknown>

export const UNDO_DATA_FIELDS = ['timeline', 'subtitles', 'segments'] as const

/** Data-only identity (ignores selection) for de-duping undo points. */
export const snapshotKey = (snap: Snapshot): string =>
  JSON.stringify(UNDO_DATA_FIELDS.map((f) => snap[f] ?? null))

export class UndoHistory {
  stack: Snapshot[] = []
  idx = -1

  constructor(readonly limit = 50) {}

  /** Start fresh with `baseline` as the only (current) point. */
  reset(baseline: Snapshot | null): void {
    this.stack = baseline ? [baseline] : []
    this.idx = baseline ? 0 : -1
  }

  /** Restore a persisted history. Returns false (self untouched) if malformed. */
  load(data: unknown): boolean {
    if (typeof data !== 'object' || data === null) return false
    const { stack, idx } = data as { stack?: unknown; idx?: unknown }
    if (!Array.isArray(stack) || stack.length === 0 || !Number.isInteger(idx)) return false
    if ((idx as number) < 0 || (idx as number) >= stack.length) return false
    this.stack = stack as Snapshot[]
    this.idx = idx as number
    return true
  }

  toJSON(): { stack: Snapshot[]; idx: number } {
    return { stack: this.stack, idx: this.idx }
  }

  canUndo(): boolean {
    return this.idx > 0
  }

  canRedo(): boolean {
    return this.idx >= 0 && this.idx < this.stack.length - 1
  }

  current(): Snapshot | null {
    return this.stack[this.idx] ?? null
  }

  /** Push a new point unless its data equals the current one. Drops any redo branch. */
  record(snap: Snapshot): boolean {
    const cur = this.current()
    if (cur && snapshotKey(cur) === snapshotKey(snap)) return false
    this.stack.length = this.idx + 1
    this.stack.push(snap)
    if (this.stack.length > this.limit) this.stack.shift()
    this.idx = this.stack.length - 1
    return true
  }

  /** Step back and return the snapshot to restore, or null. */
  undo(): Snapshot | null {
    if (!this.canUndo()) return null
    return this.stack[--this.idx]
  }

  redo(): Snapshot | null {
    if (!this.canRedo()) return null
    return this.stack[++this.idx]
  }
}
