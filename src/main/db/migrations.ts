// Schema migrations keyed by PRAGMA user_version. Append new entries; never edit old ones.
import type { Database } from './database';
import { DEFAULT_SOURCE_HANDLE, DEFAULT_TARGET_HANDLE, fromLegacyType, isLegacyNodeType, legacyHandleSide } from '../../shared/registry';

/** SQL text, or a function for steps that need to rewrite data. */
export type Migration = string | ((db: Database) => void);

export const MIGRATIONS: readonly Migration[] = [
  // 1: initial schema
  `
  CREATE TABLE meta (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );

  CREATE TABLE flows (
    id             TEXT PRIMARY KEY,
    parent_node_id TEXT NULL REFERENCES nodes(id) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED,
    name           TEXT NOT NULL,
    description    TEXT NOT NULL DEFAULT '',
    viewport       TEXT NULL,
    is_root        INTEGER NOT NULL DEFAULT 0,
    created_at     TEXT NOT NULL,
    updated_at     TEXT NOT NULL
  );
  CREATE UNIQUE INDEX flows_one_root ON flows(is_root) WHERE is_root = 1;
  CREATE UNIQUE INDEX flows_parent_node ON flows(parent_node_id) WHERE parent_node_id IS NOT NULL;

  CREATE TABLE nodes (
    id         TEXT PRIMARY KEY,
    flow_id    TEXT NOT NULL REFERENCES flows(id) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED,
    parent_id  TEXT NULL REFERENCES nodes(id) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED,
    type       TEXT NOT NULL,
    x          REAL NOT NULL,
    y          REAL NOT NULL,
    width      REAL NULL,
    height     REAL NULL,
    data       TEXT NOT NULL DEFAULT '{}',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX nodes_flow ON nodes(flow_id);
  CREATE INDEX nodes_parent ON nodes(parent_id);

  CREATE TABLE edges (
    id            TEXT PRIMARY KEY,
    flow_id       TEXT NOT NULL REFERENCES flows(id) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED,
    source        TEXT NOT NULL REFERENCES nodes(id) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED,
    target        TEXT NOT NULL REFERENCES nodes(id) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED,
    source_handle TEXT NULL,
    target_handle TEXT NULL,
    type          TEXT NOT NULL DEFAULT 'default',
    label         TEXT NULL,
    data          TEXT NOT NULL DEFAULT '{}',
    created_at    TEXT NOT NULL,
    updated_at    TEXT NOT NULL
  );
  CREATE INDEX edges_flow ON edges(flow_id);
  CREATE INDEX edges_source ON edges(source);
  CREATE INDEX edges_target ON edges(target);

  CREATE TABLE activity (
    id      INTEGER PRIMARY KEY AUTOINCREMENT,
    ts      TEXT NOT NULL,
    actor   TEXT NOT NULL CHECK (actor IN ('user', 'ai', 'connector')),
    op      TEXT NOT NULL,
    changes TEXT NOT NULL,
    undone  INTEGER NOT NULL DEFAULT 0
  );
  `,
  // 2: edge arrowheads. Nullable on purpose: undo entries recorded before this migration hold rows
  // without the column, and replaying them writes NULL. NULL reads as 'none', which is how those edges looked.
  `
  ALTER TABLE edges ADD COLUMN direction TEXT NULL;
  `,
  // 3: node kinds, templates and sections replace node types. Also one handle per side (t, r, b, l).
  // The new columns are nullable for the same reason as above. nodes.type stays (it is NOT NULL) and now holds the template.
  (db) => {
    db.exec(`
      ALTER TABLE nodes ADD COLUMN kind TEXT NULL;
      ALTER TABLE nodes ADD COLUMN template TEXT NULL;
      ALTER TABLE nodes ADD COLUMN sections TEXT NULL;
    `);
    migrateNodeShapes(db);
  },
  // 4: links to other project files. A node with a row here shows the root flow of that file as its subflow.
  // id is the owner node's id (so the activity log, which keys rows by id, can undo link changes).
  // path is relative to this file when it can be; absolute_path is the fallback when the file moves with its folder.
  `
  CREATE TABLE links (
    id            TEXT PRIMARY KEY REFERENCES nodes(id) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED,
    path          TEXT NOT NULL,
    absolute_path TEXT NOT NULL
  );
  `,
  // 5: files imported (copied) into a subflow, so the copy can be refreshed from the file.
  // id is the prefix of every imported row's id: "<node id>.<source project id>". A file imported twice into the
  // same subflow is one import; two different files never share a prefix.
  `
  CREATE TABLE imports (
    id            TEXT PRIMARY KEY,
    node_id       TEXT NOT NULL REFERENCES nodes(id) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED,
    path          TEXT NOT NULL,
    absolute_path TEXT NOT NULL
  );
  CREATE INDEX imports_node ON imports(node_id);
  `,
];

export const SCHEMA_VERSION = MIGRATIONS.length;

/** Rewrites every node from its old type to a kind, template and sections, and every edge handle to a side. */
function migrateNodeShapes(db: Database): void {
  const nodes = db.all<{ id: string; type: string; data: string }>('SELECT id, type, data FROM nodes');
  const typeById = new Map<string, string>();
  for (const node of nodes) {
    const legacy = isLegacyNodeType(node.type) ? node.type : 'card';
    typeById.set(node.id, legacy);
    let data: Record<string, unknown> = {};
    try {
      const parsed: unknown = JSON.parse(node.data);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) data = parsed as Record<string, unknown>;
    } catch {
      // keep empty data for an unreadable row
    }
    const shape = fromLegacyType(legacy, data);
    db.run(
      'UPDATE nodes SET type = ?, kind = ?, template = ?, sections = ?, data = ? WHERE id = ?',
      shape.template,
      shape.kind,
      shape.template,
      JSON.stringify(shape.sections),
      JSON.stringify(shape.data),
      node.id,
    );
  }
  const edges = db.all<{ id: string; source: string; target: string; source_handle: string | null; target_handle: string | null }>(
    'SELECT id, source, target, source_handle, target_handle FROM edges',
  );
  for (const edge of edges) {
    const from = legacyHandleSide(typeById.get(edge.source) ?? 'card', edge.source_handle, 'source') ?? DEFAULT_SOURCE_HANDLE;
    const to = legacyHandleSide(typeById.get(edge.target) ?? 'card', edge.target_handle, 'target') ?? DEFAULT_TARGET_HANDLE;
    db.run('UPDATE edges SET source_handle = ?, target_handle = ? WHERE id = ?', from, to, edge.id);
  }
  // Undo entries hold rows in the old shape, so they cannot be replayed.
  db.exec('DELETE FROM activity');
}

/** Applies pending migrations. Returns the version before and after. */
export function migrate(db: Database, migrations: readonly Migration[] = MIGRATIONS): { from: number; to: number } {
  const from = Number(db.pragma('user_version'));
  if (from > migrations.length) {
    throw new Error(`Project file schema version ${from} is newer than this app supports (${migrations.length}). Update Flow Control.`);
  }
  for (let v = from; v < migrations.length; v++) {
    db.transaction(() => {
      const step = migrations[v];
      if (typeof step === 'string') db.exec(step);
      else step(db);
      db.exec(`PRAGMA user_version = ${v + 1}`);
    });
  }
  return { from, to: migrations.length };
}
