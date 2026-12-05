// P2-17: the DinePOS window's only bridge to the main process (it stays sandboxed, no Node): whether this PC is the main
// computer, a search of the shop network for DinePOS servers, and on the main computer the server controls shown in
// Settings › This terminal (the same calls as the Server status window, electron/server-preload.ts).
import { contextBridge, ipcRenderer } from 'electron';

contextBridge.exposeInMainWorld('dineposDesktop', {
  info: () => ipcRenderer.invoke('desktop:info'),
  update: {
    status: () => ipcRenderer.invoke('desktop:update-status'),
    install: () => ipcRenderer.invoke('desktop:update-install'),
    stop: () => ipcRenderer.invoke('desktop:update-stop'),
    notesSeen: () => ipcRenderer.invoke('desktop:update-notes-seen'),
    onProgress: (listener: (progress: unknown) => void) => {
      const handler = (_e: unknown, progress: unknown) => listener(progress);
      ipcRenderer.on('desktop:update-progress', handler);
      return () => void ipcRenderer.removeListener('desktop:update-progress', handler);
    },
  },
  findServers: () => ipcRenderer.invoke('desktop:find-servers'),
  server: {
    snapshot: () => ipcRenderer.invoke('server:snapshot'),
    start: () => ipcRenderer.invoke('server:start'),
    stop: () => ipcRenderer.invoke('server:stop'),
    restart: () => ipcRenderer.invoke('server:restart'),
    openData: () => ipcRenderer.invoke('server:open-data'),
    openLogs: () => ipcRenderer.invoke('server:open-logs'),
    openTerminal: () => ipcRenderer.invoke('server:open-terminal'),
    quit: () => ipcRenderer.invoke('server:quit'),
  },
});
