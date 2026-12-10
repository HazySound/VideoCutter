/**
 * Messages between the window and the mpv preview (src/main/mpvPreview.ts), sent
 * over their own MessagePort so pictures do not go through the general IPC bridge.
 */

/** the page receives the port in a window message carrying this text */
export const PREVIEW_PORT = 'mpv-port'

export type PreviewCommand =
  | { op: 'open'; sourceId: string }
  | { op: 'play' }
  | { op: 'pause' }
  /** show exactly this moment of the source */
  | { op: 'seek'; seconds: number }
  /** the size, in device pixels, to draw pictures at */
  | { op: 'size'; width: number; height: number }
  /** the last picture is drawn: the next one may be sent */
  | { op: 'ack' }
  | { op: 'close' }

export type PreviewEvent =
  /** the video is open and its first picture is on its way */
  | { ev: 'ready' }
  /** one picture (RGBA) and the moment of the source it shows, in seconds */
  | { ev: 'frame'; width: number; height: number; rgba: Uint8Array<ArrayBuffer>; time: number }
  /** a seek arrived */
  | { ev: 'seeked' }
  /** playback ran off the end of the file */
  | { ev: 'ended' }
  | { ev: 'error' }
