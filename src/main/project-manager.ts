// Open project sessions: one SQLite file + FlowService per project.
import fs from 'node:fs';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { randomUUID } from 'node:crypto';
import { Database } from './db/database';
import { SCHEMA_VERSION } from './db/migrations';
import { FlowError, type FlowService } from './service/flow-service';
import { LinkedFlowService, type LinkHost } from './service/linked-flow-service';
import { projectFileName, PROJECT_EXTENSION } from './paths';
import { createProjectSchema, type CreateProjectInput } from '../shared/schemas';
import type { ChangeEvent, ProjectInfo } from '../shared/types';

export interface ProjectSession {
  id: string;
  filePath: string;
  db: Database;
  service: FlowService;
  /** True while the file is open only because other projects link to it (no window of its own). */
  hidden: boolean;
  /** Canonical paths of the open projects that link to this file. */
  linkedBy: Set<string>;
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

/** Re-reads the files a project imports. A problem there must not stop the project from opening. */
function refreshImports(session: ProjectSession): void {
  try {
    const { errors } = session.service.refreshImports('connector');
    for (const e of errors) console.warn(`Import into node ${e.nodeId} (${e.path}) was not refreshed: ${e.error}`);
  } catch (err) {
    console.warn(`Imports of ${session.filePath} were not refreshed:`, err);
  }
}

export class ProjectManager implements LinkHost {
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

  /** Projects the user has open. Files that are open only because another project links to them are not listed. */
  list(): ProjectSession[] {
    return [...this.sessions.values()].filter((s) => !s.hidden);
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
    return [...this.sessions.values()].find((s) => canonical(s.filePath) === key);
  }

  /** Opens a .flow file, or returns the existing session if it is already open. */
  open(filePath: string): ProjectSession {
    const existing = this.findByPath(filePath);
    if (existing) {
      if (existing.hidden) {
        existing.hidden = false; // a file that was open only as a link target now has a window
        refreshImports(existing);
      }
      return existing;
    }
    return this.openFile(filePath, false);
  }

  private openFile(filePath: string, hidden: boolean, refresh = true): ProjectSession {
    const resolved = path.resolve(filePath);
    if (!fs.existsSync(resolved)) throw new FlowError(`File not found: ${resolved}`);
    const db = new Database(resolved);
    let session: ProjectSession;
    try {
      backupBeforeMigration(db, resolved);
      session = this.register(resolved, db, new LinkedFlowService(db, this), hidden);
    } catch (err) {
      db.close();
      throw err;
    }
    // Imported files may have changed since the project was last open.
    if (refresh) refreshImports(session);
    return session;
  }

  // ----- links (LinkHost) -----

  /** Opens a linked file for `owner` (a file path). The file stays open while any project links to it. */
  acquire(filePath: string, owner: string): FlowService {
    const session = this.sessionFor(filePath);
    session.linkedBy.add(canonical(owner));
    return session.service;
  }

  private sessionFor(filePath: string, refresh = true): ProjectSession {
    const existing = this.findByPath(filePath);
    if (existing) return existing;
    try {
      return this.openFile(filePath, true, refresh);
    } catch (err) {
      if (err instanceof FlowError) throw err;
      throw new FlowError(`Cannot open ${path.resolve(filePath)}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  /** Runs fn on a file and closes it again if it was opened only for this. Its own imports are not refreshed (not written). */
  read<T>(filePath: string, fn: (service: FlowService) => T): T {
    const before = this.findByPath(filePath);
    const session = this.sessionFor(filePath, false);
    try {
      return fn(session.service);
    } finally {
      if (!before && session.hidden && session.linkedBy.size === 0) this.close(session.id);
    }
  }

  /** True if `target` is `owner`, or links to it directly or through other files. */
  wouldCycle(owner: string, target: string): boolean {
    const goal = canonical(owner);
    const seen = new Set<string>();
    const queue = [target];
    const openedHere: ProjectSession[] = [];
    try {
      while (queue.length > 0) {
        const file = queue.shift()!;
        const key = canonical(file);
        if (key === goal) return true;
        if (seen.has(key)) continue;
        seen.add(key);
        try {
          const before = this.findByPath(file);
          // Only reading its links and imports: do not refresh (write to) a file nobody opened.
          const session = this.sessionFor(file, false);
          if (!before) openedHere.push(session);
          queue.push(...session.service.linkTargets());
        } catch {
          // a file that cannot be opened links to nothing we can follow
        }
      }
      return false;
    } finally {
      // Files opened only to look at their links are closed again unless something now needs them.
      for (const session of openedHere) if (session.hidden && session.linkedBy.size === 0) this.close(session.id);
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
      return this.register(file, db, LinkedFlowService.createInitialized(db, this, value), false);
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
      const service = new LinkedFlowService(db, this);
      service.rebaseLinks(); // relative link paths were relative to the old folder
      return this.register(file, db, service, false);
    } catch (err) {
      db.close();
      throw err;
    }
  }

  /**
   * Closes a project's window state. The file stays open (hidden) while other open projects still link to it,
   * and is closed for real once nothing needs it.
   */
  close(projectId: string): void {
    const session = this.sessions.get(projectId);
    if (!session) return;
    if (session.linkedBy.size > 0) {
      session.hidden = true;
      this.emitter.emit('closed', projectId);
      return;
    }
    this.sessions.delete(projectId);
    session.service.dispose();
    session.db.close();
    // This project no longer holds the files it linked to.
    const key = canonical(session.filePath);
    for (const other of [...this.sessions.values()]) {
      if (other.linkedBy.delete(key) && other.hidden && other.linkedBy.size === 0) this.close(other.id);
    }
    this.emitter.emit('closed', projectId);
  }

  closeAll(): void {
    for (const session of [...this.sessions.values()]) session.hidden = true;
    for (const id of [...this.sessions.keys()]) this.close(id);
    // Links that loop would keep each other open; at shutdown nothing needs to stay.
    for (const session of [...this.sessions.values()]) {
      session.linkedBy.clear();
      this.close(session.id);
    }
  }

  private register(filePath: string, db: Database, service: FlowService, hidden: boolean): ProjectSession {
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
      hidden,
      linkedBy: new Set(),
      info: () => ({ ...service.getMeta(), filePath }),
    };
    this.sessions.set(meta.id, session);
    return session;
  }
}
