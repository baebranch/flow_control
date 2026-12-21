import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { extractFlowPaths, projectFileName, resolveDataDir, resolveDataPaths } from '../../src/main/paths';
import { addRecent, defaultSettings, DEFAULT_MCP_PORT, loadSettings, MAX_RECENT, removeRecent, saveSettings, SettingsStore } from '../../src/main/settings';
import { tempDir } from './helpers';

describe('paths', () => {
  const userData = path.resolve('/users/me/AppData/Roaming/Flow Control');

  it('uses userData when packaged and userData-dev otherwise', () => {
    expect(resolveDataDir({ userData, isPackaged: true, env: {} })).toBe(userData);
    expect(resolveDataDir({ userData, isPackaged: false, env: {} })).toBe(`${userData}-dev`);
  });

  it('FLOW_CONTROL_DATA_DIR overrides both', () => {
    const custom = path.resolve('/tmp/custom');
    expect(resolveDataDir({ userData, isPackaged: true, env: { FLOW_CONTROL_DATA_DIR: custom } })).toBe(custom);
    expect(resolveDataDir({ userData, isPackaged: false, env: { FLOW_CONTROL_DATA_DIR: '  ' } })).toBe(`${userData}-dev`);
  });

  it('derives settings, projects and logs paths', () => {
    const p = resolveDataPaths({ userData, isPackaged: true, env: {} });
    expect(p.settingsFile).toBe(path.join(userData, 'settings.json'));
    expect(p.projectsDir).toBe(path.join(userData, 'projects'));
    expect(p.logsDir).toBe(path.join(userData, 'logs'));
  });

  it('makes safe, unique project file names', () => {
    expect(projectFileName('My Big/Project: v2!', new Set())).toBe('my-big-project-v2.flow');
    expect(projectFileName('a', new Set(['a.flow', 'a-2.flow']))).toBe('a-3.flow');
    expect(projectFileName('???', new Set())).toBe('project.flow');
    expect(projectFileName('..\\..\\evil', new Set())).toBe('evil.flow');
  });

  it('extracts .flow paths from argv', () => {
    const cwd = path.resolve('/work');
    expect(extractFlowPaths(['app.exe', '--flag', 'a.flow', 'notes.txt', 'C:/x/B.FLOW'], cwd)).toEqual([path.resolve(cwd, 'a.flow'), path.resolve(cwd, 'C:/x/B.FLOW')]);
  });
});

describe('settings', () => {
  it('returns defaults when the file is missing', () => {
    const s = loadSettings(path.join(tempDir(), 'missing.json'));
    expect(s).toEqual(defaultSettings());
    expect(s.mcp).toMatchObject({ enabled: false, authEnabled: false, port: DEFAULT_MCP_PORT, token: null });
    expect(s.keepInTray).toBeNull();
  });

  it('round-trips and fills in new defaults for partial files', () => {
    const file = path.join(tempDir(), 'settings.json');
    fs.writeFileSync(file, JSON.stringify({ recentProjects: ['a.flow'], mcp: { enabled: true } }));
    const s = loadSettings(file);
    expect(s.recentProjects).toEqual(['a.flow']);
    expect(s.mcp).toMatchObject({ enabled: true, port: DEFAULT_MCP_PORT });
    saveSettings(file, { ...s, keepInTray: false });
    expect(loadSettings(file).keepInTray).toBe(false);
  });

  it('falls back to defaults on invalid JSON and keeps a backup', () => {
    const file = path.join(tempDir(), 'settings.json');
    fs.writeFileSync(file, '{not json');
    expect(loadSettings(file)).toEqual(defaultSettings());
    expect(fs.readFileSync(`${file}.bak`, 'utf8')).toBe('{not json');
  });

  it('rejects invalid values instead of loading them', () => {
    const file = path.join(tempDir(), 'settings.json');
    fs.writeFileSync(file, JSON.stringify({ mcp: { port: 80 } }));
    expect(loadSettings(file).mcp.port).toBe(DEFAULT_MCP_PORT);
  });

  it('writes atomically without leaving temp files', () => {
    const dir = tempDir();
    const file = path.join(dir, 'nested', 'settings.json');
    saveSettings(file, defaultSettings());
    expect(fs.readdirSync(path.dirname(file))).toEqual(['settings.json']);
  });

  it.runIf(process.platform !== 'win32')('writes the file with mode 0600', () => {
    const file = path.join(tempDir(), 'settings.json');
    saveSettings(file, defaultSettings());
    expect(fs.statSync(file).mode & 0o777).toBe(0o600);
  });

  it('keeps a de-duplicated, capped recent list', () => {
    let s = defaultSettings();
    for (let i = 0; i < MAX_RECENT + 3; i++) s = addRecent(s, `/p/${i}.flow`);
    s = addRecent(s, '/p/5.flow');
    expect(s.recentProjects).toHaveLength(MAX_RECENT);
    expect(s.recentProjects[0]).toBe('/p/5.flow');
    expect(s.recentProjects.filter((p) => p === '/p/5.flow')).toHaveLength(1);
    expect(removeRecent(s, '/p/5.flow').recentProjects).not.toContain('/p/5.flow');
  });

  it('SettingsStore persists updates and notifies listeners', () => {
    const file = path.join(tempDir(), 'settings.json');
    const store = new SettingsStore(file);
    const seen: boolean[] = [];
    store.onChange((s) => seen.push(s.mcp.enabled));
    store.update((s) => ({ ...s, mcp: { ...s.mcp, enabled: true } }));
    expect(seen).toEqual([true]);
    expect(new SettingsStore(file).get().mcp.enabled).toBe(true);
  });
});
