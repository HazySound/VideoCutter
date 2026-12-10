import { contextBridge, ipcRenderer, webUtils } from 'electron'
import { IPC_CALL, IPC_EVENT, type Bridge } from '../shared/api'
import { PREVIEW_PORT } from '../shared/preview'

const bridge: Bridge = {
  invoke: (method, args) => ipcRenderer.invoke(IPC_CALL, method, args),
  on: (listener) => {
    const handler = (_e: unknown, event: string, payload: unknown): void => listener(event, payload)
    ipcRenderer.on(IPC_EVENT, handler)
    return () => ipcRenderer.removeListener(IPC_EVENT, handler)
  },
  pathForFile: (file) => webUtils.getPathForFile(file),
}

contextBridge.exposeInMainWorld('bridge', bridge)

// The mpv preview's port goes straight to the page (ports cannot cross the bridge above).
ipcRenderer.on(PREVIEW_PORT, (e) => window.postMessage(PREVIEW_PORT, '*', e.ports))
