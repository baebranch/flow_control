// Thin wrapper over node:sqlite so the rest of the code does not depend on the driver.
import { DatabaseSync } from 'node:sqlite';

type Param = string | number | bigint | null | Uint8Array;
type Row = Record<string, unknown>;

export class Database {
  private readonly db: DatabaseSync;
  private depth = 0;

  constructor(readonly filePath: string) {
    this.db = new DatabaseSync(filePath);
    this.db.exec('PRAGMA journal_mode = WAL');
    this.db.exec('PRAGMA foreign_keys = ON');
    this.db.exec('PRAGMA busy_timeout = 5000');
  }

  exec(sql: string): void {
    this.db.exec(sql);
  }

  run(sql: string, ...params: Param[]): { changes: number } {
    const result = this.db.prepare(sql).run(...params);
    return { changes: Number(result.changes) };
  }

  get<T = Row>(sql: string, ...params: Param[]): T | undefined {
    return this.db.prepare(sql).get(...params) as T | undefined;
  }

  all<T = Row>(sql: string, ...params: Param[]): T[] {
    return this.db.prepare(sql).all(...params) as T[];
  }

  pragma<T = unknown>(name: string): T {
    const row = this.db.prepare(`PRAGMA ${name}`).get() as Row | undefined;
    return (row ? Object.values(row)[0] : undefined) as T;
  }

  /** Runs fn in a transaction. Nested calls join the outer transaction. */
  transaction<T>(fn: () => T): T {
    if (this.depth > 0) {
      this.depth++;
      try {
        return fn();
      } finally {
        this.depth--;
      }
    }
    this.db.exec('BEGIN IMMEDIATE');
    this.depth = 1;
    try {
      const result = fn();
      this.db.exec('COMMIT');
      return result;
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    } finally {
      this.depth = 0;
    }
  }

  /** Copies the database to another file (used by "Save as"). */
  copyTo(targetPath: string): void {
    this.db.prepare('VACUUM INTO ?').run(targetPath);
  }

  close(): void {
    if (this.db.isOpen) {
      try {
        this.db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
      } catch {
        // Best effort: the file stays valid without the checkpoint.
      }
      this.db.close();
    }
  }
}
