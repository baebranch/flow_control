import { describe, expect, it, vi } from 'vitest';
import { WindowManager, type ManagedWindow, type WindowRequest } from '../../src/main/window-manager';
import { buildTrayMenu, isTraySupported, keepRunningInTray, mcpStatusLabel, type TrayActions, type TrayState } from '../../src/main/tray-menu';
import { contentSecurityPolicy, isAppUrl, isTrustedSender } from '../../src/main/security';

class FakeWindow implements ManagedWindow {
  static next = 1;
  readonly id = FakeWindow.next++;
  focused = 0;
  shown = 0;
  restored = 0;
  minimized = false;
  destroyed = false;
  sent: { channel: string; payload: unknown }[] = [];
  private handlers: Record<string, (() => void)[]> = {};
  constructor(readonly request: WindowRequest) {}
  focus() {
    this.focused++;
    this.fire('focus');
  }
  show() {
    this.shown++;
  }
  restore() {
    this.restored++;
    this.minimized = false;
  }
  isMinimized() {
    return this.minimized;
  }
  isDestroyed() {
    return this.destroyed;
  }
  close() {
    this.fire('close');
    this.destroyed = true;
    this.fire('closed');
  }
  getBounds() {
    return { x: 1, y: 2, width: 800, height: 600 };
  }
  send(channel: string, payload: unknown) {
    this.sent.push({ channel, payload });
  }
  on(event: string, listener: () => void) {
    (this.handlers[event] ??= []).push(listener);
  }
  fire(event: string) {
    for (const h of this.handlers[event] ?? []) h();
  }
}

function manager() {
  const created: FakeWindow[] = [];
  const wm = new WindowManager((req) => {
    const w = new FakeWindow(req);
    created.push(w);
    return w;
  });
  return { wm, created };
}

describe('WindowManager', () => {
  it('opens one window per project and focuses the existing one on reopen', () => {
    const { wm, created } = manager();
    const first = wm.openProject('p1');
    expect(first.created).toBe(true);
    (first.win as FakeWindow).minimized = true;
    const again = wm.openProject('p1');
    expect(again.created).toBe(false);
    expect(again.win).toBe(first.win);
    expect((first.win as FakeWindow).restored).toBe(1);
    expect((first.win as FakeWindow).focused).toBeGreaterThan(0);
    wm.openProject('p2');
    expect(created).toHaveLength(2);
    expect(wm.projectIds().sort()).toEqual(['p1', 'p2']);
  });

  it('passes saved bounds to the factory', () => {
    const { wm, created } = manager();
    wm.openProject('p1', { x: 5, y: 6, width: 700, height: 500 });
    expect(created[0].request).toEqual({ kind: 'project', projectId: 'p1', bounds: { x: 5, y: 6, width: 700, height: 500 } });
  });

  it('keeps a single picker window', () => {
    const { wm, created } = manager();
    const a = wm.showPicker();
    const b = wm.showPicker();
    expect(a).toBe(b);
    expect(created).toHaveLength(1);
  });

  it('tracks the focused project and falls back to the only one', () => {
    const { wm } = manager();
    const a = wm.openProject('p1').win as FakeWindow;
    expect(wm.focusedProjectId()).toBe('p1');
    const b = wm.openProject('p2').win as FakeWindow;
    b.focus();
    expect(wm.focusedProjectId()).toBe('p2');
    a.focus();
    expect(wm.focusedProjectId()).toBe('p1');
    a.close();
    expect(wm.focusedProjectId()).toBe('p2');
  });

  it('routes events only to the window that has the project', () => {
    const { wm } = manager();
    const a = wm.openProject('p1').win as FakeWindow;
    const b = wm.openProject('p2').win as FakeWindow;
    wm.sendToProject('p1', 'chan', 42);
    expect(a.sent).toEqual([{ channel: 'chan', payload: 42 }]);
    expect(b.sent).toEqual([]);
  });

  it('reports closed windows with their last bounds and forgets them', () => {
    const { wm } = manager();
    const closed = vi.fn();
    wm.onClosed(closed);
    const win = wm.openProject('p1').win as FakeWindow;
    win.close();
    expect(closed).toHaveBeenCalledWith({ windowId: win.id, kind: 'project', projectId: 'p1', bounds: { x: 1, y: 2, width: 800, height: 600 } });
    expect(wm.windowFor('p1')).toBeUndefined();
    expect(wm.count()).toBe(0);
  });

  it('assign turns a picker into a project window', () => {
    const { wm } = manager();
    const picker = wm.showPicker();
    wm.assign(picker.id, 'p9');
    expect(wm.get(picker.id)).toEqual({ kind: 'project', projectId: 'p9' });
    expect(wm.openProject('p9').created).toBe(false);
  });
});

