// Electron main process: serves the built app from a local 127.0.0.1 server
// (WASM + workers misbehave on file://) and proxies AI calls through Node,
// so no provider is blocked by browser CORS rules.
const { app, BrowserWindow, ipcMain, net, shell } = require('electron');
const http = require('http');
const fs = require('fs');
const path = require('path');

const DIST = path.join(__dirname, '..', 'dist');
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json', '.wasm': 'application/wasm', '.svg': 'image/svg+xml',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.ico': 'image/x-icon',
  '.woff': 'font/woff', '.woff2': 'font/woff2', '.map': 'application/json',
};

function startServer() {
  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      let rel = decodeURIComponent((req.url || '/').split('?')[0]);
      if (rel === '/') rel = '/index.html';
      const file = path.normalize(path.join(DIST, rel));
      if (!file.startsWith(DIST)) { res.writeHead(403); return res.end(); }
      fs.readFile(file, (err, data) => {
        if (err) { res.writeHead(404); return res.end('Not found'); }
        res.writeHead(200, {
          'Content-Type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream',
          'Cross-Origin-Opener-Policy': 'same-origin',
          'Cross-Origin-Embedder-Policy': 'credentialless',
        });
        res.end(data);
      });
    });
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => resolve(server.address().port));
  });
}

// Chromium's network stack has no 5-minute response timeout (Node's fetch does),
// which matters for slow local models that think for several minutes.
ipcMain.handle('llm-fetch', async (_e, req) => {
  try {
    const r = await net.fetch(req.url, { method: req.method || 'POST', headers: req.headers, body: req.body });
    return { ok: r.ok, status: r.status, text: await r.text() };
  } catch (err) {
    const cause = err && err.cause && (err.cause.code || err.cause.message);
    return { ok: false, status: 0, text: String((err && err.message) || err) + (cause ? ' (' + cause + ')' : '') };
  }
});

async function createWindow() {
  const port = await startServer();
  const win = new BrowserWindow({
    width: 1500, height: 950, backgroundColor: '#0b0f14', title: 'AI-IFC Operator',
    webPreferences: { preload: path.join(__dirname, 'preload.cjs'), contextIsolation: true, nodeIntegration: false },
  });
  win.setMenuBarVisibility(false);
  win.webContents.setWindowOpenHandler(({ url }) => { shell.openExternal(url); return { action: 'deny' }; });
  win.webContents.on('will-navigate', (e, url) => {
    if (!url.startsWith('http://127.0.0.1:' + port)) { e.preventDefault(); shell.openExternal(url); }
  });
  win.loadURL('http://127.0.0.1:' + port + '/');
}

app.whenReady().then(createWindow);
app.on('window-all-closed', () => app.quit());
app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
