// Electron main process entry: lifecycle, single-instance lock, windows, tray, IPC and MCP.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  app,
  BrowserWindow,
  clipboard,
  dialog,
  ipcMain,
  Menu,
  nativeImage,
  nativeTheme,
  screen,
  session,
  Tray,
  type MenuItemConstructorOptions,
} from 'electron';
import { EVENTS, type SettingsPatch } from '../shared/api';
import type { AppSettingsView, ProjectInfo, RecentProject, WindowContext } from '../shared/types';
import { createIpcHandlers, registerIpc, type IpcEventLike } from './ipc';
import { McpController } from './mcp/controller';
import type { McpContext } from './mcp/tools';
import { extractFlowPaths, PROJECT_EXTENSION, resolveDataPaths } from './paths';
import { ProjectManager, type ProjectSession } from './project-manager';
import { contentSecurityPolicy, isAppUrl, isTrustedSender, type AppOrigin } from './security';
import { FlowError } from './service/flow-service';
import { addRecent, generateToken, removeRecent, SettingsStore, type Settings } from './settings';
import { buildTrayMenu, isTraySupported, keepRunningInTray } from './tray-menu';
import { WindowManager, type Bounds, type ManagedWindow, type WindowRequest } from './window-manager';
import type { CreateProjectInput } from '../shared/schemas';

const here = path.dirname(fileURLToPath(import.meta.url)); // out/main

// ----- data location (must happen before the single-instance lock and app ready) -----

const dataPaths = resolveDataPaths({ userData: app.getPath('userData'), isPackaged: app.isPackaged, env: process.env });
fs.mkdirSync(dataPaths.dataDir, { recursive: true });
app.setPath('userData', dataPaths.dataDir);
app.setAppLogsPath(dataPaths.logsDir);

function log(...parts: unknown[]): void {
  const line = `${new Date().toISOString()} ${parts.map((p) => (p instanceof Error ? (p.stack ?? p.message) : typeof p === 'string' ? p : JSON.stringify(p))).join(' ')}\n`;
  try {
    fs.mkdirSync(dataPaths.logsDir, { recursive: true });
    fs.appendFileSync(path.join(dataPaths.logsDir, 'main.log'), line);
  } catch {
    // logging must never crash the app
  }
  if (!app.isPackaged) process.stderr.write(line);
}

process.on('uncaughtException', (err) => log('uncaughtException', err));
process.on('unhandledRejection', (err) => log('unhandledRejection', err));

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  main();
}

