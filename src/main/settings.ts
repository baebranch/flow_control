// settings.json: JSON (never pickle), validated, defaults filled in, written atomically.
import fs from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { z } from 'zod';

export const DEFAULT_MCP_PORT = 47615;
export const MAX_RECENT = 10;

const boundsSchema = z.object({ x: z.number(), y: z.number(), width: z.number().positive(), height: z.number().positive() });

const windowStateSchema = z.object({
  bounds: boundsSchema.nullable().default(null),
  lastFlowId: z.string().nullable().default(null),
});

export const COLOR_MODES = ['system', 'light', 'dark'] as const;

export const settingsSchema = z.object({
  version: z.literal(1).default(1),
  /** Light or dark UI. "system" follows the OS setting. */
  colorMode: z.enum(COLOR_MODES).default('system'),
  /** null means "use the platform default" (on when the tray is supported). */
  keepInTray: z.boolean().nullable().default(null),
  recentProjects: z.array(z.string()).default([]),
  /** Projects open when the app last quit, restored at startup. */
  openProjects: z.array(z.string()).default([]),
  windows: z.record(z.string(), windowStateSchema).default({}),
  mcp: z
    .object({
      enabled: z.boolean().default(false),
      port: z.number().int().min(1024).max(65535).default(DEFAULT_MCP_PORT),
      authEnabled: z.boolean().default(false),
      token: z.string().nullable().default(null),
      allowedOrigins: z.array(z.string()).default([]),
    })
    .prefault({}),
});

export type Settings = z.infer<typeof settingsSchema>;
export type WindowState = z.infer<typeof windowStateSchema>;

export function defaultSettings(): Settings {
  return settingsSchema.parse({});
}

/** Loads settings. A missing or invalid file yields defaults; an invalid file is kept as .bak. */
export function loadSettings(file: string): Settings {
  let raw: string;
  try {
    raw = fs.readFileSync(file, 'utf8');
  } catch {
    return defaultSettings();
  }
  try {
    return settingsSchema.parse(JSON.parse(raw));
  } catch {
    try {
      fs.copyFileSync(file, `${file}.bak`);
    } catch {
      // ignore
    }
    return defaultSettings();
  }
}

/** Writes to a temp file, then renames over the target. Mode 0600 because the file may hold the MCP token. */
export function saveSettings(file: string, settings: Settings): void {
  const valid = settingsSchema.parse(settings);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(valid, null, 2), { encoding: 'utf8', mode: 0o600 });
  fs.renameSync(tmp, file);
  if (process.platform !== 'win32') fs.chmodSync(file, 0o600);
}

function samePath(a: string, b: string): boolean {
  const norm = (p: string) => (process.platform === 'win32' ? path.resolve(p).toLowerCase() : path.resolve(p));
  return norm(a) === norm(b);
}

export function addRecent(settings: Settings, filePath: string): Settings {
  const recent = [filePath, ...settings.recentProjects.filter((p) => !samePath(p, filePath))].slice(0, MAX_RECENT);
  return { ...settings, recentProjects: recent };
}

export function removeRecent(settings: Settings, filePath: string): Settings {
  return { ...settings, recentProjects: settings.recentProjects.filter((p) => !samePath(p, filePath)) };
}

export function generateToken(): string {
  return randomBytes(32).toString('base64url');
}

/** Small store that keeps settings in memory and persists every change. */
export class SettingsStore {
  private value: Settings;
  private readonly listeners = new Set<(s: Settings) => void>();

  constructor(private readonly file: string) {
    this.value = loadSettings(file);
  }

  get(): Settings {
    return this.value;
  }

  update(fn: (s: Settings) => Settings): Settings {
    this.value = settingsSchema.parse(fn(this.value));
    saveSettings(this.file, this.value);
    for (const l of this.listeners) l(this.value);
    return this.value;
  }

  onChange(listener: (s: Settings) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
}
