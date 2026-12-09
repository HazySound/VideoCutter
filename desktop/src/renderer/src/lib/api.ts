/** The renderer's handle on the main process (see src/shared/api.ts for the contract). */
import type { Api, AppEvents, Bridge } from '../../../shared/api'

declare global {
  interface Window {
    bridge: Bridge
  }
}

/** `api.split(1000)` → one IPC call to the method of the same name in src/main/api.ts. */
export const api = new Proxy({} as Api, {
  get: (_target, method: string) => (...args: unknown[]) => window.bridge.invoke(method, args),
})

/** Listen for a main-process event. Returns the unsubscribe function. */
export function onEvent<E extends keyof AppEvents>(event: E, listener: (payload: AppEvents[E]) => void): () => void {
  return window.bridge.on((name, payload) => {
    if (name === event) listener(payload as AppEvents[E])
  })
}

export const pathForFile = (file: File): string => window.bridge.pathForFile(file)
