import { contextBridge, ipcRenderer, webUtils } from 'electron'
import { IPC_CALL, IPC_EVENT, type Bridge } from '../shared/api'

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
