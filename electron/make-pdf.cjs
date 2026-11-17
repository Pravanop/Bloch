// Render docs/manual.html to docs/Bloch-User-Manual.pdf (A4, light colours). Usage: npm run manual:pdf
const { app, BrowserWindow, nativeTheme } = require('electron');
const path = require('path');
const fs = require('fs');

const root = path.join(__dirname, '..');
nativeTheme.themeSource = 'light';
app.whenReady().then(async () => {
  const win = new BrowserWindow({ show: false, width: 1100, height: 900 });
  await win.loadFile(path.join(root, 'docs', 'manual.html'));
  await win.webContents.executeJavaScript('Promise.all([...document.images].map(i => i.decode().catch(() => {})))');
  const pdf = await win.webContents.printToPDF({ printBackground: true, pageSize: 'A4', margins: { top: 0.6, bottom: 0.7, left: 0.6, right: 0.6 } });
  const out = path.join(root, 'docs', 'Bloch-User-Manual.pdf');
  fs.writeFileSync(out, pdf);
  console.log(`wrote ${out} (${Math.round(pdf.length / 1024)} KB)`);
  app.quit();
}).catch(err => { console.error(err); app.exit(1); });
