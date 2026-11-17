// Bloch's Electron shell: serves the app over a custom app:// protocol (ES modules + fetch need a real origin),
// adds a native File > Open and opens files dropped on the Dock icon.
const { app, BrowserWindow, Menu, dialog, protocol, net, shell, ipcMain } = require('electron');
const path = require('path');
const fs = require('fs');
const { pathToFileURL } = require('url');

const ROOT = path.join(__dirname, '..');
protocol.registerSchemesAsPrivileged([
  { scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } },
]);

let win = null;
let pending = [];          // files to open once the renderer is ready
let ready = false;

function sendFile(file) {
  try {
    const text = fs.readFileSync(file, 'utf8');
    win.webContents.send('open-file', { name: path.basename(file), text, path: file });
  } catch (err) {
    dialog.showErrorBox('Could not open file', String(err.message || err));
  }
}
function openFiles(files) {
  if (!win || !ready) { pending.push(...files); return; }
  files.forEach(sendFile);
}

// Save As: only shows the dialog (the renderer picks the format from the chosen name and then writes).
ipcMain.handle('pick-save', async (_e, { defaultName }) => {
  const r = await dialog.showSaveDialog(win, {
    title: 'Save structure', defaultPath: defaultName,
    filters: [{ name: 'VASP (POSCAR)', extensions: ['vasp', 'poscar'] }, { name: 'CIF', extensions: ['cif'] }, { name: 'Magnetic CIF', extensions: ['mcif'] }, { name: 'extXYZ', extensions: ['xyz', 'extxyz'] }, { name: 'All files', extensions: ['*'] }],
  });
  return r.canceled ? null : { path: r.filePath, name: path.basename(r.filePath) };
});
ipcMain.handle('write-file', async (_e, { path: target, text }) => {
  try { fs.writeFileSync(target, text); return { ok: true }; } catch (err) { return { ok: false, error: String(err.message || err) }; }
});

// the renderer tells us when the projection pane opens or closes (so the menu tick stays right)
ipcMain.on('open-dialog', () => openDialog());           // the Open button / tab menu use the same native dialog as File ▸ Open
ipcMain.on('projection-state', (_e, on) => {
  const item = Menu.getApplicationMenu()?.getMenuItemById('projection');
  if (item) item.checked = !!on;
});

async function openDialog() {
  const r = await dialog.showOpenDialog(win, {
    title: 'Open structure',
    properties: ['openFile', 'multiSelections'],
  });
  if (!r.canceled) openFiles(r.filePaths);
}

let manualWin = null;
function openManual(url = 'app://bloch/docs/manual.html') {
  if (manualWin && !manualWin.isDestroyed()) { manualWin.loadURL(url); manualWin.show(); manualWin.focus(); return; }
  manualWin = new BrowserWindow({ width: 1180, height: 860, minWidth: 640, minHeight: 480, title: 'Bloch User Manual', backgroundColor: '#ffffff' });
  manualWin.loadURL(url);
  manualWin.webContents.setWindowOpenHandler(({ url: u }) => { shell.openExternal(u); return { action: 'deny' }; });
  manualWin.on('closed', () => { manualWin = null; });
}

function createWindow() {
  win = new BrowserWindow({
    width: 1440, height: 900, minWidth: 900, minHeight: 600,
    backgroundColor: '#14161b', title: 'Bloch',
    titleBarStyle: 'hiddenInset', trafficLightPosition: { x: 14, y: 14 },
    webPreferences: { preload: path.join(__dirname, 'preload.cjs'), contextIsolation: true, sandbox: false },
  });
  win.loadURL('app://bloch/index.html');
  win.webContents.on('did-finish-load', () => { ready = true; const f = pending; pending = []; f.forEach(sendFile); });
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('app://bloch/docs/')) { openManual(url); return { action: 'deny' }; }
    shell.openExternal(url); return { action: 'deny' };
  });
  win.on('closed', () => { win = null; ready = false; });
}

