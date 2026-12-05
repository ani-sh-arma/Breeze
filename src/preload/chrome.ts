import { contextBridge, ipcRenderer } from 'electron';

contextBridge.exposeInMainWorld('searchUI', {
  getState: () => ipcRenderer.invoke('browser:getState'),
  getShortcuts: () => ipcRenderer.invoke('browser:shortcuts'),
  getThemes: () => ipcRenderer.invoke('browser:themes'),
  onState: (cb: (state: unknown) => void) => {
    const listener = (_e: Electron.IpcRendererEvent, state: unknown) => cb(state);
    ipcRenderer.on('browser:state', listener);
    return () => ipcRenderer.removeListener('browser:state', listener);
  },
  onRefusal: (cb: () => void) => {
    const listener = () => cb();
    ipcRenderer.on('browser:refusal', listener);
    return () => ipcRenderer.removeListener('browser:refusal', listener);
  },
  onTabSwitcher: (cb: (open: boolean) => void) => {
    const listener = (_e: Electron.IpcRendererEvent, open: boolean) => cb(open);
    ipcRenderer.on('browser:tabSwitcher', listener);
    return () => ipcRenderer.removeListener('browser:tabSwitcher', listener);
  },
  onOpenSiteCard: (cb: () => void) => {
    const listener = () => cb();
    ipcRenderer.on('browser:siteCard', listener);
    return () => ipcRenderer.removeListener('browser:siteCard', listener);
  },
  onOpenUnveil: (cb: () => void) => {
    const listener = () => cb();
    ipcRenderer.on('browser:unveil', listener);
    return () => ipcRenderer.removeListener('browser:unveil', listener);
  },
  onOpenDownloadsPopover: (cb: () => void) => {
    const listener = () => cb();
    ipcRenderer.on('browser:downloadsPopover', listener);
    return () => ipcRenderer.removeListener('browser:downloadsPopover', listener);
  },
  onFocusBlankOmnibox: (cb: () => void) => {
    const listener = () => cb();
    ipcRenderer.on('browser:focusBlankOmnibox', listener);
    return () => ipcRenderer.removeListener('browser:focusBlankOmnibox', listener);
  },
  onNewSpace: (cb: () => void) => {
    const listener = () => cb();
    ipcRenderer.on('browser:newSpace', listener);
    return () => ipcRenderer.removeListener('browser:newSpace', listener);
  },
  onEditSpace: (cb: (data: { id: string; name: string; colour: number; icon: string; sharesSignIns: boolean }) => void) => {
    const listener = (
      _e: Electron.IpcRendererEvent,
      data: { id: string; name: string; colour: number; icon: string; sharesSignIns: boolean }
    ) => cb(data);
    ipcRenderer.on('browser:editSpace', listener);
    return () => ipcRenderer.removeListener('browser:editSpace', listener);
  },
  onRenameTab: (cb: (data: { id: string; name: string }) => void) => {
    const listener = (_e: Electron.IpcRendererEvent, data: { id: string; name: string }) => cb(data);
    ipcRenderer.on('browser:renameTab', listener);
    return () => ipcRenderer.removeListener('browser:renameTab', listener);
  },
  action: (name: string, payload?: unknown) => ipcRenderer.invoke('browser:action', name, payload),
  suggest: (typed: string) => ipcRenderer.invoke('browser:suggest', typed),
  setOverlayActive: (
    active: boolean,
    focusOverlay = true,
    region: 'modal' | 'floating' | 'find' | 'password' | 'toast' | 'hiding' = 'modal'
  ) => ipcRenderer.invoke('browser:overlayActive', active, focusOverlay, region),
});
