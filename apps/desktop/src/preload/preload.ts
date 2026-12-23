import { contextBridge, ipcRenderer } from 'electron'

// The renderer's only way out. It decodes what comes back, so this file stays a pipe.
const listeners = new Map<string, (event: unknown) => void>()
ipcRenderer.on('event', (_event, subscriptionId: string, event: unknown) => listeners.get(subscriptionId)?.(event))
ipcRenderer.on('terminal', (_event, terminalId: string, event: unknown) => listeners.get(terminalId)?.(event))

contextBridge.exposeInMainWorld('loadout', {
  invoke: (command: unknown): Promise<unknown> => ipcRenderer.invoke('invoke', command),
  /** Returns the function that ends the subscription. */
  subscribe: (workspaceId: string, onEvent: (event: unknown) => void): (() => void) => {
    const subscriptionId = crypto.randomUUID()
    listeners.set(subscriptionId, onEvent)
    ipcRenderer.send('subscribe', subscriptionId, workspaceId)
    return () => {
      listeners.delete(subscriptionId)
      ipcRenderer.send('unsubscribe', subscriptionId)
    }
  },
  /** Attaches a view to the workspace's shell. `close` detaches the view and leaves the shell running. */
  openTerminal: (workspaceId: string, size: unknown, onEvent: (event: unknown) => void) => {
    const terminalId = crypto.randomUUID()
    listeners.set(terminalId, onEvent)
    ipcRenderer.send('terminal-open', terminalId, workspaceId, size)
    return {
      send: (input: unknown) => ipcRenderer.send('terminal-input', terminalId, input),
      close: () => {
        listeners.delete(terminalId)
        ipcRenderer.send('terminal-close', terminalId)
      },
    }
  },
})
