// Tray menu as a pure function of app state, so it can be unit tested without Electron.
import path from 'node:path';

export interface TrayState {
  recentProjects: string[];
  windowCount: number;
  mcp: { enabled: boolean; running: boolean; port: number; error: string | null };
}

export interface TrayActions {
  newProject(): void;
  openProject(): void;
  openRecent(filePath: string): void;
  showAll(): void;
  toggleMcp(): void;
  copyMcpConfig(): void;
  openSettings(): void;
  quit(): void;
}

/** Matches Electron's MenuItemConstructorOptions for the fields used here. */
export interface MenuItem {
  label?: string;
  type?: 'normal' | 'separator' | 'submenu' | 'checkbox';
  enabled?: boolean;
  checked?: boolean;
  click?: () => void;
  submenu?: MenuItem[];
}

export function mcpStatusLabel(mcp: TrayState['mcp']): string {
  if (!mcp.enabled) return 'MCP server: off';
  if (mcp.error) return `MCP server: error (${mcp.error})`;
  return mcp.running ? `MCP server: running on port ${mcp.port}` : 'MCP server: starting…';
}

export function buildTrayMenu(state: TrayState, actions: TrayActions): MenuItem[] {
  const recent: MenuItem[] =
    state.recentProjects.length > 0
      ? state.recentProjects.map((p) => ({ label: `${path.basename(p, '.flow')}  —  ${path.dirname(p)}`, click: () => actions.openRecent(p) }))
      : [{ label: 'No recent projects', enabled: false }];

  return [
    { label: 'New Project…', click: actions.newProject },
    { label: 'Open Project…', click: actions.openProject },
    { label: 'Recent Projects', submenu: recent },
    { type: 'separator' },
    { label: 'Show All Windows', enabled: state.windowCount > 0, click: actions.showAll },
    { type: 'separator' },
    { label: mcpStatusLabel(state.mcp), enabled: false },
    { label: 'Enable MCP server', type: 'checkbox', checked: state.mcp.enabled, click: actions.toggleMcp },
    { label: 'Copy MCP connection config', enabled: state.mcp.enabled && state.mcp.running, click: actions.copyMcpConfig },
    { type: 'separator' },
    { label: 'Settings…', click: actions.openSettings },
    { label: 'Quit Flow Control', click: actions.quit },
  ];
}

/**
 * Best guess at tray support. Windows always has one. On Linux the tray needs
 * StatusNotifier/AppIndicator: KDE, XFCE, Cinnamon, MATE, LXQt and Ubuntu's GNOME
 * (which ships the AppIndicator extension) have it; stock GNOME does not.
 */
export function isTraySupported(platform: NodeJS.Platform, env: NodeJS.ProcessEnv): boolean {
  if (platform === 'win32' || platform === 'darwin') return true;
  if (platform !== 'linux') return false;
  const desktop = `${env.XDG_CURRENT_DESKTOP ?? ''}:${env.DESKTOP_SESSION ?? ''}`.toLowerCase();
  if (desktop.replace(/:/g, '') === '') return false;
  if (desktop.includes('gnome')) return desktop.includes('ubuntu') || desktop.includes('pop') || desktop.includes('zorin');
  return true;
}

/** Whether closing the last window keeps the app running. */
export function keepRunningInTray(setting: boolean | null, traySupported: boolean, trayCreated: boolean): boolean {
  if (!trayCreated || !traySupported) return false;
  return setting ?? true;
}
