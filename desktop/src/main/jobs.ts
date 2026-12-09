/**
 * Runs ffmpeg export tasks one after another, reporting progress and
 * supporting cancel. One batch at a time for the whole app.
 */
import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync, rmSync } from 'node:fs'
import { parseProgressLine } from '../core/exportFilter'
import type { JobFileResult, JobProgress } from '../shared/api'
import { FFMPEG } from './ffmpeg'

/** One output file to produce. */
export interface Task {
  title: string
  args: string[]
  outputPath: string
  /** length of the result, for the progress fraction */
  durationMs: number
  /** `args` encodes on the CPU (not a graphics card, not a stream copy) */
  usesCpu?: boolean
  /**
   * The same job on other encoders, tried in order if `args` fails: a graphics
   * card can pass the start-up check and still refuse a particular video (too
   * large, busy, a driver problem). The CPU comes last, and only if the user agrees.
   */
  fallbacks?: { args: string[]; usesCpu: boolean }[]
  /** folder ffmpeg runs in (burn-in refers to its subtitle file by a relative path) */
  cwd?: string
  /** called after the file was written successfully */
  onDone?: () => void
  /** called once this task is over, however it went (or if it never ran) */
  cleanup?: () => void
}

export const CANCELLED = '취소됨'
export const CPU_DECLINED = '그래픽카드로 인코딩할 수 없었고, CPU 인코딩은 진행하지 않았습니다.'
/** how much of a file is encoded to guess the CPU's speed */
const SAMPLE_MS = 3000

/** Asked before anything is encoded on the CPU; once per batch. */
export interface CpuQuestion {
  /** 'failed': a graphics card refused this file. 'none': this PC has no usable graphics-card encoder. */
  reason: 'failed' | 'none'
  title: string
  /** files the estimate covers */
  count: number
  /** rough time the CPU will need (null: could not be measured) */
  etaMs: number | null
}
export type ConfirmCpu = (question: CpuQuestion) => Promise<boolean>
const PROGRESS_INTERVAL_MS = 150

export class JobRunner {
  private proc: ChildProcess | null = null
  private running = false
  private cancelled = false

  get busy(): boolean {
    return this.running
  }

  /** Stop the current file (its partial output is deleted) and skip the rest. */
  cancel(): void {
    this.cancelled = true
    this.proc?.kill()
  }

  async run(tasks: Task[], onProgress: (p: JobProgress | null) => void, confirmCpu: ConfirmCpu = async () => true,
  ): Promise<{ cancelled: boolean; files: JobFileResult[] }> {
    if (this.running) throw new Error('이미 작업이 진행 중입니다.')
    this.running = true
    this.cancelled = false
    const files: JobFileResult[] = []
    /** the user's answer, asked at most once per batch */
    let cpuAllowed: boolean | null = null
    try {
      for (let index = 0; index < tasks.length && !this.cancelled; index++) {
        const task = tasks[index]
        const report = (fraction: number, elapsedMs: number): void => onProgress({
          index, total: tasks.length, title: task.title, fraction, elapsedMs,
          etaMs: fraction > 1e-3 ? (elapsedMs * (1 - fraction)) / fraction : 0,
        })
        report(0, 0)
        let error: string | null = null
        const attempts = [{ args: task.args, usesCpu: task.usesCpu ?? false }, ...(task.fallbacks ?? [])]
        for (const [n, attempt] of attempts.entries()) {
          if (attempt.usesCpu) {
            if (cpuAllowed === null) {
              // no graphics card at all: the whole batch goes to the CPU. One refused file: only that one (for now).
              const rest = n === 0 ? tasks.slice(index).filter((t) => t.usesCpu) : [task]
              const speed = await this.cpuSpeed({ ...task, args: attempt.args })
              if (this.cancelled) {
                error = CANCELLED
                break
              }
              cpuAllowed = await confirmCpu({
                reason: n === 0 ? 'none' : 'failed', title: task.title, count: rest.length,
                etaMs: speed === null ? null : rest.reduce((sum, t) => sum + t.durationMs, 0) * speed,
              })
            }
            if (!cpuAllowed) {
              error = CPU_DECLINED
              break
            }
          }
          rmSync(task.outputPath, { force: true })
          report(0, 0)
          error = await this.runOne({ ...task, args: attempt.args }, report)
          if (error === null || this.cancelled) break
        }
        if (error === null) {
          task.onDone?.()
          files.push({ title: task.title, ok: true })
        } else {
          rmSync(task.outputPath, { force: true }) // never leave a half-written file behind
          if (!this.cancelled) files.push({ title: task.title, ok: false, error })
        }
      }
      return { cancelled: this.cancelled, files }
    } finally {
      this.running = false
      this.proc = null
      for (const task of tasks) task.cleanup?.()
      onProgress(null)
    }
  }

  /**
   * How long the CPU takes per millisecond of this task's video, measured by
   * encoding its first few seconds to nowhere. null if that didn't work.
   */
  private cpuSpeed(task: Task): Promise<number | null> {
    return new Promise((resolve) => {
      const sampleMs = Math.min(SAMPLE_MS, Math.max(1, task.durationMs))
      const started = Date.now()
      // same run, but stop after the sample and throw the result away
      const args = [...task.args.slice(0, -1), '-t', String(sampleMs / 1000), '-f', 'null', '-']
      const proc = spawn(FFMPEG, args, { cwd: task.cwd, windowsHide: true, stdio: 'ignore' })
      this.proc = proc
      proc.on('error', () => resolve(null))
      proc.on('close', (code) => resolve(code === 0 ? (Date.now() - started) / sampleMs : null))
    })
  }

  /** Resolves with null on success, else the error text. */
  private runOne(task: Task, report: (fraction: number, elapsedMs: number) => void): Promise<string | null> {
    return new Promise((resolve) => {
      const started = Date.now()
      let lastReport = 0
      let stderr = ''
      let pending = ''
      const proc = spawn(FFMPEG, task.args, { cwd: task.cwd, windowsHide: true })
      this.proc = proc
      proc.stdout.on('data', (chunk: Buffer) => {
        const lines = (pending + chunk.toString()).split('\n')
        pending = lines.pop() ?? ''
        for (const line of lines) {
          const doneMs = parseProgressLine(line)
          const now = Date.now()
          if (doneMs === null || now - lastReport < PROGRESS_INTERVAL_MS) continue
          lastReport = now
          report(Math.max(0, Math.min(1, doneMs / Math.max(1, task.durationMs))), now - started)
        }
      })
      proc.stderr.on('data', (d) => (stderr += d))
      proc.on('error', (e) => resolve(String(e)))
      proc.on('close', (code) => {
        if (this.cancelled) resolve(CANCELLED)
        else if (code === 0 && existsSync(task.outputPath)) resolve(null)
        else resolve(stderr.trim().slice(0, 500) || 'ffmpeg failed')
      })
    })
  }
}
