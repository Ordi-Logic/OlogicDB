import { createWriteStream, mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { app, BrowserWindow, dialog, Menu, session, shell, utilityProcess } from 'electron';
import type { Ready } from './server';

const HERE = path.dirname(fileURLToPath(import.meta.url));

/** Démarre le serveur et attend son adresse ; son journal (avertissements et erreurs) va dans un fichier. */
function startServer(): Promise<Ready> {
  const dataDir = process.env.OLOGICDB_DATA_DIR ?? path.join(app.getPath('userData'), 'data');
  app.setAppLogsPath();
  mkdirSync(app.getPath('logs'), { recursive: true });
  const logFile = path.join(app.getPath('logs'), 'server.log');
  const log = createWriteStream(logFile, { flags: 'a' });

  const server = utilityProcess.fork(path.join(HERE, 'server.js'), [], {
    serviceName: 'OlogicDB',
    stdio: 'pipe',
    env: {
      ...process.env,
      OLOGICDB_DATA_DIR: dataDir,
      // Sur un poste, les fichiers de la personne qui l'utilise sont ouvrables, et pas tout le disque.
      OLOGICDB_SQLITE_DIRS: process.env.OLOGICDB_SQLITE_DIRS ?? [path.join(dataDir, 'sqlite'), app.getPath('home')].join(path.delimiter),
    },
  });
  server.stdout?.pipe(log, { end: false });
  server.stderr?.pipe(log, { end: false });
  let quitting = false;
  app.on('will-quit', () => {
    // L'arrêt du serveur qui suit est voulu : ce n'est pas une panne.
    quitting = true;
    server.kill();
  });

  return new Promise((resolve, reject) => {
    let ready = false;
    server.once('message', (message: Ready) => {
      ready = true;
      resolve(message);
    });
    server.once('exit', (code) => {
      const error = new Error(`server stopped (${code}). ${logFile}`);
      if (quitting) return;
      if (!ready) return reject(error);
      dialog.showErrorBox('OlogicDB', error.message);
      app.quit();
    });
  });
}

function menu(home: () => void) {
  const fr = app.getLocale().startsWith('fr');
  Menu.setApplicationMenu(
    Menu.buildFromTemplate([
      ...(process.platform === 'darwin' ? [{ role: 'appMenu' as const }] : []),
      { role: 'fileMenu' },
      { role: 'editMenu' },
      {
        label: fr ? 'Affichage' : 'View',
        submenu: [
          // Retour depuis la page d'un fournisseur SSO : la fenêtre n'a pas de barre d'adresse.
          { label: fr ? "Revenir à l'application" : 'Back to the application', accelerator: 'CmdOrCtrl+Shift+H', click: home },
          { role: 'reload' },
          { type: 'separator' },
          { role: 'resetZoom' },
          { role: 'zoomIn' },
          { role: 'zoomOut' },
          { type: 'separator' },
          { role: 'togglefullscreen' },
          { role: 'toggleDevTools' },
        ],
      },
      { role: 'windowMenu' },
    ]),
  );
}

async function start() {
  await app.whenReady();
  const { url, setupToken } = await startServer();

  // Aucune permission du navigateur n'est nécessaire, hormis copier dans le presse-papiers.
  const allowed = (permission: string) => permission === 'clipboard-sanitized-write';
  session.defaultSession.setPermissionRequestHandler((_contents, permission, callback) => callback(allowed(permission)));
  session.defaultSession.setPermissionCheckHandler((_contents, permission) => allowed(permission));

  const window = new BrowserWindow({
    width: 1280,
    height: 800,
    minWidth: 800,
    minHeight: 500,
    icon: path.join(HERE, 'icon.png'),
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, spellcheck: false },
  });
  window.webContents.setWindowOpenHandler(({ url: target }) => {
    if (target.startsWith('https:')) void shell.openExternal(target);
    return { action: 'deny' };
  });
  // Le SSO quitte l'application puis y revient ; tout autre protocole que le web est bloqué.
  window.webContents.on('will-navigate', (event) => {
    if (!/^https?:/.test(event.url)) event.preventDefault();
  });
  app.on('second-instance', () => {
    if (window.isMinimized()) window.restore();
    window.focus();
  });

  menu(() => void window.loadURL(url));
  await window.loadURL(setupToken ? `${url}/#setup=${setupToken}` : url);
}

app.on('window-all-closed', () => app.quit());

if (!app.requestSingleInstanceLock()) app.quit();
else {
  start().catch((err: Error) => {
    dialog.showErrorBox('OlogicDB', err.message);
    app.quit();
  });
}
