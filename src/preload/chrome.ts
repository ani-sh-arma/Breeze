import { contextBridge, ipcRenderer } from 'electron';

contextBridge.exposeInMainWorld('searchUI', {
  getState: () => ipcRenderer.invoke('browser:getState'),
  onState: (cb: (state: unknown) => void) => {
    const listener = (_e: Electron.IpcRendererEvent, state: unknown) => cb(state);
    ipcRenderer.on('browser:state', listener);
    return () => ipcRenderer.removeListener('browser:state', listener);
  },
  onHoverLink: (cb: (href: string) => void) => {
    const listener = (_e: Electron.IpcRendererEvent, href: string) => cb(href);
    ipcRenderer.on('browser:hoverLink', listener);
    return () => ipcRenderer.removeListener('browser:hoverLink', listener);
  },
  onRefusal: (cb: () => void) => {
    const listener = () => cb();
    ipcRenderer.on('browser:refusal', listener);
    return () => ipcRenderer.removeListener('browser:refusal', listener);
  },
  onToast: (cb: (msg: string) => void) => {
    const listener = (_e: Electron.IpcRendererEvent, msg: string) => cb(msg);
    ipcRenderer.on('browser:toast', listener);
    return () => ipcRenderer.removeListener('browser:toast', listener);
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
  action: (name: string, payload?: unknown) => ipcRenderer.invoke('browser:action', name, payload),
  suggest: (typed: string) => ipcRenderer.invoke('browser:suggest', typed),
  setOverlayActive: (active: boolean) => ipcRenderer.invoke('browser:overlayActive', active),
});
