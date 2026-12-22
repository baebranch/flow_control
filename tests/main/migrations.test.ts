import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { Database } from '../../src/main/db/database';
import { migrate, MIGRATIONS, SCHEMA_VERSION } from '../../src/main/db/migrations';
import { onCleanup, tempDir } from './helpers';

function openDb(): Database {
  const db = new Database(path.join(tempDir(), 'm.flow'));
  onCleanup(() => db.close());
  return db;
}

describe('migrations', () => {
  it('migrates a new file from user_version 0 to the latest', () => {
    const db = openDb();
    expect(db.pragma('user_version')).toBe(0);
    expect(migrate(db)).toEqual({ from: 0, to: SCHEMA_VERSION });
    expect(db.pragma('user_version')).toBe(SCHEMA_VERSION);
    const tables = db.all<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").map((t) => t.name);
    expect(tables).toEqual(expect.arrayContaining(['activity', 'edges', 'flows', 'meta', 'nodes']));
    expect(tables).not.toContain('node_types');
  });

  it('is idempotent', () => {
    const db = openDb();
    migrate(db);
    expect(migrate(db)).toEqual({ from: SCHEMA_VERSION, to: SCHEMA_VERSION });
  });

  it('applies later migrations in order and rolls back a failing one', () => {
    const db = openDb();
    const extra = [...MIGRATIONS, 'CREATE TABLE extra (id TEXT)', 'CREATE TABLE broken (; nonsense'];
    expect(() => migrate(db, extra)).toThrow();
    expect(db.pragma('user_version')).toBe(MIGRATIONS.length + 1);
    expect(db.get("SELECT name FROM sqlite_master WHERE name = 'extra'")).toBeTruthy();
    expect(db.get("SELECT name FROM sqlite_master WHERE name = 'broken'")).toBeUndefined();
  });

  it('refuses files from a newer app version', () => {
    const db = openDb();
    db.exec(`PRAGMA user_version = ${SCHEMA_VERSION + 5}`);
    expect(() => migrate(db)).toThrow(/newer/);
  });

  it('opens files in WAL mode with foreign keys on', () => {
    const db = openDb();
    expect(db.pragma('journal_mode')).toBe('wal');
    expect(db.pragma('foreign_keys')).toBe(1);
  });
});
