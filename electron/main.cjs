// Electron Main Process for 初星怪文书工坊 (Native Desktop Shell + Embedded Unity D3D11)
// Keeps userData and sessionData strictly inside d:\怪文书项目\cache\ so nothing is scattered.

const { app, BrowserWindow, ipcMain } = require('electron');
const { spawn } = require('node:child_process');
const http = require('node:http');
const path = require('node:path');
const fs = require('node:fs');

const ROOT = path.resolve(__dirname, '..');
const PORT = Number(process.env.KWS_PORT || 4180);
const SERVER_URL = `http://127.0.0.1:${PORT}`;
const ENABLE_UNITY = process.env.KWS_ENABLE_UNITY === '1';

const userDataDir = path.join(ROOT, 'cache', 'electron-userdata');
const sessionDataDir = path.join(ROOT, 'cache', 'electron-session');
fs.mkdirSync(userDataDir, { recursive: true });
fs.mkdirSync(sessionDataDir, { recursive: true });
app.setPath('userData', userDataDir);
app.setPath('sessionData', sessionDataDir);

if (!app.requestSingleInstanceLock()) {
  app.quit();
  process.exit(0);
}

let win = null;
let serverProc = null;

function waitForServer(timeoutMs = 15000) {
  const start = Date.now();
  return new Promise((resolve, reject) => {
    const ping = () => {
      const req = http.get(`${SERVER_URL}/api/health`, res => {
        res.resume();
        if (res.statusCode === 200) return resolve();
        retry();
      });
      req.on('error', retry);
      req.setTimeout(1000, () => { req.destroy(); retry(); });
    };
    const retry = () => {
      if (Date.now() - start > timeoutMs) return reject(new Error('本地服务启动超时'));
      setTimeout(ping, 250);
    };
    ping();
  });
}

function postJson(urlPath, body) {
  return new Promise((resolve, reject) => {
    const data = Buffer.from(JSON.stringify(body), 'utf8');
    const req = http.request(
      `${SERVER_URL}${urlPath}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Content-Length': data.length },
      },
      res => {
        const chunks = [];
        res.on('data', c => chunks.push(c));
        res.on('end', () => {
          try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); }
          catch { resolve({}); }
        });
      }
    );
    req.on('error', reject);
    req.write(data);
    req.end();
  });
}

async function ensureServer() {
  try {
    await waitForServer(1200);
    return;
  } catch { /* start our own server child */ }

  serverProc = spawn(process.execPath, [path.join(ROOT, 'server', 'index.mjs')], {
    cwd: ROOT,
    stdio: 'inherit',
    windowsHide: true,
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', KWS_PORT: String(PORT) },
  });
  await waitForServer(20000);
}

ipcMain.handle('kws:window-metrics', () => {
  if (!win || win.isDestroyed()) return null;
  return {
    bounds: win.getBounds(),
    contentBounds: win.getContentBounds(),
    contentSize: win.getContentSize(),
  };
});

ipcMain.handle('kws:attach-unity', async () => {
  if (!win || win.isDestroyed()) return { ok: false, error: '窗口不可用' };
  const handle = win.getNativeWindowHandle();
  const hwnd = handle.length >= 8 ? handle.readBigUInt64LE().toString() : String(handle.readUInt32LE());
  return postJson('/api/unity/attach', { hwnd });
});

async function createWindow() {
  await ensureServer();
  win = new BrowserWindow({
    width: 1480,
    height: 920,
    minWidth: 1120,
    minHeight: 720,
    backgroundColor: '#151718',
    autoHideMenuBar: true,
    title: '初星怪文书工坊 · Gakumas KWS Studio',
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false,
    },
  });

  win.webContents.on('render-process-gone', (_event, details) => {
    console.error('[KWS Desktop] renderer gone:', details?.reason, details?.exitCode);
    if (win && !win.isDestroyed()) {
      setTimeout(() => {
        if (win && !win.isDestroyed()) win.loadURL(SERVER_URL).catch(() => {});
      }, 400);
    }
  });

  await win.loadURL(SERVER_URL);

  if (ENABLE_UNITY) {
    const handle = win.getNativeWindowHandle();
    const hwnd = handle.length >= 8 ? handle.readBigUInt64LE().toString() : String(handle.readUInt32LE());
    postJson('/api/unity/attach', { hwnd }).catch(() => {});
  }

  win.on('closed', () => { win = null; });
}

app.on('second-instance', () => {
  if (win && !win.isDestroyed()) {
    if (win.isMinimized()) win.restore();
    win.focus();
  }
});

app.whenReady().then(createWindow).catch(err => {
  console.error('[KWS Desktop] startup failed:', err);
  app.quit();
});

app.on('before-quit', async () => {
  if (ENABLE_UNITY) {
    try { await postJson('/api/unity/stop', {}); } catch {}
  }
  if (serverProc && serverProc.exitCode === null) {
    try { serverProc.kill(); } catch {}
  }
});

app.on('window-all-closed', () => {
  app.quit();
});
