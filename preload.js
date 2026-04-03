/**
 * Preload script — exposes a minimal, typed API to the renderer via contextBridge.
 * The renderer has no direct access to Node.js or Electron internals.
 */

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('nimbus', {
  // ── Config ──────────────────────────────────────────────────────────────────
  getConfig:    ()       => ipcRenderer.invoke('get-config'),
  saveConfig:   (config) => ipcRenderer.invoke('save-config', config),
  getHotkeys:   ()       => ipcRenderer.invoke('get-hotkeys'),

  // ── Window controls ─────────────────────────────────────────────────────────
  closeOverlay:   () => ipcRenderer.invoke('close-overlay'),
  minimizeOverlay:() => ipcRenderer.invoke('minimize-overlay'),
  openSettings:   () => ipcRenderer.invoke('open-settings'),
  closeSettings:  () => ipcRenderer.invoke('close-settings'),

  // ── Capture & AI ────────────────────────────────────────────────────────────
  triggerCapture: (userNote) => ipcRenderer.invoke('trigger-capture', userNote),

  // ── Screen / monitor management ──────────────────────────────────────────────
  moveToScreen: () => ipcRenderer.invoke('move-to-screen'),

  // ── Events: main → renderer ─────────────────────────────────────────────────
  onStartCapture: (cb) => {
    // cb receives an optional { movedTo } payload when the capture hotkey auto-moved the window
    ipcRenderer.on('start-capture', (_event, data) => cb(data));
    return () => ipcRenderer.removeListener('start-capture', cb);
  },
  onScreenMoved: (cb) => {
    ipcRenderer.on('screen-moved', (_event, data) => cb(data));
    return () => ipcRenderer.removeListener('screen-moved', cb);
  },
  onConfigUpdated: (cb) => {
    ipcRenderer.on('config-updated', (_event, data) => cb(data));
    return () => ipcRenderer.removeAllListeners('config-updated');
  },
});
