// Open project sessions: one SQLite file + FlowService per project.
import fs from 'node:fs';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { randomUUID } from 'node:crypto';
import { Database } from './db/database';
import { SCHEMA_VERSION } from './db/migrations';
import { FlowError, FlowService } from './service/flow-service';
import { projectFileName, PROJECT_EXTENSION } from './paths';
import { createProjectSchema, type CreateProjectInput } from '../shared/schemas';
import type { ChangeEvent, ProjectInfo } from '../shared/types';

export interface ProjectSession {
  id: string;
  filePath: string;
  db: Database;
  service: FlowService;
  info(): ProjectInfo;
}

function canonical(filePath: string): string {
  let resolved = path.resolve(filePath);
  try {
    resolved = fs.realpathSync.native(resolved);
  } catch {
    // file may not exist yet
  }
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

/** Before an older project is upgraded, keeps a copy of it next to the file (name.flow.v2.bak). Never overwrites a copy. */
function backupBeforeMigration(db: Database, filePath: string): void {
  const version = Number(db.pragma('user_version'));
  if (version < 1 || version >= SCHEMA_VERSION) return;
  const backup = `${filePath}.v${version}.bak`;
  if (!fs.existsSync(backup)) db.copyTo(backup);
}

export class ProjectManager {
  private readonly sessions = new Map<string, ProjectSession>();
  private readonly emitter = new EventEmitter();

  constructor(private readonly projectsDir: string) {}

  /** Change events from every open project. */
  onChange(listener: (event: ChangeEvent) => void): () => void {
    this.emitter.on('change', listener);
    return () => this.emitter.off('change', listener);
  }

  onClosed(listener: (projectId: string) => void): () => void {
    this.emitter.on('closed', listener);
    return () => this.emitter.off('closed', listener);
  }

  list(): ProjectSession[] {
    return [...this.sessions.values()];
  }

  get(projectId: string): ProjectSession | undefined {
    return this.sessions.get(projectId);
  }

  require(projectId: string): ProjectSession {
    const session = this.sessions.get(projectId);
    if (!session) throw new FlowError(`Project ${projectId} is not open.`);
    return session;
  }

  findByPath(filePath: string): ProjectSession | undefined {
    const key = canonical(filePath);
    return this.list().find((s) => canonical(s.filePath) === key);
  }

  /** Opens a .flow file, or returns the existing session if it is already open. */
  open(filePath: string): ProjectSession {
    const existing = this.findByPath(filePath);
    if (existing) return existing;
    const resolved = path.resolve(filePath);
    if (!fs.existsSync(resolved)) throw new FlowError(`File not found: ${resolved}`);
    const db = new Database(resolved);
    try {
      backupBeforeMigration(db, resolved);
      return this.register(resolved, db, new FlowService(db));
    } catch (err) {
      db.close();
      throw err;
    }
  }

  /** Creates a project. Without targetPath it goes into the project library. */
  create(input: CreateProjectInput, targetPath?: string): ProjectSession {
    const value = createProjectSchema.parse(input);
    let file: string;
    if (targetPath) {
      file = path.resolve(targetPath.toLowerCase().endsWith(PROJECT_EXTENSION) ? targetPath : `${targetPath}${PROJECT_EXTENSION}`);
      if (this.findByPath(file)) throw new FlowError('That file is open in another window.');
      if (fs.existsSync(file)) fs.rmSync(file); // the save dialog already confirmed overwrite
      for (const suffix of ['-wal', '-shm']) fs.rmSync(`${file}${suffix}`, { force: true });
    } else {
      fs.mkdirSync(this.projectsDir, { recursive: true });
      const existing = new Set(fs.readdirSync(this.projectsDir).map((n) => n.toLowerCase()));
      file = path.join(this.projectsDir, projectFileName(value.name, existing));
    }
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const db = new Database(file);
    try {
      return this.register(file, db, FlowService.initialize(db, value));
    } catch (err) {
      db.close();
      fs.rmSync(file, { force: true });
      throw err;
    }
  }

  /** Copies an open project to a new file and opens the copy. The original stays open until its window switches. */
  saveAs(projectId: string, targetPath: string): ProjectSession {
    const session = this.require(projectId);
    const file = path.resolve(targetPath.toLowerCase().endsWith(PROJECT_EXTENSION) ? targetPath : `${targetPath}${PROJECT_EXTENSION}`);
    if (canonical(file) === canonical(session.filePath)) return session;
    if (this.findByPath(file)) throw new FlowError('That file is open in another window.');
    fs.rmSync(file, { force: true });
    session.db.copyTo(file);
    // The copy has the same project id; give it a new one so both can be open.
    const db = new Database(file);
    try {
      db.run(`UPDATE meta SET value = ? WHERE key = 'id'`, randomUUID());
      return this.register(file, db, new FlowService(db));
    } catch (err) {
      db.close();
      throw err;
    }
  }

  close(projectId: string): void {
    const session = this.sessions.get(projectId);
    if (!session) return;
    this.sessions.delete(projectId);
    session.db.close();
    this.emitter.emit('closed', projectId);
  }

  closeAll(): void {
    for (const id of [...this.sessions.keys()]) this.close(id);
  }

  private register(filePath: string, db: Database, service: FlowService): ProjectSession {
    const meta = service.getMeta();
    if (this.sessions.has(meta.id)) {
      throw new FlowError('A copy of this project with the same id is already open. Close it first.');
    }
    service.onChange((event) => this.emitter.emit('change', event));
    const session: ProjectSession = {
      id: meta.id,
      filePath,
      db,
      service,
      info: () => ({ ...service.getMeta(), filePath }),
    };
    this.sessions.set(meta.id, session);
    return session;
  }
}
