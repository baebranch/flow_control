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

  it('upgrades a version 2 project: node types become kinds, templates and sections; handles become sides', () => {
    const db = openDb();
    migrate(db, MIGRATIONS.slice(0, 2));
    expect(db.pragma('user_version')).toBe(2);
    const ts = '2024-01-01T00:00:00.000Z';
    db.run(`INSERT INTO flows (id, parent_node_id, name, description, viewport, is_root, created_at, updated_at) VALUES ('root', NULL, 'Root', '', NULL, 1, ?, ?)`, ts, ts);
    const node = (id: string, type: string, data: object) =>
      db.run(`INSERT INTO nodes (id, flow_id, parent_id, type, x, y, width, height, data, created_at, updated_at) VALUES (?, 'root', NULL, ?, 0, 0, NULL, NULL, ?, ?, ?)`, id, type, JSON.stringify(data), ts, ts);
    node('card', 'card', { title: 'C', body: 'cb' });
    node('plain', 'default', { label: 'plain label' });
    node('src', 'source', { title: 'S', body: 'sb' });
    node('sub', 'subflow', { title: 'Sub', body: '', flowId: 'child' });
    node('in', 'input', { label: 'in label' });
    node('out', 'output', { label: 'out label' });
    const edge = (id: string, source: string, target: string, sh: string | null, th: string | null) =>
      db.run(`INSERT INTO edges (id, flow_id, source, target, source_handle, target_handle, type, label, data, created_at, updated_at) VALUES (?, 'root', ?, ?, ?, ?, 'default', NULL, '{}', ?, ?)`, id, source, target, sh, th, ts, ts);
    edge('e1', 'card', 'plain', 'b', 'a'); // bottom -> top
    edge('e2', 'src', 'card', 'c', 'e'); // source bottom -> card left
    edge('e3', 'in', 'out', 'a', 'c'); // input bottom -> output bottom
    edge('e4', 'card', 'sub', 'c', 'h'); // card top -> subflow right
    edge('e5', 'plain', 'sub', null, null);
    db.run(`INSERT INTO activity (ts, actor, op, changes) VALUES (?, 'user', 'create_node', '[]')`, ts);

    expect(migrate(db)).toEqual({ from: 2, to: SCHEMA_VERSION });

    const shape = (id: string) => {
      const row = db.get<{ type: string; kind: string; template: string; sections: string; data: string }>('SELECT type, kind, template, sections, data FROM nodes WHERE id = ?', id)!;
      return { type: row.type, kind: row.kind, template: row.template, sections: JSON.parse(row.sections) as object, data: JSON.parse(row.data) as object };
    };
    expect(shape('card')).toEqual({ type: 'card', kind: 'process', template: 'card', sections: { header: true, body: true, subflow: false }, data: { title: 'C', body: 'cb' } });
    expect(shape('plain')).toEqual({ type: 'compact', kind: 'process', template: 'compact', sections: { header: false, body: true, subflow: false }, data: { body: 'plain label' } });
    expect(shape('src')).toMatchObject({ kind: 'start', template: 'card' });
    expect(shape('sub')).toEqual({ type: 'card', kind: 'process', template: 'card', sections: { header: true, body: true, subflow: true }, data: { title: 'Sub', body: '', flowId: 'child' } });
    expect(shape('in')).toMatchObject({ kind: 'input', template: 'compact', data: { body: 'in label' } });
    expect(shape('out')).toMatchObject({ kind: 'output', template: 'compact', data: { body: 'out label' } });

    const handles = (id: string) => db.get<{ source_handle: string; target_handle: string }>('SELECT source_handle, target_handle FROM edges WHERE id = ?', id)!;
    expect(handles('e1')).toEqual({ source_handle: 'b', target_handle: 't' });
    expect(handles('e2')).toEqual({ source_handle: 'b', target_handle: 'l' });
    expect(handles('e3')).toEqual({ source_handle: 'b', target_handle: 'b' });
    expect(handles('e4')).toEqual({ source_handle: 't', target_handle: 'r' });
    expect(handles('e5')).toEqual({ source_handle: 'b', target_handle: 't' });
    // Undo history holds the old row shape, so it is cleared.
    expect(db.get('SELECT 1 FROM activity')).toBeUndefined();
  });

  it('opens files in WAL mode with foreign keys on', () => {
    const db = openDb();
    expect(db.pragma('journal_mode')).toBe('wal');
    expect(db.pragma('foreign_keys')).toBe(1);
  });
});