const send = action => () => { if (win) win.webContents.send('menu', action); };

function buildMenu() {
  const mac = process.platform === 'darwin';
  // Undo/redo/select-all are deliberately NOT menu roles: the app handles ⌘Z / ⇧⌘Z / ⌘A itself.
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    ...(mac ? [{ label: 'Bloch', submenu: [{ role: 'about' }, { type: 'separator' }, { label: 'Atom Colours…', accelerator: 'CmdOrCtrl+Shift+C', click: send('atom-colors') }, { type: 'separator' }, { role: 'hide' }, { role: 'hideOthers' }, { role: 'unhide' }, { type: 'separator' }, { role: 'quit' }] }] : []),
    { label: 'File', submenu: [
      { label: 'New Tab', accelerator: 'CmdOrCtrl+T', click: send('new-tab') },
      { label: 'Open…', accelerator: 'CmdOrCtrl+O', click: openDialog },
      { label: 'Save', accelerator: 'CmdOrCtrl+S', click: send('save') },
      { label: 'Save As…', accelerator: 'CmdOrCtrl+Shift+S', click: send('save-as') },
      { label: 'Duplicate Tab', click: send('duplicate-tab') },
      { type: 'separator' },
      { label: 'Close Tab', accelerator: 'CmdOrCtrl+W', click: send('close-tab') },
      { label: 'Close Window', accelerator: 'CmdOrCtrl+Shift+W', role: 'close' },
    ] },
    { label: 'Edit', submenu: [
      { role: 'cut' }, { role: 'copy' }, { role: 'paste' },
      { type: 'separator' },
      { id: 'projection', label: '2D Projection', type: 'checkbox', accelerator: 'Alt+CmdOrCtrl+P', click: send('projection') },
    ] },
    { label: 'View', submenu: [
      { label: 'Atom Colours…', accelerator: mac ? undefined : 'CmdOrCtrl+Shift+C', click: send('atom-colors') },
      { type: 'separator' },
      { label: 'Black Background', accelerator: 'CmdOrCtrl+Shift+B', click: send('bg-black') },
      { label: 'White Background', accelerator: 'CmdOrCtrl+Shift+L', click: send('bg-white') },
      { type: 'separator' },
      { role: 'togglefullscreen' }, { role: 'zoomIn' }, { role: 'zoomOut' }, { role: 'resetZoom' },
      { type: 'separator' }, { role: 'toggleDevTools' }, { role: 'reload' },
    ] },
    { label: 'Window', submenu: [
      { label: 'Next Tab', accelerator: 'Ctrl+Tab', click: send('next-tab') },
      { label: 'Previous Tab', accelerator: 'Ctrl+Shift+Tab', click: send('prev-tab') },
      { type: 'separator' }, { role: 'minimize' }, { role: 'zoom' },
    ] },
    { role: 'help', submenu: [{ label: 'Bloch User Manual', accelerator: 'F1', click: () => openManual() }] },
  ]));
}

app.on('open-file', (e, file) => { e.preventDefault(); openFiles([file]); });
app.setName('Bloch');
app.whenReady().then(() => {
  app.setAboutPanelOptions({ applicationName: 'Bloch', applicationVersion: app.getVersion(), copyright: 'Crystal structure viewer and editor' });
  protocol.handle('app', req => {
    const u = new URL(req.url);
    const file = path.normalize(path.join(ROOT, decodeURIComponent(u.pathname)));
    if (!file.startsWith(ROOT)) return new Response('forbidden', { status: 403 });
    return net.fetch(pathToFileURL(file).toString());
  });
  buildMenu();
  createWindow();
  const argvFiles = process.argv.slice(app.isPackaged ? 1 : 2).filter(a => !a.startsWith('-') && fs.existsSync(a));
  openFiles(argvFiles);
  app.on('activate', () => { if (!win) createWindow(); });
});
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
