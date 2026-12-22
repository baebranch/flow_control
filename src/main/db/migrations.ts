// Schema migrations keyed by PRAGMA user_version. Append new entries; never edit old ones.
import type { Database } from './database';

export const MIGRATIONS: readonly string[] = [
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
];

export const SCHEMA_VERSION = MIGRATIONS.length;

/** Applies pending migrations. Returns the version before and after. */
export function migrate(db: Database, migrations: readonly string[] = MIGRATIONS): { from: number; to: number } {
  const from = Number(db.pragma('user_version'));
  if (from > migrations.length) {
    throw new Error(`Project file schema version ${from} is newer than this app supports (${migrations.length}). Update Flow Control.`);
  }
  for (let v = from; v < migrations.length; v++) {
    db.transaction(() => {
      db.exec(migrations[v]);
      db.exec(`PRAGMA user_version = ${v + 1}`);
    });
  }
  return { from, to: migrations.length };
}
