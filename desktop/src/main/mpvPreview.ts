/**
 * Preview playback for videos Chromium cannot play (old avi, wmv, mpg, …).
 *
 * The mpv engine (native/mpv-addon) decodes the file and plays its sound; we ask
 * it for each picture and send that to the window, which draws it on a canvas
 * where the <video> would be (components/MpvVideo.tsx). Nothing is converted, so
 * such a video opens at once. One video at a time.
 */
import { createRequire } from 'node:module'
import { MessageChannelMain, type MessagePortMain, type WebContents } from 'electron'
import { PREVIEW_PORT, type PreviewCommand, type PreviewEvent } from '../shared/preview'

interface NativeEvent { type: string; name?: string; data?: unknown }
interface NativePlayer {
  open(path: string): void
  play(): void
  pause(): void
  seek(seconds: number, flags: string): void
  command(...args: string[]): void
  getNumber(name: string): number | null
  renderFrame(width: number, height: number): { width: number; height: number; rgba: Uint8Array<ArrayBuffer> }
  pollEvents(): NativeEvent[]
  setUpdateCallback(callback?: () => void): void
  setEventCallback(callback?: () => void): void
  destroy(): void
}
interface Addon { MpvPlayer: new (options: { mode: 'software' }) => NativePlayer }

export class MpvPreview {
  private readonly addon: Addon | null
  private port: MessagePortMain | null = null
  private player: NativePlayer | null = null
  private size = { width: 960, height: 540 }
  private ready = false
  /** a picture is on its way to the window and not drawn yet */
  private waitingAck = false
  /** mpv has a newer picture than the one last sent */
  private stale = false

  /** `addonPath`: the built mpv_addon.node. `pathOf`: the file behind a source id. */
  constructor(addonPath: string, private readonly pathOf: (sourceId: string) => string | undefined) {
    let addon: Addon | null = null
    try {
      addon = createRequire(__filename)(addonPath) as Addon
    } catch {
      // not built (native/README.md): previews fall back to converting
    }
    this.addon = addon
  }

  get available(): boolean {
    return this.addon !== null
  }

  /** Give this page its port. Called for every page load: a reload starts clean. */
  connect(contents: WebContents): void {
    if (!this.addon) return
    this.close()
    this.port?.close()
    const { port1, port2 } = new MessageChannelMain()
    port1.on('message', (e) => this.handle(e.data as PreviewCommand))
    port1.start()
    this.port = port1
    contents.postMessage(PREVIEW_PORT, null, [port2])
  }

  /** Stop playing and let go of the file. */
  close(): void {
    const player = this.player
    if (!player) return
    this.player = null
    player.setUpdateCallback()
    player.setEventCallback()
    player.destroy()
  }

  private send(event: PreviewEvent): void {
    this.port?.postMessage(event)
  }

  private handle(cmd: PreviewCommand): void {
    if (cmd.op === 'open') return this.open(cmd.sourceId)
    if (cmd.op === 'close') return this.close()
    const player = this.player
    if (!player) return
    switch (cmd.op) {
      case 'play': return player.play()
      case 'pause': return player.pause()
      // before the file is open mpv has nothing to seek in
      case 'seek': return this.ready ? player.seek(cmd.seconds, 'absolute+exact') : undefined
      case 'size':
        this.size = { width: cmd.width, height: cmd.height }
        return this.sendFrame()
      case 'ack':
        this.waitingAck = false
        if (this.stale) this.sendFrame()
    }
  }

  private open(sourceId: string): void {
    this.close()
    const path = this.pathOf(sourceId)
    if (!this.addon || !path) return this.send({ ev: 'error' })
    const player = new this.addon.MpvPlayer({ mode: 'software' })
    this.player = player
    this.ready = false
    this.waitingAck = false
    // files without a proper index (mpg) land past the asked moment unless mpv starts reading a little earlier
    player.command('set', 'hr-seek-demuxer-offset', '1.5')
    player.setUpdateCallback(() => { if (this.player === player) this.sendFrame() })
    player.setEventCallback(() => { if (this.player === player) this.onEvents() })
    player.open(path)
    this.onEvents()
  }

  private onEvents(): void {
    const wasReady = this.ready
    this.readEvents()
    // the first picture came before the file counted as open, and was not sent
    if (this.ready && !wasReady) this.sendFrame()
  }

  private readEvents(): void {
    const player = this.player
    if (!player) return
    for (const e of player.pollEvents()) {
      if (e.type === 'playback-restart') {
        // the first one: the file is open. Later ones: a seek arrived.
        this.send({ ev: this.ready ? 'seeked' : 'ready' })
        this.ready = true
      } else if (e.type === 'end-file' && !this.ready) {
        this.send({ ev: 'error' }) // mpv could not open it
      } else if (e.type === 'property-change' && e.name === 'eof-reached' && e.data === true) {
        this.send({ ev: 'ended' })
      }
    }
  }

  private sendFrame(): void {
    const player = this.player
    if (!player) return
    this.readEvents() // a seek that has arrived is told before its picture
    if (!this.ready) return
    if (this.waitingAck) {
      this.stale = true // the window is still drawing: send the newest one when it is done
      return
    }
    this.stale = false
    const frame = player.renderFrame(this.size.width, this.size.height)
    this.waitingAck = true
    this.send({ ev: 'frame', ...frame, time: player.getNumber('time-pos') ?? 0 })
  }
}
