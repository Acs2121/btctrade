'use strict';

const { app, BrowserWindow, ipcMain, shell, Menu, safeStorage } = require('electron');
const path      = require('path');
const fs        = require('fs');
const crypto    = require('crypto');
const https     = require('https');
const WebSocket = require('ws');

// ══════════════════════════════════════════════════════════════════
// WINDOW
// ══════════════════════════════════════════════════════════════════

let mainWindow;

function createWindow() {
  const isMac = process.platform === 'darwin';
  mainWindow = new BrowserWindow({
    width: 1120, height: 800, minWidth: 920, minHeight: 660,
    backgroundColor: '#060a0f', frame: false,
    titleBarStyle: isMac ? 'hiddenInset' : 'hidden',
    // Pin traffic lights so they sit neatly inside our titlebar on macOS
    trafficLightPosition: isMac ? { x: 14, y: 12 } : undefined,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      nodeIntegration: false,
      contextIsolation: true,
    },
    show: false,
  });
  mainWindow.loadFile(path.join(__dirname, '..', 'src', 'index.html'));
  mainWindow.once('ready-to-show', () => mainWindow.show());
  mainWindow.on('closed', () => { mainWindow = null; stopAllFeeds(); });
  mainWindow.on('maximize',   () => mainWindow.webContents.send('maximize-change', true));
  mainWindow.on('unmaximize', () => mainWindow.webContents.send('maximize-change', false));
  Menu.setApplicationMenu(null);
}

// ══════════════════════════════════════════════════════════════════
// SECURE CREDENTIAL STORAGE  (OS keychain via safeStorage)
// API keys are NEVER stored in localStorage or sent to the renderer
// ══════════════════════════════════════════════════════════════════

function credFilePath() {
  return path.join(app.getPath('userData'), 'credentials.enc');
}

function saveCredentials(key, secret) {
  try {
    const canEncrypt = safeStorage.isEncryptionAvailable();
    const data = canEncrypt
      ? JSON.stringify({
          key:       safeStorage.encryptString(key).toString('base64'),
          secret:    safeStorage.encryptString(secret).toString('base64'),
          encrypted: true,
        })
      : JSON.stringify({ key, secret, encrypted: false });
    fs.writeFileSync(credFilePath(), data, 'utf8');
    return { ok: true, encrypted: canEncrypt };
  } catch (e) {
    console.error('[Creds] Save failed:', e.message);
    return { ok: false, error: e.message };
  }
}

function loadCredentials() {
  try {
    const p = credFilePath();
    if (!fs.existsSync(p)) return { key: '', secret: '' };
    const data = JSON.parse(fs.readFileSync(p, 'utf8'));
    if (!data.encrypted) return { key: data.key || '', secret: data.secret || '' };
    return {
      key:    safeStorage.decryptString(Buffer.from(data.key,    'base64')),
      secret: safeStorage.decryptString(Buffer.from(data.secret, 'base64')),
    };
  } catch (e) {
    console.error('[Creds] Load failed:', e.message);
    return { key: '', secret: '' };
  }
}

function getCredentialStatus() {
  try {
    const p = credFilePath();
    if (!fs.existsSync(p)) return { hasKey: false, hasSecret: false, encrypted: false };
    const data = JSON.parse(fs.readFileSync(p, 'utf8'));
    return { hasKey: !!data.key, hasSecret: !!data.secret, encrypted: !!data.encrypted };
  } catch {
    return { hasKey: false, hasSecret: false, encrypted: false };
  }
}

function clearCredentials() {
  try {
    const p = credFilePath();
    if (fs.existsSync(p)) fs.unlinkSync(p);
    return { ok: true };
  } catch (e) {
    return { ok: false, error: e.message };
  }
}

// ══════════════════════════════════════════════════════════════════
// BINANCE.US REST API — signed in main process, key never in renderer
// ══════════════════════════════════════════════════════════════════

function hmacSHA256(message, secret) {
  return crypto.createHmac('sha256', secret).update(message).digest('hex');
}

function binanceRequest(method, apiPath, params = {}) {
  return new Promise((resolve, reject) => {
    const { key, secret } = loadCredentials();
    if (!key || !secret) { reject(new Error('No API credentials configured.')); return; }

    params.timestamp  = Date.now();
    params.recvWindow = 10000;   // wider window — 5000ms was too tight for clock drift
    const query = new URLSearchParams(params).toString();
    const sig   = hmacSHA256(query, secret);
    const url   = `https://api.binance.us${apiPath}?${query}&signature=${sig}`;

    const req = https.request(url, {
      method,
      headers: {
        'X-MBX-APIKEY':   key,
        'Content-Type':   'application/x-www-form-urlencoded',
        'Content-Length': '0',  // required for POST requests with no body
      },
    }, (res) => {
      let body = '';
      res.on('data', chunk => body += chunk);
      res.on('end', () => {
        try {
          const parsed = JSON.parse(body);
          if (parsed.code && parsed.code < 0) reject(new Error(parsed.msg || 'Binance.US API error'));
          else resolve(parsed);
        } catch { reject(new Error('Invalid response from Binance.US')); }
      });
    });

    req.setTimeout(10000, () => { req.destroy(); reject(new Error('Request timed out after 10s')); });
    req.on('error', reject);
    req.end();
  });
}

