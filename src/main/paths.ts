// Resolves where user data lives. Pure functions so they can be tested without Electron.
import path from 'node:path';

export interface PathInputs {
  /** Electron's app.getPath('userData'). */
  userData: string;
  isPackaged: boolean;
  env: NodeJS.ProcessEnv;
}

export interface DataPaths {
  dataDir: string;
  settingsFile: string;
  projectsDir: string;
  logsDir: string;
}

export const DATA_DIR_ENV = 'FLOW_CONTROL_DATA_DIR';

/**
 * Packaged builds use userData as-is (%APPDATA%\Flow Control, ~/.config/Flow Control).
 * Unpackaged (dev) builds append "-dev". FLOW_CONTROL_DATA_DIR overrides both.
 */
export function resolveDataDir({ userData, isPackaged, env }: PathInputs): string {
  const override = env[DATA_DIR_ENV]?.trim();
  if (override) return path.resolve(override);
  return isPackaged ? userData : `${userData}-dev`;
}

export function resolveDataPaths(inputs: PathInputs): DataPaths {
  const dataDir = resolveDataDir(inputs);
  return {
    dataDir,
    settingsFile: path.join(dataDir, 'settings.json'),
    projectsDir: path.join(dataDir, 'projects'),
    logsDir: path.join(dataDir, 'logs'),
  };
}

export const PROJECT_EXTENSION = '.flow';

/** File name for a new project in the library, unique within existingNames. */
export function projectFileName(name: string, existingNames: ReadonlySet<string>): string {
  const base =
    name
      .normalize('NFKD')
      .replace(/[/\\:]/g, ' ')
      .replace(/[^\w\s-]/g, '')
      .trim()
      .replace(/[\s_]+/g, '-')
      .replace(/-+/g, '-')
      .toLowerCase()
      .slice(0, 60) || 'project';
  let candidate = `${base}${PROJECT_EXTENSION}`;
  for (let i = 2; existingNames.has(candidate.toLowerCase()); i++) candidate = `${base}-${i}${PROJECT_EXTENSION}`;
  return candidate;
}

/** .flow file paths in a command line (second-instance argv or first launch). */
export function extractFlowPaths(argv: readonly string[], cwd: string): string[] {
  return argv
    .filter((arg) => !arg.startsWith('-') && arg.toLowerCase().endsWith(PROJECT_EXTENSION))
    .map((arg) => path.resolve(cwd, arg));
}
