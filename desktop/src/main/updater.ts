/** Auto update: new versions come from the GitHub releases named in package.json (build.publish). */
import { autoUpdater } from 'electron-updater'

const CHECK_EVERY_MS = 4 * 60 * 60 * 1000

/**
 * Look for a newer version now and every few hours; it downloads in the background.
 * `onReady` hears the version once it is ready to install. Left alone, it installs when the app is closed.
 */
export function watchForUpdates(onReady: (version: string) => void): void {
  autoUpdater.on('update-downloaded', (info) => onReady(info.version))
  // offline, or no release yet: nothing to tell anyone — the next check tries again
  autoUpdater.on('error', () => {})
  const check = (): void => void autoUpdater.checkForUpdates().catch(() => {})
  check()
  setInterval(check, CHECK_EVERY_MS)
}

/** Look right now. A version = that newer one is being downloaded; null = this is the latest. */
export async function checkForUpdateNow(): Promise<string | null | 'failed'> {
  try {
    const found = await autoUpdater.checkForUpdates()
    return found?.isUpdateAvailable ? found.updateInfo.version : null
  } catch {
    return 'failed'
  }
}

/** Close the app, install the downloaded version without questions, and start it again. */
export function installUpdateNow(): void {
  autoUpdater.quitAndInstall(true, true)
}