// ══════════════════════════════════════════════════════════════════
// WEBSOCKET PRICE FEEDS
// ══════════════════════════════════════════════════════════════════

const STREAMS      = { BTC:'btcusdt', ETH:'ethusdt', SOL:'solusdt', XRP:'xrpusdt' };
const activeStreams = {};
const retryTimers  = {};
const retryCount   = {};
let   wsStarted    = false;

// Derives a single status string from all current stream states.
// This prevents false 'connecting' flashes when one stream reconnects
// while others are already live.
function broadcastWsStatus() {
  if (!wsStarted) { sendStatus('disconnected'); return; }
  const attempted = Object.keys(retryCount);
  if (!attempted.length) { sendStatus('connecting'); return; }
  const liveCount = attempted.filter(
    a => activeStreams[a] && activeStreams[a].readyState === WebSocket.OPEN
  ).length;
  sendStatus(liveCount > 0 ? 'live' : 'reconnecting');
}

function startFeed(asset) {
  if (activeStreams[asset]) return;
  const stream = STREAMS[asset];
  if (!stream) return;
  if (!retryCount[asset]) retryCount[asset] = 0;
  connectStream(asset, stream);
}

function connectStream(asset, stream) {
  console.log(`[WS:${asset}] Connecting…`);
  broadcastWsStatus();

  const ws = new WebSocket(`wss://stream.binance.us:9443/ws/${stream}@bookTicker`);
  activeStreams[asset] = ws;

  ws.on('open', () => {
    console.log(`[WS:${asset}] Connected`);
    retryCount[asset] = 0;
    broadcastWsStatus();
  });

  ws.on('message', (data) => {
    try {
      const msg = JSON.parse(data.toString());
      if (msg.b && msg.a) {
        const price = (parseFloat(msg.b) + parseFloat(msg.a)) / 2;
        if (mainWindow && !mainWindow.isDestroyed())
          mainWindow.webContents.send('price-update', { asset, price });
      }
    } catch {}
  });

  ws.on('error', err => console.error(`[WS:${asset}] Error:`, err.message));

  ws.on('close', () => {
    console.log(`[WS:${asset}] Closed`);
    delete activeStreams[asset];
    if (wsStarted) {
      retryCount[asset] = (retryCount[asset] || 0) + 1;
      const delay = Math.min(1000 * Math.pow(2, retryCount[asset] - 1), 15000);
      console.log(`[WS:${asset}] Retry in ${delay}ms (attempt ${retryCount[asset]})`);
      broadcastWsStatus();
      retryTimers[asset] = setTimeout(() => {
        if (wsStarted) connectStream(asset, stream);
      }, delay);
    }
  });
}

function stopFeed(asset) {
  clearTimeout(retryTimers[asset]);
  delete retryTimers[asset];
  if (activeStreams[asset]) {
    activeStreams[asset].removeAllListeners();
    activeStreams[asset].terminate();
    delete activeStreams[asset];
  }
}

function stopAllFeeds() {
  wsStarted = false;
  Object.keys(STREAMS).forEach(stopFeed);
  Object.keys(retryCount).forEach(k => delete retryCount[k]);
  sendStatus('disconnected');
}

function sendStatus(status) {
  if (mainWindow && !mainWindow.isDestroyed())
    mainWindow.webContents.send('ws-status', status);
}

// ══════════════════════════════════════════════════════════════════
// IPC HANDLERS
// ══════════════════════════════════════════════════════════════════

// Window controls
ipcMain.on('win-minimize',  () => mainWindow?.minimize());
ipcMain.on('win-maximize',  () => mainWindow?.isMaximized() ? mainWindow.unmaximize() : mainWindow?.maximize());
ipcMain.on('win-close',     () => mainWindow?.close());
ipcMain.on('open-external', (_, url) => shell.openExternal(url));
ipcMain.on('trade-flash',   () => { if (mainWindow && !mainWindow.isFocused()) mainWindow.flashFrame(true); });
ipcMain.handle('is-maximized', () => mainWindow?.isMaximized() ?? false);

// Price feeds
ipcMain.on('start-price-feed', (_, asset) => {
  wsStarted = true;
  startFeed(asset);
});
ipcMain.on('stop-price-feed', (_, asset) => {
  if (asset) stopFeed(asset);
  else       stopAllFeeds();
});

// Credentials — renderer only ever sees status (hasKey/hasSecret), never raw values
ipcMain.handle('save-credentials',      (_, key, secret) => saveCredentials(key, secret));
ipcMain.handle('get-credential-status', ()               => getCredentialStatus());
ipcMain.handle('clear-credentials',     ()               => clearCredentials());

// Binance.US requests — signed here in main, raw key never crosses IPC boundary
ipcMain.handle('execute-binance-request', async (_, method, apiPath, params) => {
  try {
    const data = await binanceRequest(method, apiPath, params || {});
    return { ok: true, data };
  } catch (e) {
    console.error('[Binance Request Failed]', e.message);
    return { ok: false, error: e.message };
  }
});

// ══════════════════════════════════════════════════════════════════
// APP LIFECYCLE
// ══════════════════════════════════════════════════════════════════

app.whenReady().then(createWindow);
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
app.on('activate',          () => { if (!mainWindow) createWindow(); });