describe('tray menu', () => {
  const actions = (): TrayActions => ({
    newProject: vi.fn(),
    openProject: vi.fn(),
    openRecent: vi.fn(),
    showAll: vi.fn(),
    toggleMcp: vi.fn(),
    copyMcpConfig: vi.fn(),
    openSettings: vi.fn(),
    quit: vi.fn(),
  });
  const state = (over: Partial<TrayState> = {}): TrayState => ({
    recentProjects: [],
    windowCount: 1,
    mcp: { enabled: false, running: false, port: 47615, error: null },
    ...over,
  });

  it('has the documented items in order', () => {
    const labels = buildTrayMenu(state(), actions())
      .filter((i) => i.type !== 'separator')
      .map((i) => i.label);
    expect(labels).toEqual([
      'New Project…',
      'Open Project…',
      'Recent Projects',
      'Show All Windows',
      'MCP server: off',
      'Enable MCP server',
      'Copy MCP connection config',
      'Settings…',
      'Quit Flow Control',
    ]);
  });

  it('lists recent projects and wires clicks', () => {
    const a = actions();
    const menu = buildTrayMenu(state({ recentProjects: ['/x/alpha.flow', '/y/beta.flow'] }), a);
    const recent = menu.find((i) => i.label === 'Recent Projects')!.submenu!;
    expect(recent.map((r) => r.label?.split('  ')[0])).toEqual(['alpha', 'beta']);
    recent[1].click!();
    expect(a.openRecent).toHaveBeenCalledWith('/y/beta.flow');
    menu.find((i) => i.label === 'Quit Flow Control')!.click!();
    expect(a.quit).toHaveBeenCalled();
  });

  it('shows a disabled placeholder when there are no recent projects', () => {
    const recent = buildTrayMenu(state(), actions()).find((i) => i.label === 'Recent Projects')!.submenu!;
    expect(recent).toEqual([{ label: 'No recent projects', enabled: false }]);
  });

  it('reflects MCP state', () => {
    const running = buildTrayMenu(state({ mcp: { enabled: true, running: true, port: 5000, error: null } }), actions());
    expect(running.find((i) => i.type === 'checkbox')!.checked).toBe(true);
    expect(running.find((i) => i.label === 'Copy MCP connection config')!.enabled).toBe(true);
    expect(mcpStatusLabel({ enabled: true, running: true, port: 5000, error: null })).toBe('MCP server: running on port 5000');
    expect(mcpStatusLabel({ enabled: true, running: false, port: 5000, error: 'Port 5000 is already in use.' })).toMatch(/error/);
    expect(buildTrayMenu(state({ windowCount: 0 }), actions()).find((i) => i.label === 'Show All Windows')!.enabled).toBe(false);
  });

  it('detects tray support per desktop', () => {
    expect(isTraySupported('win32', {})).toBe(true);
    expect(isTraySupported('linux', { XDG_CURRENT_DESKTOP: 'KDE' })).toBe(true);
    expect(isTraySupported('linux', { XDG_CURRENT_DESKTOP: 'ubuntu:GNOME' })).toBe(true);
    expect(isTraySupported('linux', { XDG_CURRENT_DESKTOP: 'GNOME' })).toBe(false);
    expect(isTraySupported('linux', {})).toBe(false);
  });

  it('only keeps running in the tray when a tray exists', () => {
    expect(keepRunningInTray(null, true, true)).toBe(true);
    expect(keepRunningInTray(false, true, true)).toBe(false);
    expect(keepRunningInTray(true, true, false)).toBe(false);
    expect(keepRunningInTray(true, false, true)).toBe(false);
  });
});

describe('security', () => {
  const prod = { devUrl: null, rendererFileUrl: 'file:///C:/app/resources/app.asar/out/renderer/index.html' };
  const dev = { devUrl: 'http://localhost:5173', rendererFileUrl: prod.rendererFileUrl };

  it('accepts only the app page', () => {
    expect(isAppUrl('file:///C:/app/resources/app.asar/out/renderer/index.html#/x', prod)).toBe(true);
    expect(isAppUrl('file:///c:/APP/resources/app.asar/out/renderer/index.html?view=picker', prod)).toBe(true);
    expect(isAppUrl('file:///C:/Users/me/evil.html', prod)).toBe(false);
    expect(isAppUrl('https://example.com/', prod)).toBe(false);
    expect(isAppUrl('http://localhost:5173/?view=picker', dev)).toBe(true);
    expect(isAppUrl('http://localhost:5174/', dev)).toBe(false);
    expect(isAppUrl('not a url', dev)).toBe(false);
  });

  it('trusts only top-level app frames', () => {
    const url = 'file:///C:/app/resources/app.asar/out/renderer/index.html';
    expect(isTrustedSender({ url, parent: null }, prod)).toBe(true);
    expect(isTrustedSender({ url, parent: {} }, prod)).toBe(false);
    expect(isTrustedSender(null, prod)).toBe(false);
    expect(isTrustedSender({ url: 'https://evil.test', parent: null }, prod)).toBe(false);
  });

  it('builds a strict production CSP', () => {
    const csp = contentSecurityPolicy(null);
    expect(csp).toContain("default-src 'self'");
    expect(csp).toContain("script-src 'self';");
    expect(csp).not.toContain('unsafe-eval');
    expect(csp).toContain("object-src 'none'");
    expect(contentSecurityPolicy('http://localhost:5173')).toContain('ws://localhost:5173');
  });
});
