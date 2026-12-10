/** Updates: new versions come from the GitHub releases named in package.json (build.publish). */
import { autoUpdater } from 'electron-updater'
import type { UpdateOffer } from '../shared/api'

// Nothing happens behind the user's back: they are asked first, then it downloads and installs.
autoUpdater.autoDownload = false
autoUpdater.autoInstallOnAppQuit = false
// failures are reported by the calls below; an 'error' event nobody listens to would crash the app
autoUpdater.on('error', () => {})

/** The release text as GitHub serves it (HTML) → plain lines. */
export function notesText(notes: unknown): string {
  const html = Array.isArray(notes)
    ? notes.map((n: { note?: string | null }) => n.note ?? '').join('\n')
    : typeof notes === 'string' ? notes : ''
  return html
    .replace(/<li[^>]*>/gi, '• ')
    .replace(/<\/(li|p|h\d|ul|ol|div)>|<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&')
    .split('\n').map((line) => line.trim()).filter(Boolean).join('\n')
}

/** Is there a newer version? null = this is the latest. Nothing is downloaded yet. */
export async function findUpdate(): Promise<UpdateOffer | null | 'failed'> {
  try {
    const found = await autoUpdater.checkForUpdates()
    if (!found?.isUpdateAvailable) return null
    return { version: found.updateInfo.version, notes: notesText(found.updateInfo.releaseNotes) }
  } catch {
    return 'failed'
  }
}

/** Download the version `findUpdate` found; `onProgress` hears 0–100. false = it failed. */
export async function downloadUpdate(onProgress: (percent: number) => void): Promise<boolean> {
  const report = (p: { percent: number }): void => onProgress(Math.max(0, Math.min(100, p.percent)))
  autoUpdater.on('download-progress', report)
  try {
    await autoUpdater.downloadUpdate()
    return true
  } catch {
    return false
  } finally {
    autoUpdater.off('download-progress', report)
  }
}

/** Close the app and run the downloaded installer (it shows its progress), then start the new version. */
export function installUpdateNow(): void {
  autoUpdater.quitAndInstall(false, true)
}
