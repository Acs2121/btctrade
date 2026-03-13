'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('api', {
  // Window controls
  minimize:     ()        => ipcRenderer.send('win-minimize'),
  maximize:     ()        => ipcRenderer.send('win-maximize'),
  close:        ()        => ipcRenderer.send('win-close'),
  isMaximized:  ()        => ipcRenderer.invoke('is-maximized'),
  openExternal: (url)     => ipcRenderer.send('open-external', url),
  tradeFlash:   ()        => ipcRenderer.send('trade-flash'),
  onMaxChange:  (cb)      => ipcRenderer.on('maximize-change', (_, val) => cb(val)),
  platform:     process.platform,

  // Price feed
  startPriceFeed: (asset) => ipcRenderer.send('start-price-feed', asset),
  stopPriceFeed:  (asset) => ipcRenderer.send('stop-price-feed', asset),
  onPriceUpdate:  (cb)    => ipcRenderer.on('price-update', (_, data) => cb(data)),
  onWsStatus:     (cb)    => ipcRenderer.on('ws-status',    (_, s)    => cb(s)),

  // Credentials — renderer sends raw values once to save, then only gets status back
  // Raw keys are NEVER returned to the renderer after saving
  saveCredentials:      (key, secret) => ipcRenderer.invoke('save-credentials', key, secret),
  getCredentialStatus:  ()            => ipcRenderer.invoke('get-credential-status'),
  clearCredentials:     ()            => ipcRenderer.invoke('clear-credentials'),

  // Binance.US REST — executed and signed in main process, key never crosses back
  binanceRequest: (method, path, params) =>
    ipcRenderer.invoke('execute-binance-request', method, path, params),
});
