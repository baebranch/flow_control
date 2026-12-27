// Reads an outline spec folder: outline.config.yaml plus one groups/<name>.yaml per group.
import fs from 'node:fs';
import path from 'node:path';
import { parse } from 'yaml';
import { configSchema, groupFileSchema, type Group, type Spec } from './model.ts';

export const CONFIG_FILE = 'outline.config.yaml';
export const GROUPS_DIR = 'groups';

/** The spec is invalid. Every problem is listed so they can be fixed in one pass. */
export class SpecError extends Error {
  readonly problems: string[];
  constructor(problems: string[]) {
    super(`The outline spec has ${problems.length} problem${problems.length === 1 ? '' : 's'}:\n${problems.map((p) => `  - ${p}`).join('\n')}`);
    this.name = 'SpecError';
    this.problems = problems;
  }
}

function readYaml(file: string): unknown {
  try {
    return parse(fs.readFileSync(file, 'utf8'));
  } catch (err) {
    throw new SpecError([`${file}: ${err instanceof Error ? err.message : String(err)}`]);
  }
}

function issues(file: string, error: { issues: { path: PropertyKey[]; message: string }[] }): string[] {
  return error.issues.map((i) => `${file}: ${i.path.length ? i.path.map(String).join('.') : '(file)'}: ${i.message}`);
}

export function loadSpec(dir: string): Spec {
  const specDir = path.resolve(dir);
  const configFile = path.join(specDir, CONFIG_FILE);
  const config = configSchema.safeParse(readYaml(configFile));
  if (!config.success) throw new SpecError(issues(CONFIG_FILE, config.error));

  const groupsDir = path.join(specDir, GROUPS_DIR);
  if (!fs.existsSync(groupsDir)) throw new SpecError([`${GROUPS_DIR}/ does not exist next to ${CONFIG_FILE}`]);
  const files = fs
    .readdirSync(groupsDir)
    .filter((f) => f.endsWith('.yaml'))
    .sort();
  if (files.length === 0) throw new SpecError([`${GROUPS_DIR}/ has no .yaml files`]);

  const problems: string[] = [];
  const loaded: { file: string; group: Group }[] = [];
  for (const file of files) {
    const result = groupFileSchema.safeParse(readYaml(path.join(groupsDir, file)));
    if (result.success) loaded.push({ file, group: result.data.group });
    else problems.push(...issues(`${GROUPS_DIR}/${file}`, result.error));
  }
  if (problems.length) throw new SpecError(problems);

  // Fixed order: the "order" number, then the file name.
  loaded.sort((a, b) => a.group.order - b.group.order || (a.file < b.file ? -1 : a.file > b.file ? 1 : 0));
  return { dir: specDir, config: config.data, groups: loaded.map((l) => l.group) };
}