function main(): void {
  const devUrl = !app.isPackaged && process.env.ELECTRON_RENDERER_URL ? process.env.ELECTRON_RENDERER_URL : null;
  const rendererIndex = path.join(here, '../renderer/index.html');
  const origin: AppOrigin = { devUrl, rendererFileUrl: pathToFileURL(rendererIndex).href };
  const iconsDir = app.isPackaged ? path.join(process.resourcesPath, 'icons') : path.join(here, '../../resources/icons');

  const settings = new SettingsStore(dataPaths.settingsFile);
  const projects = new ProjectManager(dataPaths.projectsDir);
  const traySupported = isTraySupported(process.platform, process.env);
  let tray: Tray | null = null;
  let quitting = false;

  // ----- colour mode -----

  // themeSource drives prefers-color-scheme in every renderer, so the renderer's theme code,
  // React Flow and native menus and dialogs all follow the one setting.
  /** Matches Bootstrap's body background, so a window never flashes the wrong colour while loading. */
  function windowBackground(): string {
    return nativeTheme.shouldUseDarkColors ? '#212529' : '#ffffff';
  }

  nativeTheme.on('updated', () => {
    for (const win of BrowserWindow.getAllWindows()) win.setBackgroundColor(windowBackground());
  });

  // ----- windows -----

  function visibleBounds(bounds: Bounds | null): Bounds | null {
    if (!bounds) return null;
    const visible = screen.getAllDisplays().some((d) => {
      const a = d.workArea;
      return bounds.x < a.x + a.width - 50 && bounds.x + bounds.width > a.x + 50 && bounds.y < a.y + a.height - 50 && bounds.y + bounds.height > a.y;
    });
    return visible ? bounds : null;
  }

  function createWindow(request: WindowRequest): ManagedWindow {
    const bounds = visibleBounds(request.bounds);
    const picker = request.kind === 'picker';
    const win = new BrowserWindow({
      width: bounds?.width ?? (picker ? 960 : 1280),
      height: bounds?.height ?? (picker ? 680 : 820),
      ...(bounds ? { x: bounds.x, y: bounds.y } : {}),
      minWidth: 640,
      minHeight: 420,
      show: false,
      title: 'Flow Control',
      icon: path.join(iconsDir, process.platform === 'win32' ? 'icon.ico' : 'icon.png'),
      autoHideMenuBar: true,
      backgroundColor: windowBackground(),
      webPreferences: {
        preload: path.join(here, '../preload/index.cjs'),
        contextIsolation: true,
        sandbox: true,
        nodeIntegration: false,
        nodeIntegrationInWorker: false,
        webSecurity: true,
        allowRunningInsecureContent: false,
        spellcheck: false,
      },
    });
    win.once('ready-to-show', () => {
      // Tests can keep windows hidden; FLOW_CONTROL_HIDE_WINDOWS=1.
      if (process.env.FLOW_CONTROL_HIDE_WINDOWS !== '1') win.show();
    });
    if (devUrl) void win.loadURL(devUrl);
    else void win.loadFile(rendererIndex);

    return {
      id: win.id,
      focus: () => win.focus(),
      show: () => win.show(),
      restore: () => win.restore(),
      isMinimized: () => win.isMinimized(),
      isDestroyed: () => win.isDestroyed(),
      close: () => win.close(),
      getBounds: () => win.getNormalBounds(),
      send: (channel, payload) => {
        if (!win.isDestroyed()) win.webContents.send(channel, payload);
      },
      on: (event, listener) => {
        win.on(event as 'focus', listener);
      },
    };
  }

  const windows = new WindowManager(createWindow);

  windows.onClosed(({ projectId, bounds }) => {
    if (projectId) {
      const session = projects.get(projectId);
      if (session) {
        if (bounds) saveWindowState(session.filePath, { bounds });
        if (!quitting) {
          settings.update((s) => ({ ...s, openProjects: s.openProjects.filter((p) => !samePath(p, session.filePath)) }));
        }
        if (!windows.windowFor(projectId)) projects.close(projectId);
      }
    }
    refreshTray();
  });

  function samePath(a: string, b: string): boolean {
    const norm = (p: string) => (process.platform === 'win32' ? path.resolve(p).toLowerCase() : path.resolve(p));
    return norm(a) === norm(b);
  }

  function saveWindowState(filePath: string, patch: Partial<Settings['windows'][string]>): void {
    settings.update((s) => {
      const key = path.resolve(filePath);
      const current = s.windows[key] ?? { bounds: null, lastFlowId: null };
      return { ...s, windows: { ...s.windows, [key]: { ...current, ...patch } } };
    });
  }

  function windowStateFor(filePath: string): Settings['windows'][string] | undefined {
    return settings.get().windows[path.resolve(filePath)];
  }

  /** Opens a project file in its own window (or focuses it). Closes the picker it was opened from. */
  function openProjectWindow(session: ProjectSession, fromWindowId?: number): ProjectInfo {
    const state = windowStateFor(session.filePath);
    windows.openProject(session.id, state?.bounds ?? null);
    settings.update((s) => {
      const withRecent = addRecent(s, session.filePath);
      const open = withRecent.openProjects.some((p) => samePath(p, session.filePath)) ? withRecent.openProjects : [...withRecent.openProjects, session.filePath];
      return { ...withRecent, openProjects: open };
    });
    if (fromWindowId !== undefined && windows.get(fromWindowId)?.kind === 'picker') {
      BrowserWindow.fromId(fromWindowId)?.close();
    }
    refreshTray();
    return session.info();
  }

  function openPath(filePath: string, fromWindowId?: number): ProjectInfo {
    try {
      return openProjectWindow(projects.open(filePath), fromWindowId);
    } catch (err) {
      if (err instanceof FlowError && /not found/.test(err.message)) settings.update((s) => removeRecent(s, filePath));
      throw err;
    }
  }

  function parentWindow(windowId: number): BrowserWindow | undefined {
    return BrowserWindow.fromId(windowId) ?? undefined;
  }

  // ----- settings view -----

  function settingsView(): AppSettingsView {
    const s = settings.get();
    return {
      colorMode: s.colorMode,
      keepInTray: keepRunningInTray(s.keepInTray, traySupported, tray !== null),
      traySupported: traySupported && tray !== null,
      mcp: { ...s.mcp },
    };
  }

  async function updateSettings(patch: SettingsPatch): Promise<AppSettingsView> {
    const next = settings.update((s) => {
      const mcp = { ...s.mcp };
      if (patch.mcp) {
        if (patch.mcp.enabled !== undefined) mcp.enabled = patch.mcp.enabled;
        if (patch.mcp.port !== undefined) mcp.port = patch.mcp.port;
        if (patch.mcp.authEnabled !== undefined) mcp.authEnabled = patch.mcp.authEnabled;
        if (patch.mcp.allowedOrigins !== undefined) mcp.allowedOrigins = patch.mcp.allowedOrigins;
        if (patch.mcp.regenerateToken || (mcp.authEnabled && !mcp.token)) mcp.token = generateToken();
      }
      return { ...s, colorMode: patch.colorMode ?? s.colorMode, keepInTray: patch.keepInTray ?? s.keepInTray, mcp };
    });
    if (nativeTheme.themeSource !== next.colorMode) nativeTheme.themeSource = next.colorMode;
    await mcp.apply(next.mcp);
    refreshTray();
    return settingsView();
  }

  function listRecent(): RecentProject[] {
    return settings.get().recentProjects.map((filePath) => {
      const open = projects.findByPath(filePath);
      return { filePath, name: open ? open.info().name : path.basename(filePath, PROJECT_EXTENSION), exists: fs.existsSync(filePath) };
    });
  }

  async function chooseOpen(windowId?: number): Promise<boolean> {
    const options: Electron.OpenDialogOptions = {
      title: 'Open Flow Control project',
      defaultPath: dataPaths.projectsDir,
      filters: [{ name: 'Flow Control project', extensions: ['flow'] }],
      properties: ['openFile', 'multiSelections'],
    };
    const parent = windowId !== undefined ? parentWindow(windowId) : undefined;
    const result = parent ? await dialog.showOpenDialog(parent, options) : await dialog.showOpenDialog(options);
    if (result.canceled || result.filePaths.length === 0) return false;
    for (const file of result.filePaths) {
      try {
        openPath(file, windowId);
      } catch (err) {
        dialog.showErrorBox('Could not open project', `${file}\n\n${(err as Error).message}`);
      }
    }
    return true;
  }

  async function chooseSaveTarget(windowId: number | undefined, title: string, defaultName: string): Promise<string | null> {
    fs.mkdirSync(dataPaths.projectsDir, { recursive: true });
    const options: Electron.SaveDialogOptions = {
      title,
      defaultPath: path.join(dataPaths.projectsDir, `${defaultName.replace(/[\\/:*?"<>|]/g, '_')}${PROJECT_EXTENSION}`),
      filters: [{ name: 'Flow Control project', extensions: ['flow'] }],
    };
    const parent = windowId !== undefined ? parentWindow(windowId) : undefined;
    const result = parent ? await dialog.showSaveDialog(parent, options) : await dialog.showSaveDialog(options);
    return result.canceled || !result.filePath ? null : result.filePath;
  }

  // ----- MCP -----

  const mcpContext: McpContext = {
    listOpen: () => projects.list().map((s) => s.info()),
    listRecent,
    openProject: (filePath) => openPath(filePath),
    createProject: (name, description, ids) => openProjectWindow(projects.create({ name, description, ...ids })),
    focusedProjectId: () => windows.focusedProjectId(),
    service: (id) => projects.get(id)?.service,
  };
  const mcp = new McpController(mcpContext, app.getVersion(), settings.get().mcp);
  mcp.onStatus((status) => {
    windows.broadcast(EVENTS.mcpStatus, status);
    refreshTray();
    if (status.error) log('MCP', status.error);
  });

  projects.onChange((event) => windows.sendToProject(event.projectId, EVENTS.changed, event));

  // ----- tray -----

  function openSettingsWindow(): void {
    const projectId = windows.focusedProjectId();
    const target = projectId ? windows.windowFor(projectId) : undefined;
    const win = target ?? windows.showPicker();
    windows.showAll();
    // Wait for the renderer to load if the window is new.
    setTimeout(() => win.send(EVENTS.openSettings, null), target ? 0 : 800);
  }

  function refreshTray(): void {
    if (!tray) return;
    const s = settings.get();
    const status = mcp.status();
    const template = buildTrayMenu(
      { recentProjects: s.recentProjects, windowCount: windows.count(), mcp: { enabled: status.enabled, running: status.running, port: status.port, error: status.error } },
      {
        newProject: () => windows.showPicker(),
        openProject: () => void chooseOpen(),
        openRecent: (filePath) => {
          try {
            openPath(filePath);
          } catch (err) {
            dialog.showErrorBox('Could not open project', `${filePath}\n\n${(err as Error).message}`);
          }
        },
        showAll: () => windows.showAll(),
        toggleMcp: () => void updateSettings({ mcp: { enabled: !settings.get().mcp.enabled } }),
        copyMcpConfig: () => clipboard.writeText(mcp.clientConfig()),
        openSettings: openSettingsWindow,
        quit: () => app.quit(),
      },
    );
    tray.setContextMenu(Menu.buildFromTemplate(template as MenuItemConstructorOptions[]));
    tray.setToolTip(status.running ? `Flow Control (MCP on port ${status.port})` : 'Flow Control');
  }

  function createTray(): void {
    if (!traySupported && settings.get().keepInTray !== true) return;
    try {
      const file = path.join(iconsDir, process.platform === 'win32' ? 'icon.ico' : 'icon.png');
      let image = nativeImage.createFromPath(file);
      if (process.platform !== 'win32') image = image.resize({ width: 22, height: 22 });
      tray = new Tray(image);
      tray.on('click', () => (windows.count() > 0 ? windows.showAll() : windows.showPicker()));
      refreshTray();
    } catch (err) {
      log('Tray unavailable, closing the last window will quit', err);
      tray = null;
    }
  }

  // ----- app menu (no Undo/Redo accelerators: the designer handles Ctrl+Z itself) -----

  function buildAppMenu(): void {
    const focusedWindowId = () => BrowserWindow.getFocusedWindow()?.id;
    const template: MenuItemConstructorOptions[] = [
      {
        label: 'File',
        submenu: [
          { label: 'New Project…', accelerator: 'CmdOrCtrl+N', click: () => windows.showPicker() },
          { label: 'Open Project…', accelerator: 'CmdOrCtrl+O', click: () => void chooseOpen(focusedWindowId()) },
          { type: 'separator' },
          { label: 'Settings…', accelerator: 'CmdOrCtrl+,', click: openSettingsWindow },
          { type: 'separator' },
          { role: 'close' },
          { label: 'Quit', accelerator: 'CmdOrCtrl+Q', click: () => app.quit() },
        ],
      },
      { label: 'Edit', submenu: [{ role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { role: 'selectAll' }] },
      {
        label: 'View',
        submenu: [
          { role: 'resetZoom' },
          { role: 'zoomIn' },
          { role: 'zoomOut' },
          { type: 'separator' },
          { role: 'togglefullscreen' },
          ...(app.isPackaged ? [] : ([{ type: 'separator' }, { role: 'reload' }, { role: 'toggleDevTools' }] as MenuItemConstructorOptions[])),
        ],
      },
    ];
    Menu.setApplicationMenu(Menu.buildFromTemplate(template));
  }

  // ----- IPC -----

  function sessionForWindow(windowId: number): ProjectSession {
    const entry = windows.get(windowId);
    if (!entry?.projectId) throw new FlowError('This window has no project open.');
    return projects.require(entry.projectId);
  }

  const handlers = createIpcHandlers({
    serviceFor: (windowId) => sessionForWindow(windowId).service,
    projectIdFor: (windowId) => sessionForWindow(windowId).id,
    getContext: (windowId): WindowContext => {
      const entry = windows.get(windowId);
      if (!entry || entry.kind === 'picker' || !entry.projectId) return { view: 'picker' };
      const session = projects.require(entry.projectId);
      return { view: 'project', project: session.info(), lastFlowId: windowStateFor(session.filePath)?.lastFlowId ?? null };
    },
    listRecent,
    createProject: (windowId, input: CreateProjectInput) => {
      openProjectWindow(projects.create(input), windowId);
    },
    createProjectAs: async (windowId, input) => {
      const target = await chooseSaveTarget(windowId, 'Create project as', input.name);
      if (!target) return false;
      openProjectWindow(projects.create(input, target), windowId);
      return true;
    },
    openProjectDialog: (windowId) => chooseOpen(windowId),
    chooseFlowFile: async (windowId) => {
      const options: Electron.OpenDialogOptions = {
        title: 'Choose a Flow Control project to use as a subflow',
        defaultPath: path.dirname(sessionForWindow(windowId).filePath),
        filters: [{ name: 'Flow Control project', extensions: ['flow'] }],
        properties: ['openFile'],
      };
      const parent = parentWindow(windowId);
      const result = parent ? await dialog.showOpenDialog(parent, options) : await dialog.showOpenDialog(options);
      return result.canceled || result.filePaths.length === 0 ? null : result.filePaths[0];
    },
    openProjectPath: (windowId, filePath) => {
      openPath(filePath, windowId);
    },
    removeRecent: (filePath) => {
      settings.update((s) => removeRecent(s, filePath));
    },
    showPicker: () => {
      windows.showPicker();
    },
    saveProjectAs: async (windowId) => {
      const current = sessionForWindow(windowId);
      const target = await chooseSaveTarget(windowId, 'Save project as', current.info().name);
      if (!target) return false;
      const copy = projects.saveAs(current.id, target);
      windows.assign(windowId, copy.id);
      projects.close(current.id);
      settings.update((s) => {
        const open = s.openProjects.filter((p) => !samePath(p, current.filePath));
        return { ...addRecent(s, copy.filePath), openProjects: [...open, copy.filePath] };
      });
      BrowserWindow.fromId(windowId)?.webContents.reload();
      return true;
    },
    setLastFlow: (windowId, flowId) => {
      saveWindowState(sessionForWindow(windowId).filePath, { lastFlowId: flowId });
    },
    getSettings: settingsView,
    updateSettings,
    getMcpStatus: () => mcp.status(),
    copyMcpConfig: () => {
      const text = mcp.clientConfig();
      clipboard.writeText(text);
      return text;
    },
  });

  registerIpc(ipcMain, handlers, {
    isTrusted: (event: IpcEventLike) => isTrustedSender(event.senderFrame, origin),
    windowIdFor: (event: IpcEventLike) => {
      const win = BrowserWindow.getAllWindows().find((w) => w.webContents.id === event.sender.id);
      return win && windows.get(win.id) ? win.id : null;
    },
  });

  // ----- hardening -----

  app.on('web-contents-created', (_event, contents) => {
    contents.setWindowOpenHandler(() => ({ action: 'deny' }));
    contents.on('will-navigate', (event, url) => {
      if (!isAppUrl(url, origin)) event.preventDefault();
    });
    contents.on('will-redirect', (event, url) => {
      if (!isAppUrl(url, origin)) event.preventDefault();
    });
    contents.on('will-attach-webview', (event) => event.preventDefault());
  });

  // ----- lifecycle -----

  app.on('second-instance', (_event, argv, cwd) => {
    const files = extractFlowPaths(argv, cwd);
    if (files.length === 0) {
      if (windows.count() > 0) windows.showAll();
      else windows.showPicker();
      return;
    }
    for (const file of files) {
      try {
        openPath(file);
      } catch (err) {
        dialog.showErrorBox('Could not open project', `${file}\n\n${(err as Error).message}`);
      }
    }
  });

  app.on('window-all-closed', () => {
    if (!quitting && keepRunningInTray(settings.get().keepInTray, traySupported, tray !== null)) return;
    app.quit();
  });

  app.on('before-quit', () => {
    if (quitting) return;
    quitting = true;
    // Remember which projects were open so they are restored next launch.
    const open = windows.snapshot();
    settings.update((s) => {
      const filePaths = open.map((o) => projects.get(o.projectId)?.filePath).filter((p): p is string => !!p);
      const windowsState = { ...s.windows };
      for (const o of open) {
        const file = projects.get(o.projectId)?.filePath;
        if (file) windowsState[path.resolve(file)] = { ...(windowsState[path.resolve(file)] ?? { lastFlowId: null }), bounds: o.bounds };
      }
      return { ...s, openProjects: filePaths, windows: windowsState };
    });
  });

  app.on('will-quit', (event) => {
    if (mcp.status().running) {
      event.preventDefault();
      void mcp.stop().finally(() => {
        projects.closeAll();
        tray?.destroy();
        app.exit(0);
      });
      return;
    }
    projects.closeAll();
    tray?.destroy();
  });

  void app.whenReady().then(async () => {
    if (process.platform === 'win32') app.setAppUserModelId('com.flowcontrol.app');
    // Before any window opens, so the first paint already uses the chosen mode.
    nativeTheme.themeSource = settings.get().colorMode;

    session.defaultSession.setPermissionRequestHandler((_wc, _permission, callback) => callback(false));
    session.defaultSession.webRequest.onHeadersReceived((details, callback) => {
      callback({ responseHeaders: { ...details.responseHeaders, 'Content-Security-Policy': [contentSecurityPolicy(devUrl)] } });
    });

    buildAppMenu();
    createTray();

    // Restore last session, then any files passed on the command line.
    const restore = settings.get().openProjects;
    const fromArgs = extractFlowPaths(process.argv.slice(app.isPackaged ? 1 : 2), process.cwd());
    let opened = 0;
    for (const file of [...restore, ...fromArgs]) {
      try {
        openPath(file);
        opened++;
      } catch (err) {
        log('Could not reopen', file, err);
        settings.update((s) => ({ ...s, openProjects: s.openProjects.filter((p) => !samePath(p, file)) }));
      }
    }
    if (opened === 0) windows.showPicker();

    await mcp.apply(settings.get().mcp);
    refreshTray();
  });
}
