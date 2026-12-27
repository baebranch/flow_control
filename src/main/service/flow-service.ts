// FlowService: the only code that reads or writes a project database.
// The renderer (IPC) and MCP both call this class, so validation, the activity
// log and change events behave the same for user and AI edits.
import { EventEmitter } from 'node:events';
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { Database } from '../db/database';
import { migrate, SCHEMA_VERSION } from '../db/migrations';
import {
  DEFAULT_EDGE_DIRECTION,
  DEFAULT_KIND,
  DEFAULT_SOURCE_HANDLE,
  DEFAULT_TARGET_HANDLE,
  DEFAULT_TEMPLATE,
  HANDLE_IDS,
  defaultKindColors,
  fromLegacyType,
  getNodeKind,
  getNodeTemplate,
  isEdgeDirection,
  isHandleId,
  isLegacyNodeType,
  nodeLabel,
  templateSections,
  type KindColors,
  type NodeSections,
} from '../../shared/registry';
import { mergeLayout } from '../../shared/layout-settings';
import {
  createEdgeSchema,
  createNodeSchema,
  detachImportSchema,
  exportOptionsSchema,
  idListSchema,
  importFlowSchema,
  kindColorsSchema,
  layoutSettingsSchema,
  moveNodesSchema,
  searchSchema,
  updateEdgeSchema,
  updateFlowSchema,
  updateMetaSchema,
  updateNodeSchema,
  viewportSchema,
  type CreateEdgeInput,
  type CreateNodeInput,
  type AttachFileInput,
  type DetachImportInput,
  type ExportOptions,
  type FileSubflowInput,
  type ImportFlowBody,
  type ImportFlowInput,
  type ImportNodeInput,
  type KindColorsInput,
  type LayoutSettingsInput,
  type MoveNodesInput,
  type UpdateEdgeInput,
  type UpdateFlowInput,
  type UpdateMetaInput,
  type UpdateNodeInput,
} from '../../shared/schemas';
import type {
  Actor,
  ChangeEvent,
  EdgeRecord,
  ExportedEdge,
  ExportedFlow,
  ExportedNode,
  ExportResult,
  FlowContents,
  FlowRecord,
  HistoryState,
  ImportCounts,
  ImportSummary,
  LayoutSettings,
  NodeRecord,
  ProjectMeta,
  RefreshSummary,
  SearchHit,
  Viewport,
} from '../../shared/types';

type Table = 'flows' | 'nodes' | 'edges' | 'links' | 'imports';

/** A row of the imports table: a file copied into a node's subflow. id is the prefix of the copied rows' ids. */
export interface ImportRow {
  id: string;
  node_id: string;
  path: string;
  absolute_path: string;
}

/** A row of the links table: the owner node's id and where the linked file is. */
export interface LinkRow {
  id: string;
  path: string;
  absolute_path: string;
}
type Row = Record<string, string | number | null>;

interface RowChange {
  table: Table;
  id: string;
  before: Row | null;
  after: Row | null;
}

interface ActivityRow {
  id: number;
  ts: string;
  actor: Actor;
  op: string;
  changes: string;
  undone: number;
}

export interface ActivityEntry {
  id: number;
  ts: string;
  actor: Actor;
  op: string;
  undone: boolean;
  flowIds: string[];
}

export interface InitializeOptions {
  name: string;
  description?: string;
  /** Project id. Random when omitted. */
  id?: string;
  /** Root flow id. "<id>.root" when id is given, else random. */
  rootFlowId?: string;
}

/** An input or state error that callers should show to the user or AI client. */
export class FlowError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'FlowError';
  }
}

const COLUMNS: Record<Table, readonly string[]> = {
  flows: ['id', 'parent_node_id', 'name', 'description', 'viewport', 'is_root', 'created_at', 'updated_at'],
  nodes: ['id', 'flow_id', 'parent_id', 'type', 'kind', 'template', 'sections', 'x', 'y', 'width', 'height', 'data', 'created_at', 'updated_at'],
  edges: ['id', 'flow_id', 'source', 'target', 'source_handle', 'target_handle', 'type', 'label', 'direction', 'data', 'created_at', 'updated_at'],
  links: ['id', 'path', 'absolute_path'],
  imports: ['id', 'node_id', 'path', 'absolute_path'],
};

/** Ids of one file never contain this: it joins a link's id to the ids inside the linked file. */
export const SCOPE_SEPARATOR = '::';

function assertPlainId(id: string, what: string): void {
  if (id.includes(SCOPE_SEPARATOR)) throw new FlowError(`${what} id "${id}" cannot contain "${SCOPE_SEPARATOR}".`);
}

/** Objects with their keys in sorted order (arrays keep their order), so equal data gives equal JSON. */
function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((key) => [key, sortKeys((value as Record<string, unknown>)[key])]),
    );
  }
  return value;
}

function canonicalJson(value: unknown): string {
  return JSON.stringify(sortKeys(value));
}

function byId<T extends { id: string }>(a: T, b: T): number {
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/** How a link's path is written: relative to the file that holds it, with forward slashes. */
export function storedLinkPath(fromFile: string, target: string): string {
  const relative = path.relative(path.dirname(fromFile), target);
  if (relative === '' || path.isAbsolute(relative)) return target;
  return relative.split(path.sep).join('/');
}

const LINKS_UNAVAILABLE = 'Linking to other files is not available here.';

export interface ImportOptions {
  positions: 'keep' | 'replace';
  prune: boolean;
}

interface ImportStats {
  nodes: ImportCounts;
  edges: ImportCounts;
  flows: { created: number; deleted: number };
}

function emptyStats(): ImportStats {
  return { nodes: { created: 0, updated: 0, deleted: 0, unchanged: 0 }, edges: { created: 0, updated: 0, deleted: 0, unchanged: 0 }, flows: { created: 0, deleted: 0 } };
}

const MAX_ACTIVITY = 2000;

function now(): string {
  return new Date().toISOString();
}

function parseJson<T>(text: unknown, fallback: T): T {
  if (typeof text !== 'string') return fallback;
  try {
    return JSON.parse(text) as T;
  } catch {
    return fallback;
  }
}

function zodMessage(err: unknown): string {
  if (err && typeof err === 'object' && 'issues' in err && Array.isArray((err as { issues: unknown[] }).issues)) {
    return (err as { issues: { path: (string | number)[]; message: string }[] }).issues
      .map((i) => (i.path.length ? `${i.path.join('.')}: ${i.message}` : i.message))
      .join('; ');
  }
  return err instanceof Error ? err.message : String(err);
}

export function parse<T>(schema: { parse: (v: unknown) => T }, value: unknown): T {
  try {
    return schema.parse(value);
  } catch (err) {
    throw new FlowError(`Invalid input: ${zodMessage(err)}`);
  }
}

/** Collects row changes inside one transaction so they can be logged for undo. */
class Recorder {
  readonly changes: RowChange[] = [];
  constructor(private readonly db: Database) {}

  read(table: Table, id: string): Row | null {
    return (this.db.get<Row>(`SELECT * FROM ${table} WHERE id = ?`, id) as Row | undefined) ?? null;
  }

  insert(table: Table, row: Row): void {
    writeRow(this.db, table, row);
    this.changes.push({ table, id: String(row.id), before: null, after: row });
  }

  update(table: Table, id: string, patch: Row): Row {
    const before = this.read(table, id);
    if (!before) throw new FlowError(`${table.slice(0, -1)} ${id} not found`);
    const after = { ...before, ...patch };
    writeRow(this.db, table, after);
    this.changes.push({ table, id, before, after });
    return after;
  }

  delete(table: Table, id: string): void {
    const before = this.read(table, id);
    if (!before) return;
    this.db.run(`DELETE FROM ${table} WHERE id = ?`, id);
    this.changes.push({ table, id, before, after: null });
  }
}

function writeRow(db: Database, table: Table, row: Row): void {
  const cols = COLUMNS[table];
  const placeholders = cols.map(() => '?').join(', ');
  const updates = cols.filter((c) => c !== 'id').map((c) => `${c} = excluded.${c}`).join(', ');
  db.run(
    `INSERT INTO ${table} (${cols.join(', ')}) VALUES (${placeholders}) ON CONFLICT(id) DO UPDATE SET ${updates}`,
    ...cols.map((c) => (row[c] === undefined ? null : row[c])),
  );
}

export class FlowService {
  private readonly emitter = new EventEmitter();

  constructor(protected readonly db: Database) {
    migrate(db);
    if (!this.db.get(`SELECT 1 FROM meta WHERE key = 'id'`)) {
      throw new FlowError('Not a Flow Control project: missing project metadata.');
    }
  }

  /** Creates the metadata and root flow in an empty database. */
  static initialize(db: Database, options: InitializeOptions): FlowService {
    FlowService.writeInitialData(db, options);
    return new FlowService(db);
  }

  /** The database work of initialize, for subclasses that build their own instance. */
  protected static writeInitialData(db: Database, options: InitializeOptions): void {
    migrate(db);
    if (db.get(`SELECT 1 FROM meta WHERE key = 'id'`)) {
      throw new FlowError('Project is already initialized.');
    }
    if (options.id !== undefined) assertPlainId(options.id, 'Project');
    if (options.rootFlowId !== undefined) assertPlainId(options.rootFlowId, 'Flow');
    const projectId = options.id ?? randomUUID();
    const rootFlowId = options.rootFlowId ?? (options.id !== undefined ? `${options.id}.root` : randomUUID());
    const ts = now();
    db.transaction(() => {
      const meta: Record<string, string> = {
        id: projectId,
        name: options.name,
        description: options.description ?? '',
        created_at: ts,
      };
      for (const [key, value] of Object.entries(meta)) {
        db.run('INSERT INTO meta (key, value) VALUES (?, ?)', key, value);
      }
      writeRow(db, 'flows', {
        id: rootFlowId,
        parent_node_id: null,
        name: options.name,
        description: options.description ?? '',
        viewport: null,
        is_root: 1,
        created_at: ts,
        updated_at: ts,
      });
    });
  }

  /** Releases anything the service holds besides its database (event subscriptions of linked files). */
  dispose(): void {
    this.emitter.removeAllListeners();
  }

  // ----- events -------------------------------------------------------------

  onChange(listener: (event: ChangeEvent) => void): () => void {
    this.emitter.on('change', listener);
    return () => this.emitter.off('change', listener);
  }

  // ----- project metadata ---------------------------------------------------

  getMeta(): ProjectMeta {
    const rows = this.db.all<{ key: string; value: string }>('SELECT key, value FROM meta');
    const map = Object.fromEntries(rows.map((r) => [r.key, r.value]));
    return {
      id: map.id,
      name: map.name ?? '',
      description: map.description ?? '',
      createdAt: map.created_at ?? '',
      schemaVersion: SCHEMA_VERSION,
    };
  }

  updateMeta(input: UpdateMetaInput): ProjectMeta {
    const patch = parse(updateMetaSchema, input);
    this.db.transaction(() => {
      for (const [key, value] of Object.entries(patch)) {
        if (value !== undefined) {
          this.db.run('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', key, value);
        }
      }
    });
    return this.getMeta();
  }

  // ----- node kind colours ----------------------------------------------------

  /** Highlight colour for every node kind: the project's overrides on top of the defaults. */
  getKindColors(): KindColors {
    return { ...defaultKindColors(), ...this.kindColorOverrides() };
  }

  /** Saves colour overrides in the project file (not part of undo history). Returns the full set. */
  setKindColors(input: KindColorsInput): KindColors {
    const patch = parse(kindColorsSchema, input);
    const defaults = defaultKindColors();
    const overrides = { ...this.kindColorOverrides() };
    for (const [kind, color] of Object.entries(patch)) {
      // A kind set back to its default colour needs no override.
      if (color.toLowerCase() === defaults[kind].toLowerCase()) delete overrides[kind];
      else overrides[kind] = color.toLowerCase();
    }
    this.db.run('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', 'kind_colors', JSON.stringify(overrides));
    return this.getKindColors();
  }

  private kindColorOverrides(): KindColors {
    const row = this.db.get<{ value: string }>(`SELECT value FROM meta WHERE key = 'kind_colors'`);
    const stored = parseJson<Record<string, unknown>>(row?.value, {});
    const known = defaultKindColors();
    const result: KindColors = {};
    for (const [kind, color] of Object.entries(stored)) {
      if (kind in known && typeof color === 'string' && /^#[0-9a-fA-F]{6}$/.test(color)) result[kind] = color;
    }
    return result;
  }

  // ----- reads --------------------------------------------------------------

  getRootFlow(): FlowRecord {
    const row = this.db.get<Row>(`${FLOW_SELECT} WHERE f.is_root = 1`);
    if (!row) throw new FlowError('Project has no root flow.');
    return toFlow(row);
  }

  listFlows(): FlowRecord[] {
    // rowid breaks ties between rows created in the same millisecond, so the order is always the insertion order.
    return this.db.all<Row>(`${FLOW_SELECT} ORDER BY f.is_root DESC, f.created_at, f.rowid`).map(toFlow);
  }

  getFlowRecord(flowId: string): FlowRecord {
    const row = this.db.get<Row>(`${FLOW_SELECT} WHERE f.id = ?`, flowId);
    if (!row) throw new FlowError(`Flow ${flowId} not found`);
    return toFlow(row);
  }

  getFlow(flowId: string): FlowContents {
    return this.readFlow(flowId);
  }

  /** The flow's content as stored in this file (no link resolution). */
  protected readFlow(flowId: string): FlowContents {
    const flow = this.getFlowRecord(flowId);
    // Parents first, so React Flow sees a parent before its children.
    // rowid breaks ties between rows created in the same millisecond (describe_flow aliases and layout depend on this order).
    const nodes = this.db
      .all<Row>(
        `WITH RECURSIVE tree(id, depth) AS (
           SELECT id, 0 FROM nodes WHERE flow_id = ? AND parent_id IS NULL
           UNION ALL
           SELECT n.id, t.depth + 1 FROM nodes n JOIN tree t ON n.parent_id = t.id
         )
         SELECT n.* FROM nodes n JOIN tree t ON n.id = t.id ORDER BY t.depth, n.created_at, n.rowid`,
        flowId,
      )
      .map(toNode);
    const edges = this.db.all<Row>('SELECT * FROM edges WHERE flow_id = ? ORDER BY created_at, rowid', flowId).map(toEdge);
    return { flow, nodes, edges };
  }

  /** Root-to-flow chain, used for breadcrumbs. */
  getFlowPath(flowId: string): FlowRecord[] {
    const path: FlowRecord[] = [];
    let current: FlowRecord | null = this.getFlowRecord(flowId);
    const seen = new Set<string>();
    while (current && !seen.has(current.id)) {
      seen.add(current.id);
      path.unshift(current);
      current = current.parentFlowId ? this.getFlowRecord(current.parentFlowId) : null;
    }
    return path;
  }

  getNode(nodeId: string): NodeRecord {
    return this.readNode(nodeId);
  }

  /** A node as stored in this file (no link resolution). The service's own code reads nodes through this. */
  protected readNode(nodeId: string): NodeRecord {
    const row = this.db.get<Row>('SELECT * FROM nodes WHERE id = ?', nodeId);
    if (!row) throw new FlowError(`Node ${nodeId} not found`);
    return toNode(row);
  }

  getEdge(edgeId: string): EdgeRecord {
    const row = this.db.get<Row>('SELECT * FROM edges WHERE id = ?', edgeId);
    if (!row) throw new FlowError(`Edge ${edgeId} not found`);
    return toEdge(row);
  }

  search(query: string, limit = 50): SearchHit[] {
    const q = parse(searchSchema, query);
    const pattern = `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
    const rows = this.db.all<Row & { flow_name: string }>(
      `SELECT n.*, f.name AS flow_name FROM nodes n JOIN flows f ON f.id = n.flow_id
       WHERE n.data LIKE ? ESCAPE '\\' ORDER BY n.updated_at DESC LIMIT ?`,
      pattern,
      limit,
    );
    const needle = q.toLowerCase();
    return rows
      .map((row) => {
        const node = toNode(row);
        const text = Object.values(node.data)
          .filter((v): v is string => typeof v === 'string')
          .find((v) => v.toLowerCase().includes(needle));
        return text === undefined
          ? null
          : { nodeId: node.id, flowId: node.flowId, flowName: String(row.flow_name), kind: node.kind, text: nodeLabel(node.data) || text };
      })
      .filter((hit): hit is SearchHit => hit !== null);
  }

  // ----- flows --------------------------------------------------------------

  updateFlow(input: UpdateFlowInput, actor: Actor = 'user'): FlowRecord {
    const patch = parse(updateFlowSchema, input);
    return this.mutate(actor, 'update_flow', (rec) => {
      const flow = this.getFlowRecord(patch.id);
      const row: Row = { updated_at: now() };
      if (patch.name !== undefined) row.name = patch.name;
      if (patch.description !== undefined) row.description = patch.description;
      rec.update('flows', flow.id, row);
      // Keep the subflow node title in sync with the flow name.
      if (patch.name !== undefined && flow.parentNodeId) {
        const owner = this.readNode(flow.parentNodeId);
        rec.update('nodes', owner.id, { data: JSON.stringify({ ...owner.data, title: patch.name }), updated_at: now() });
      }
      return this.getFlowRecord(flow.id);
    });
  }

  /** Saves the viewport. Not part of undo history and emits no change event. */
  setViewport(flowId: string, viewport: Viewport): void {
    const vp = parse(viewportSchema, viewport);
    const result = this.db.run('UPDATE flows SET viewport = ? WHERE id = ?', JSON.stringify(vp), flowId);
    if (result.changes === 0) throw new FlowError(`Flow ${flowId} not found`);
  }

  // ----- nodes --------------------------------------------------------------

  createNode(input: CreateNodeInput, actor: Actor = 'user'): NodeRecord {
    const value = parse(createNodeSchema, input);
    return this.mutate(actor, 'create_node', (rec) => {
      this.getFlowRecord(value.flowId);
      const id = value.id ?? randomUUID();
      assertPlainId(id, 'Node');
      if (rec.read('nodes', id)) throw new FlowError(`Node ${id} already exists`);
      if (value.parentId) this.assertParent(value.flowId, id, value.parentId);
      const ts = now();
      const shape = newNodeShape(value);
      const data: Record<string, unknown> = { ...shape.data };
      delete data.flowId;

      if (shape.sections.subflow) {
        // A caller who chose the node id gets a predictable child flow id too, so a regenerated project keeps it.
        const flowId = value.childFlowId ?? (value.id !== undefined ? derivedFlowId(id) : randomUUID());
        assertPlainId(flowId, 'Flow');
        if (rec.read('flows', flowId)) throw new FlowError(`Flow ${flowId} already exists`);
        data.flowId = flowId;
        if (typeof data.title !== 'string' || data.title.trim() === '') data.title = 'Subflow';
        rec.insert('nodes', nodeRow(id, value, shape, data, ts));
        rec.insert('flows', childFlowRow(flowId, id, data, ts));
      } else {
        rec.insert('nodes', nodeRow(id, value, shape, data, ts));
      }
      return this.readNode(id);
    });
  }

  updateNode(input: UpdateNodeInput, actor: Actor = 'user'): NodeRecord {
    const patch = parse(updateNodeSchema, input);
    return this.mutate(actor, 'update_node', (rec) => {
      const node = this.readNode(patch.id);
      if (patch.parentId) this.assertParent(node.flowId, node.id, patch.parentId);
      const shape = updatedNodeShape(node, patch);
      const patchData = shape.data;

      const row: Row = { updated_at: now() };
      if (shape.kind !== node.kind) row.kind = shape.kind;
      if (shape.template !== node.template) {
        row.template = shape.template;
        row.type = shape.template;
      }
      if (JSON.stringify(shape.sections) !== JSON.stringify(node.sections)) row.sections = JSON.stringify(shape.sections);
      if (patch.x !== undefined) row.x = patch.x;
      if (patch.y !== undefined) row.y = patch.y;
      if (patch.width !== undefined) row.width = patch.width;
      if (patch.height !== undefined) row.height = patch.height;
      if (patch.parentId !== undefined) row.parent_id = patch.parentId;

      let data = node.data;
      if (patchData !== undefined) {
        data = { ...node.data };
        for (const [key, value] of Object.entries(patchData)) {
          if (key === 'flowId') continue; // owned by the service
          if (value === null) delete data[key];
          else data[key] = value;
        }
      }

      // Turning the subflow section on creates the child flow; turning it off deletes the child flow and everything in it.
      // A linked node keeps its subflow in another file: turning the section off only removes the link.
      const ownedFlowId = typeof node.data.flowId === 'string' ? node.data.flowId : null;
      const linked = rec.read('links', node.id) !== null;
      let createdFlow: string | null = null;
      if (shape.sections.subflow && !ownedFlowId && !linked) {
        createdFlow = derivedFlowId(node.id);
        if (rec.read('flows', createdFlow)) createdFlow = randomUUID();
        data = { ...data, flowId: createdFlow };
        if (typeof data.title !== 'string' || data.title.trim() === '') data.title = 'Subflow';
      } else if (!shape.sections.subflow && ownedFlowId) {
        data = { ...data };
        delete data.flowId;
      }
      if (data !== node.data) row.data = JSON.stringify(data);
      rec.update('nodes', node.id, row);

      if (createdFlow) {
        rec.insert('flows', childFlowRow(createdFlow, node.id, data, now()));
      } else if (!shape.sections.subflow && ownedFlowId) {
        this.deleteChildFlow(rec, ownedFlowId);
      } else if (ownedFlowId) {
        const flowPatch: Row = {};
        if (typeof data.title === 'string' && data.title !== node.data.title) flowPatch.name = data.title || 'Subflow';
        if (typeof data.body === 'string' && data.body !== node.data.body) flowPatch.description = data.body;
        if (Object.keys(flowPatch).length) rec.update('flows', ownedFlowId, { ...flowPatch, updated_at: now() });
      }
      if (linked && !shape.sections.subflow) rec.delete('links', node.id);
      // Without a subflow there is nothing to import into.
      if (!shape.sections.subflow) this.deleteImportsOf(rec, node.id);
      return this.readNode(node.id);
    });
  }

  /** Moves and/or resizes several nodes as one undo step (one drag). */
  moveNodes(input: MoveNodesInput, actor: Actor = 'user', op = 'move_nodes'): NodeRecord[] {
    const moves = parse(moveNodesSchema, input);
    return this.mutate(actor, op, (rec) => {
      const ts = now();
      for (const move of moves) {
        const row: Row = { x: move.x, y: move.y, updated_at: ts };
        if (move.width !== undefined) row.width = move.width;
        if (move.height !== undefined) row.height = move.height;
        rec.update('nodes', move.id, row);
      }
      return moves.map((m) => this.readNode(m.id));
    });
  }

  /** Deletes nodes, their nested nodes, connected edges and any subflows they own, recursively. */
  deleteNodes(ids: string[], actor: Actor = 'user'): { nodeIds: string[]; edgeIds: string[]; flowIds: string[] } {
    const nodeIds = parse(idListSchema, ids);
    return this.mutate(actor, 'delete_nodes', (rec) => {
      for (const id of nodeIds) this.readNode(id);
      const plan = this.collectDeletion(nodeIds);
      this.applyDeletion(rec, plan);
      return plan;
    });
  }

  private applyDeletion(rec: Recorder, plan: { nodeIds: string[]; edgeIds: string[] }): void {
    for (const id of plan.edgeIds) rec.delete('edges', id);
    // Deepest rows first, so no FK cascade removes a row before it is recorded.
    // A subflow's child flow is empty by the time its owner node comes up.
    for (const id of [...plan.nodeIds].reverse()) {
      for (const flow of this.db.all<{ id: string }>('SELECT id FROM flows WHERE parent_node_id = ?', id)) rec.delete('flows', flow.id);
      rec.delete('links', id);
      this.deleteImportsOf(rec, id);
      rec.delete('nodes', id);
    }
  }

  /** Deletes a subflow's child flow with all its nodes, edges and nested subflows. */
  private deleteChildFlow(rec: Recorder, flowId: string): void {
    const roots = this.db.all<{ id: string }>('SELECT id FROM nodes WHERE flow_id = ? AND parent_id IS NULL', flowId).map((n) => n.id);
    this.applyDeletion(rec, this.collectDeletion(roots));
    rec.delete('flows', flowId);
  }

  // ----- edges --------------------------------------------------------------

  createEdge(input: CreateEdgeInput, actor: Actor = 'user'): EdgeRecord {
    const value = parse(createEdgeSchema, input);
    return this.mutate(actor, 'create_edge', (rec) => {
      this.getFlowRecord(value.flowId);
      const handles = this.resolveEdgeEnds(value.flowId, value.source, value.target, value.sourceHandle, value.targetHandle);
      const id = value.id ?? randomUUID();
      if (rec.read('edges', id)) throw new FlowError(`Edge ${id} already exists`);
      const ts = now();
      rec.insert('edges', {
        id,
        flow_id: value.flowId,
        source: value.source,
        target: value.target,
        source_handle: handles.sourceHandle,
        target_handle: handles.targetHandle,
        type: value.type,
        label: value.label ?? null,
        direction: value.direction,
        data: JSON.stringify(value.data),
        created_at: ts,
        updated_at: ts,
      });
      return this.getEdge(id);
    });
  }

  updateEdge(input: UpdateEdgeInput, actor: Actor = 'user'): EdgeRecord {
    const patch = parse(updateEdgeSchema, input);
    return this.mutate(actor, 'update_edge', (rec) => {
      const edge = this.getEdge(patch.id);
      const source = patch.source ?? edge.source;
      const target = patch.target ?? edge.target;
      // A changed end without a handle falls back to that node's default handle.
      const handles = this.resolveEdgeEnds(
        edge.flowId,
        source,
        target,
        patch.sourceHandle !== undefined ? patch.sourceHandle : patch.source !== undefined ? null : edge.sourceHandle,
        patch.targetHandle !== undefined ? patch.targetHandle : patch.target !== undefined ? null : edge.targetHandle,
      );
      const row: Row = { updated_at: now(), source, target, source_handle: handles.sourceHandle, target_handle: handles.targetHandle };
      if (patch.type !== undefined) row.type = patch.type;
      if (patch.label !== undefined) row.label = patch.label;
      if (patch.direction !== undefined) row.direction = patch.direction;
      if (patch.data !== undefined) row.data = JSON.stringify({ ...edge.data, ...patch.data });
      rec.update('edges', edge.id, row);
      return this.getEdge(edge.id);
    });
  }

  deleteEdges(ids: string[], actor: Actor = 'user'): string[] {
    const edgeIds = parse(idListSchema, ids);
    return this.mutate(actor, 'delete_edges', (rec) => {
      for (const id of edgeIds) this.getEdge(id);
      for (const id of edgeIds) rec.delete('edges', id);
      return edgeIds;
    });
  }

  // ----- layout settings ----------------------------------------------------

  /** The auto-layout inputs stored in the project, defaults filled in. flowId lets a subclass pick the file that owns the flow. */
  getLayoutSettings(_flowId?: string): LayoutSettings {
    const row = this.db.get<{ value: string }>(`SELECT value FROM meta WHERE key = 'layout'`);
    return mergeLayout(parseJson<unknown>(row?.value, null));
  }

  /** Saves auto-layout inputs in the project file (not part of undo history). Returns the full set. */
  setLayoutSettings(input: LayoutSettingsInput, _flowId?: string): LayoutSettings {
    const patch = parse(layoutSettingsSchema, input);
    const next = mergeLayout({ ...this.getLayoutSettings(), ...patch });
    this.db.run('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', 'layout', JSON.stringify(next));
    return next;
  }

  // ----- links to other project files ----------------------------------------

  listLinks(): LinkRow[] {
    return this.db.all<LinkRow>('SELECT id, path, absolute_path FROM links ORDER BY rowid');
  }

  /** The linked file's path: relative to this file if it exists there, else the recorded absolute path. Null if neither exists. */
  protected resolveLinkPath(row: LinkRow): string | null {
    const relative = path.resolve(path.dirname(this.db.filePath), row.path);
    if (fs.existsSync(relative)) return relative;
    return fs.existsSync(row.absolute_path) ? row.absolute_path : null;
  }

  listImports(nodeId?: string): ImportRow[] {
    return nodeId === undefined
      ? this.db.all<ImportRow>('SELECT id, node_id, path, absolute_path FROM imports ORDER BY rowid')
      : this.db.all<ImportRow>('SELECT id, node_id, path, absolute_path FROM imports WHERE node_id = ? ORDER BY rowid', nodeId);
  }

  /** Absolute paths of the files this file links to or imports, where they exist. Used to refuse loops. */
  linkTargets(): string[] {
    return [...this.listLinks(), ...this.listImports()]
      .map((row) => this.resolveLinkPath(row))
      .filter((p): p is string => p !== null);
  }

  /** Rewrites each link's and import's relative path for this file's current folder. Used after the file was copied. */
  rebaseLinks(): void {
    for (const table of ['links', 'imports'] as const) {
      for (const row of this.db.all<LinkRow>(`SELECT id, path, absolute_path FROM ${table}`)) {
        const target = this.resolveLinkPath(row);
        if (!target) continue;
        this.db.run(`UPDATE ${table} SET path = ?, absolute_path = ? WHERE id = ?`, storedLinkPath(this.db.filePath, target), target, row.id);
      }
    }
  }

  /** Imported files are re-read by refreshImports, which needs other files; a single file has none. */
  refreshImports(_actor: Actor = 'user'): RefreshSummary {
    return { refreshed: 0, errors: [] };
  }

  /** Stops refreshing an import of a node's subflow, and with removeContent deletes what it copied in. One undo step. */
  detachImport(input: DetachImportInput, actor: Actor = 'user'): NodeRecord {
    const value = parse(detachImportSchema, input);
    return this.mutate(actor, value.removeContent ? 'remove_import' : 'stop_import', (rec) => {
      const row = this.db.get<ImportRow>('SELECT id, node_id, path, absolute_path FROM imports WHERE id = ? AND node_id = ?', value.importId, value.nodeId);
      if (!row) throw new FlowError(`Node ${value.nodeId} has no import ${value.importId}.`);
      if (value.removeContent) this.removeImported(rec, row.id, new Set(), new Set());
      rec.delete('imports', row.id);
      // Touch the node, so the change event names its flow and windows show the new list of imports.
      rec.update('nodes', value.nodeId, { updated_at: now() });
      return this.readNode(value.nodeId);
    });
  }

  private deleteImportsOf(rec: Recorder, nodeId: string): void {
    for (const row of this.listImports(nodeId)) rec.delete('imports', row.id);
  }

  /**
   * Deletes the rows an import copied in (ids starting with "<prefix>.") except those to keep. A node that moved
   * to another flow, or under another parent, is deleted too and created again where it now belongs.
   */
  private removeImported(rec: Recorder, prefix: string, keepNodes: Set<string>, keepEdges: Set<string>, placement = new Map<string, { flowId: string; parentId: string | null }>()): void {
    const start = `${prefix}.`;
    const rows = this.db.all<{ id: string; flow_id: string; parent_id: string | null }>('SELECT id, flow_id, parent_id FROM nodes WHERE substr(id, 1, ?) = ?', start.length, start);
    const stale = rows
      .filter((r) => {
        if (!keepNodes.has(r.id)) return true;
        const want = placement.get(r.id);
        return want !== undefined && (want.flowId !== r.flow_id || want.parentId !== r.parent_id);
      })
      .map((r) => r.id);
    if (stale.length > 0) this.applyDeletion(rec, this.collectDeletion(stale));
    for (const e of this.db.all<{ id: string }>('SELECT id FROM edges WHERE substr(id, 1, ?) = ?', start.length, start)) {
      if (!keepEdges.has(e.id)) rec.delete('edges', e.id);
    }
  }

  /**
   * Makes a node's subflow hold exactly the given (already prefixed) content for this import: missing rows are
   * created, changed ones updated, and rows the file no longer has are deleted. Rows that did not come from the
   * import are never touched. The node must have a local child flow.
   */
  private syncImport(rec: Recorder, row: ImportRow, content: ExportedFlow): void {
    const owner = toNode(rec.read('nodes', row.node_id) as Row);
    const childId = typeof owner.data.flowId === 'string' ? owner.data.flowId : null;
    if (!childId) throw new FlowError(`Node ${row.node_id} has no subflow to import into.`);
    // Where every imported node belongs, so a node that moved in the file is moved here too.
    const keepNodes = new Set<string>();
    const keepEdges = new Set<string>();
    const placement = new Map<string, { flowId: string; parentId: string | null }>();
    const walk = (flow: ExportedFlow, flowId: string) => {
      for (const n of flow.nodes) {
        keepNodes.add(n.id);
        placement.set(n.id, { flowId, parentId: n.parentId });
        if (n.flow && !n.link) walk(n.flow, n.flow.id);
      }
      for (const e of flow.edges) keepEdges.add(e.id);
    };
    walk(content, childId);
    this.removeImported(rec, row.id, keepNodes, keepEdges, placement);
    this.importBody(rec, childId, { nodes: content.nodes, edges: content.edges }, { positions: 'replace', prune: false }, emptyStats());
  }

  /**
   * Imports content into a node's subflow and records where it came from, in one undo step. The subflow section is
   * turned on and a local child flow created when the node has none. `title` names a subflow whose node has no title.
   */
  protected applyImport(nodeId: string, source: { id: string; path: string; absolutePath: string }, content: ExportedFlow, title: string, actor: Actor): NodeRecord {
    return this.mutate(actor, 'import_file', (rec) => {
      const node = this.readNode(nodeId);
      if (rec.read('links', nodeId)) throw new FlowError(`Node ${nodeId} is linked to a file. Copy the linked file into this project first.`);
      this.validateLink(source.absolutePath);
      const data: Record<string, unknown> = { ...node.data };
      if (typeof data.title !== 'string' || data.title.trim() === '') data.title = title || 'Subflow';
      let childId = typeof node.data.flowId === 'string' ? node.data.flowId : null;
      const ts = now();
      const created = !childId;
      if (!childId) {
        childId = derivedFlowId(nodeId);
        if (rec.read('flows', childId)) childId = randomUUID();
        data.flowId = childId;
      }
      const sections = { ...node.sections, subflow: true, header: true };
      rec.update('nodes', nodeId, { sections: JSON.stringify(sections), data: JSON.stringify(data), updated_at: ts });
      if (created) rec.insert('flows', childFlowRow(childId, nodeId, data, ts));
      const row: ImportRow = { id: source.id, node_id: nodeId, path: source.path, absolute_path: source.absolutePath };
      const old = rec.read('imports', row.id);
      if (!old) rec.insert('imports', { ...row });
      else if (old.path !== row.path || old.absolute_path !== row.absolute_path) rec.update('imports', row.id, { path: row.path, absolute_path: row.absolute_path });
      this.syncImport(rec, row, content);
      return this.readNode(nodeId);
    });
  }

  /** Creates a subflow node holding an import, in one undo step. */
  protected insertImportedNode(input: CreateNodeInput, source: { id: string; path: string; absolutePath: string }, content: ExportedFlow, actor: Actor): NodeRecord {
    const value = parse(createNodeSchema, input);
    return this.mutate(actor, 'copy_file_as_subflow', (rec) => {
      this.getFlowRecord(value.flowId);
      const id = value.id ?? randomUUID();
      assertPlainId(id, 'Node');
      if (rec.read('nodes', id)) throw new FlowError(`Node ${id} already exists`);
      if (value.parentId) this.assertParent(value.flowId, id, value.parentId);
      this.validateLink(source.absolutePath);
      const shape = newNodeShape(value);
      shape.sections.subflow = true;
      shape.sections.header = true;
      const data: Record<string, unknown> = { ...shape.data };
      if (typeof data.title !== 'string' || data.title.trim() === '') data.title = content.name || 'Subflow';
      let childId = derivedFlowId(id);
      if (rec.read('flows', childId)) childId = randomUUID();
      data.flowId = childId;
      const ts = now();
      rec.insert('nodes', nodeRow(id, value, shape, data, ts));
      rec.insert('flows', childFlowRow(childId, id, data, ts));
      const row: ImportRow = { id: `${id}.${source.id}`, node_id: id, path: source.path, absolute_path: source.absolutePath };
      rec.insert('imports', { ...row });
      this.syncImport(rec, row, content);
      return this.readNode(id);
    });
  }

  /**
   * Syncs imports with freshly read content, in one undo step (none when nothing changed). An import whose node no
   * longer has a local subflow is dropped.
   */
  protected applyRefresh(updates: { row: ImportRow; content: ExportedFlow }[], actor: Actor): void {
    if (updates.length === 0) return;
    this.mutate(actor, 'refresh_imports', (rec) => {
      for (const { row, content } of updates) {
        const old = rec.read('imports', row.id);
        if (!old) continue;
        // The file was found by its fallback path, or the project moved: store where it is now.
        if (old.path !== row.path || old.absolute_path !== row.absolute_path) rec.update('imports', row.id, { path: row.path, absolute_path: row.absolute_path });
        const owner = rec.read('nodes', row.node_id);
        const childId = owner ? toNode(owner).data.flowId : undefined;
        if (typeof childId !== 'string') {
          rec.delete('imports', row.id);
          continue;
        }
        this.syncImport(rec, row, content);
      }
    });
  }

  /** Turns a link from an import into its stored form. */
  protected normalizeLink(link: { path: string; absolutePath?: string }): { path: string; absolutePath: string } {
    return { path: link.path, absolutePath: link.absolutePath ?? path.resolve(path.dirname(this.db.filePath), link.path) };
  }

  /** Throws if a link to this file must not be made (for example it would create a loop). */
  protected validateLink(_absolutePath: string): void {
    // a single file has no links to check
  }

  /** Creates a node whose subflow is the root flow of another project file. */
  linkSubflow(_input: FileSubflowInput, _actor: Actor = 'user'): NodeRecord {
    throw new FlowError(LINKS_UNAVAILABLE);
  }

  /** Creates a node whose subflow is a copy of another project file's content. */
  copyFileAsSubflow(_input: FileSubflowInput, _actor: Actor = 'user'): NodeRecord {
    throw new FlowError(LINKS_UNAVAILABLE);
  }

  /** Replaces a link with a copy of the linked file's content. The file itself is not changed. */
  embedLink(_nodeId: string, _actor: Actor = 'user'): NodeRecord {
    throw new FlowError(LINKS_UNAVAILABLE);
  }

  /** Sets an existing node's subflow from another project file (link or copy). */
  attachFile(_input: AttachFileInput, _actor: Actor = 'user'): NodeRecord {
    throw new FlowError(LINKS_UNAVAILABLE);
  }

  /**
   * Turns the subflow on for a node and makes it the root flow of another file, in one undo step. A local child
   * flow (and anything imported into it) is deleted first; an existing link is replaced. The caller has checked the
   * file; `title` names a subflow whose node has no title yet.
   */
  protected attachLink(nodeId: string, source: { link: { path: string; absolutePath: string } }, title: string, actor: Actor): NodeRecord {
    return this.mutate(actor, 'link_file', (rec) => {
      const node = this.readNode(nodeId);
      const ownedFlowId = typeof node.data.flowId === 'string' ? node.data.flowId : null;
      const link = rec.read('links', nodeId);
      const data: Record<string, unknown> = { ...node.data };
      if (typeof data.title !== 'string' || data.title.trim() === '') data.title = title || 'Subflow';
      const sections = { ...node.sections, subflow: true, header: true };
      const ts = now();

      this.validateLink(source.link.absolutePath);
      if (ownedFlowId) {
        this.deleteChildFlow(rec, ownedFlowId);
        delete data.flowId;
      }
      // The subflow is now the other file, so nothing is imported into it any more.
      this.deleteImportsOf(rec, nodeId);
      rec.update('nodes', nodeId, { sections: JSON.stringify(sections), data: JSON.stringify(data), updated_at: ts });
      const row = { path: source.link.path, absolute_path: source.link.absolutePath };
      if (link) rec.update('links', nodeId, row);
      else rec.insert('links', { id: nodeId, ...row });
      return this.readNode(nodeId);
    });
  }

  /** Creates the node and its link row in one step. The caller has already checked the target file. */
  protected insertLinkedNode(input: CreateNodeInput, link: { path: string; absolutePath: string }, actor: Actor): NodeRecord {
    const value = parse(createNodeSchema, input);
    return this.mutate(actor, 'link_subflow', (rec) => {
      this.getFlowRecord(value.flowId);
      const id = value.id ?? randomUUID();
      assertPlainId(id, 'Node');
      if (rec.read('nodes', id)) throw new FlowError(`Node ${id} already exists`);
      if (value.parentId) this.assertParent(value.flowId, id, value.parentId);
      const shape = newNodeShape(value);
      shape.sections.subflow = true;
      const data: Record<string, unknown> = { ...shape.data };
      delete data.flowId;
      if (typeof data.title !== 'string' || data.title.trim() === '') data.title = 'Subflow';
      rec.insert('nodes', nodeRow(id, value, shape, data, now()));
      rec.insert('links', { id, path: link.path, absolute_path: link.absolutePath });
      return this.readNode(id);
    });
  }

  /** Swaps a node's link for a local child flow holding a copy of content. content.id becomes the child flow id. */
  protected replaceLinkWithFlow(nodeId: string, content: ExportedFlow, actor: Actor): NodeRecord {
    return this.mutate(actor, 'copy_linked_subflow', (rec) => {
      const node = this.readNode(nodeId);
      if (!rec.read('links', nodeId)) throw new FlowError(`Node ${nodeId} is not linked to a file.`);
      assertPlainId(content.id, 'Flow');
      if (rec.read('flows', content.id)) throw new FlowError(`Flow ${content.id} already exists`);
      rec.delete('links', nodeId);
      const data = { ...node.data, flowId: content.id };
      const ts = now();
      rec.update('nodes', nodeId, { data: JSON.stringify(data), updated_at: ts });
      rec.insert('flows', childFlowRow(content.id, nodeId, data, ts));
      this.importBody(rec, content.id, { nodes: content.nodes, edges: content.edges }, { positions: 'replace', prune: false }, emptyStats());
      return this.readNode(nodeId);
    });
  }

  // ----- import and export ----------------------------------------------------

  /**
   * Makes a flow match the given content, by id, in one transaction (one undo step). Rows that already match are not
   * touched, so importing the same content again changes nothing. Nested subflows are imported with their node.
   */
  importFlow(input: ImportFlowInput, actor: Actor = 'user', op = 'import_flow'): ImportSummary {
    const value = parse(importFlowSchema, input);
    return this.mutate(actor, op, (rec) => {
      const flowId = value.flowId ?? this.getRootFlow().id;
      const stats = emptyStats();
      this.importBody(rec, flowId, value, { positions: value.positions ?? 'replace', prune: value.prune ?? true }, stats);
      return { flowId, ...stats };
    });
  }

  private importBody(rec: Recorder, flowId: string, body: ImportFlowBody, options: ImportOptions, stats: ImportStats): void {
    const flow = this.getFlowRecord(flowId);
    const flowPatch: Row = {};
    if (body.name !== undefined && body.name !== flow.name) flowPatch.name = body.name;
    if (body.description !== undefined && body.description !== flow.description) flowPatch.description = body.description;
    if (Object.keys(flowPatch).length > 0) {
      rec.update('flows', flow.id, { ...flowPatch, updated_at: now() });
      // The owner node's title mirrors the flow name, as in updateFlow.
      const owner = flowPatch.name !== undefined && flow.parentNodeId ? rec.read('nodes', flow.parentNodeId) : null;
      if (owner) {
        const ownerData = parseJson<Record<string, unknown>>(owner.data, {});
        rec.update('nodes', String(owner.id), { data: JSON.stringify({ ...ownerData, title: flowPatch.name }), updated_at: now() });
      }
    }

    const nodes = body.nodes ?? [];
    const existing = new Map<string, Row>();
    for (const row of this.db.all<Row>('SELECT * FROM nodes WHERE flow_id = ?', flowId)) existing.set(String(row.id), row);
    const listed = new Map<string, ImportNodeInput>();
    for (const n of nodes) {
      assertPlainId(n.id, 'Node');
      if (listed.has(n.id)) throw new FlowError(`Node ${n.id} is listed twice.`);
      if (!existing.has(n.id) && rec.read('nodes', n.id)) throw new FlowError(`Node ${n.id} already exists in another flow.`);
      listed.set(n.id, n);
    }

    // Parents before children, in the order given otherwise.
    const placed = new Set<string>(options.prune && body.nodes !== undefined ? [] : existing.keys());
    const ordered: ImportNodeInput[] = [];
    let pending = nodes;
    while (pending.length > 0) {
      const ready = new Set(pending.filter((n) => !n.parentId || placed.has(n.parentId)));
      if (ready.size === 0) throw new FlowError(`The parent of node ${pending[0].id} is not in the import, or the parents form a loop.`);
      for (const n of pending) {
        if (!ready.has(n)) continue;
        ordered.push(n);
        placed.add(n.id);
      }
      pending = pending.filter((n) => !ready.has(n));
    }

    for (const n of ordered) this.importNode(rec, flowId, n, existing.get(n.id) ?? null, options, stats);

    const edges = body.edges ?? [];
    const known = new Set<string>(listed.keys());
    if (!options.prune || body.nodes === undefined) for (const id of existing.keys()) known.add(id);
    const usedEdgeIds = new Set<string>();
    for (const e of edges) {
      if (!known.has(e.source) || !known.has(e.target)) {
        throw new FlowError(`Edge from ${e.source} to ${e.target}: both nodes must be in the same flow and listed in the import.`);
      }
      let edgeId = e.id;
      if (edgeId === undefined) {
        const base = `${e.source}->${e.target}`;
        edgeId = base;
        for (let i = 2; usedEdgeIds.has(edgeId); i++) edgeId = `${base}#${i}`;
      } else if (usedEdgeIds.has(edgeId)) {
        throw new FlowError(`Edge ${edgeId} is listed twice.`);
      }
      assertPlainId(edgeId, 'Edge');
      usedEdgeIds.add(edgeId);
      const handles = this.resolveEdgeEnds(flowId, e.source, e.target, e.sourceHandle, e.targetHandle);
      const desired: Row = {
        source: e.source,
        target: e.target,
        source_handle: handles.sourceHandle,
        target_handle: handles.targetHandle,
        type: e.type ?? 'default',
        label: e.label ?? null,
        direction: e.direction ?? DEFAULT_EDGE_DIRECTION,
      };
      const dataJson = JSON.stringify(e.data ?? {});
      const old = rec.read('edges', edgeId);
      if (!old) {
        const ts = now();
        rec.insert('edges', { id: edgeId, flow_id: flowId, ...desired, data: dataJson, created_at: ts, updated_at: ts });
        stats.edges.created++;
        continue;
      }
      if (old.flow_id !== flowId) throw new FlowError(`Edge ${edgeId} already exists in another flow.`);
      const changed: Row = {};
      for (const [key, value] of Object.entries(desired)) if (old[key] !== value) changed[key] = value;
      if (canonicalJson(parseJson(old.data, {})) !== canonicalJson(e.data ?? {})) changed.data = dataJson;
      if (Object.keys(changed).length > 0) {
        rec.update('edges', edgeId, { ...changed, updated_at: now() });
        stats.edges.updated++;
      } else {
        stats.edges.unchanged++;
      }
    }

    // Prune only what the import speaks about: leaving "nodes" (or "edges") out leaves them alone.
    if (options.prune && body.nodes !== undefined) {
      const unlisted = this.db.all<{ id: string }>('SELECT id FROM nodes WHERE flow_id = ?', flowId).map((r) => r.id).filter((id) => !listed.has(id));
      if (unlisted.length > 0) {
        const plan = this.collectDeletion(unlisted);
        this.applyDeletion(rec, plan);
        stats.nodes.deleted += plan.nodeIds.length;
        stats.edges.deleted += plan.edgeIds.length;
        stats.flows.deleted += plan.flowIds.length;
      }
    }
    if (options.prune && body.edges !== undefined) {
      for (const row of this.db.all<{ id: string }>('SELECT id FROM edges WHERE flow_id = ?', flowId)) {
        if (usedEdgeIds.has(row.id)) continue;
        rec.delete('edges', row.id);
        stats.edges.deleted++;
      }
    }
  }

  private importNode(rec: Recorder, flowId: string, n: ImportNodeInput, old: Row | null, options: ImportOptions, stats: ImportStats): void {
    const shape = newNodeShape({ kind: n.kind, template: n.template, sections: n.sections, data: n.data ?? {} });
    if ((n.link || n.flow) && n.sections?.subflow === undefined) shape.sections.subflow = true;
    const hadChild = old && typeof toNode(old).data.flowId === 'string' ? String(toNode(old).data.flowId) : null;
    const hadLink = old ? rec.read('links', n.id) : null;
    const data: Record<string, unknown> = { ...shape.data };
    delete data.flowId;

    let childId: string | null = null;
    let createChild = false;
    let link: { path: string; absolutePath: string } | null = null;
    if (shape.sections.subflow) {
      if (typeof data.title !== 'string' || data.title.trim() === '') data.title = 'Subflow';
      if (n.link) {
        if (hadChild) throw new FlowError(`Node ${n.id} has a local subflow. Delete it before linking a file.`);
        link = this.normalizeLink(n.link);
        this.validateLink(link.absolutePath);
      } else {
        if (hadLink) throw new FlowError(`Node ${n.id} is linked to a file. Copy the file into this project first (embed_subflow).`);
        childId = hadChild ?? n.flow?.id ?? derivedFlowId(n.id);
        assertPlainId(childId, 'Flow');
        if (!hadChild) {
          if (rec.read('flows', childId)) throw new FlowError(`Flow ${childId} already exists`);
          createChild = true;
        }
        data.flowId = childId;
      }
    }

    // positions "keep": a node that already exists keeps its x, y and size, whatever the import says.
    const kept = options.positions === 'keep' ? old : null;
    const x = kept ? Number(kept.x) : (n.x ?? (old ? Number(old.x) : 0));
    const y = kept ? Number(kept.y) : (n.y ?? (old ? Number(old.y) : 0));
    const width = kept ? kept.width : n.width !== undefined ? n.width : old ? old.width : null;
    const height = kept ? kept.height : n.height !== undefined ? n.height : old ? old.height : null;
    if (!old) {
      rec.insert('nodes', nodeRow(n.id, { flowId, x, y, width: width as number | null, height: height as number | null, parentId: n.parentId }, shape, data, now()));
      stats.nodes.created++;
    } else {
      const desired: Row = { parent_id: n.parentId ?? null, type: shape.template, kind: shape.kind, template: shape.template, x, y, width, height };
      const changed: Row = {};
      for (const [key, value] of Object.entries(desired)) if (old[key] !== value) changed[key] = value;
      if (canonicalJson(parseJson(old.sections, {})) !== canonicalJson(shape.sections)) changed.sections = JSON.stringify(shape.sections);
      if (canonicalJson(parseJson(old.data, {})) !== canonicalJson(data)) changed.data = JSON.stringify(data);
      if (Object.keys(changed).length > 0) {
        rec.update('nodes', n.id, { ...changed, updated_at: now() });
        stats.nodes.updated++;
      } else {
        stats.nodes.unchanged++;
      }
    }

    if (!shape.sections.subflow) {
      if (hadChild) {
        this.deleteChildFlow(rec, hadChild);
        stats.flows.deleted++;
      }
      if (hadLink) rec.delete('links', n.id);
    } else if (link) {
      if (!hadLink) rec.insert('links', { id: n.id, path: link.path, absolute_path: link.absolutePath });
      else if (hadLink.path !== link.path || hadLink.absolute_path !== link.absolutePath) rec.update('links', n.id, { path: link.path, absolute_path: link.absolutePath });
    } else if (childId) {
      if (createChild) {
        rec.insert('flows', childFlowRow(childId, n.id, data, now()));
        stats.flows.created++;
      }
      if (n.flow) this.importBody(rec, childId, n.flow, options, stats);
    }
  }

  /**
   * The flow in canonical form: no timestamps, nodes and edges sorted by id, keys in a fixed order. The hash covers
   * exactly that JSON, so two projects with the same hash hold the same charts. Ids are part of it: choose them
   * (node id, childFlowId, project id) wherever two builds must match.
   */
  exportFlow(flowId?: string, options: ExportOptions = {}): ExportResult {
    const opts = parse(exportOptionsSchema, options);
    const flow = this.buildExport(flowId ?? this.getRootFlow().id, opts.followLinks === true, opts.absolutePaths === true);
    return { hash: createHash('sha256').update(JSON.stringify(flow)).digest('hex'), flow };
  }

  private buildExport(flowId: string, followLinks: boolean, absolutePaths: boolean): ExportedFlow {
    const { flow, nodes, edges } = this.readFlow(flowId);
    const links = new Map(this.listLinks().map((l) => [l.id, l]));
    const exportedNodes = [...nodes].sort(byId).map((n): ExportedNode => {
      const data = { ...n.data };
      delete data.flowId;
      const out: ExportedNode = {
        id: n.id,
        kind: n.kind,
        template: n.template,
        sections: { header: n.sections.header, body: n.sections.body, subflow: n.sections.subflow },
        x: n.x,
        y: n.y,
        width: n.width,
        height: n.height,
        parentId: n.parentId,
        data: sortKeys(data) as Record<string, unknown>,
      };
      const link = links.get(n.id);
      if (link) {
        out.link = absolutePaths ? { path: link.path, absolutePath: this.resolveLinkPath(link) ?? link.absolute_path } : { path: link.path };
        const linked = followLinks ? this.exportLinked(n.id) : null;
        if (linked) out.flow = linked;
      } else if (typeof n.data.flowId === 'string') {
        out.flow = this.buildExport(n.data.flowId, followLinks, absolutePaths);
      }
      return out;
    });
    const exportedEdges = [...edges].sort(byId).map(
      (e): ExportedEdge => ({
        id: e.id,
        source: e.source,
        target: e.target,
        sourceHandle: e.sourceHandle,
        targetHandle: e.targetHandle,
        type: e.type,
        label: e.label,
        direction: e.direction,
        data: sortKeys(e.data) as Record<string, unknown>,
      }),
    );
    return { id: flow.id, name: flow.name, description: flow.description, nodes: exportedNodes, edges: exportedEdges };
  }

  /** The content of a node's linked file, for exports that follow links. Null when it cannot be read. */
  protected exportLinked(_nodeId: string): ExportedFlow | null {
    return null;
  }

  // ----- undo / redo --------------------------------------------------------

  getHistoryState(): HistoryState {
    const undo = this.db.get<ActivityRow>('SELECT * FROM activity WHERE undone = 0 ORDER BY id DESC LIMIT 1');
    const redo = this.db.get<ActivityRow>('SELECT * FROM activity WHERE undone = 1 ORDER BY id ASC LIMIT 1');
    return {
      canUndo: !!undo,
      canRedo: !!redo,
      undoLabel: undo ? describeOp(undo) : null,
      redoLabel: redo ? describeOp(redo) : null,
    };
  }

  listActivity(limit = 50): ActivityEntry[] {
    return this.db
      .all<ActivityRow>('SELECT * FROM activity ORDER BY id DESC LIMIT ?', limit)
      .map((row) => ({
        id: row.id,
        ts: row.ts,
        actor: row.actor,
        op: row.op,
        undone: row.undone === 1,
        flowIds: affectedIds(parseJson<RowChange[]>(row.changes, [])).flowIds,
      }));
  }

  /** Undoes the latest step (user or AI). Returns the undone op, or null if there is nothing to undo. */
  undo(actor: Actor = 'user'): ActivityEntry | null {
    return this.step('undo', actor);
  }

  redo(actor: Actor = 'user'): ActivityEntry | null {
    return this.step('redo', actor);
  }

  // ----- internals ----------------------------------------------------------

  private step(direction: 'undo' | 'redo', actor: Actor): ActivityEntry | null {
    const result = this.db.transaction(() => {
      const row =
        direction === 'undo'
          ? this.db.get<ActivityRow>('SELECT * FROM activity WHERE undone = 0 ORDER BY id DESC LIMIT 1')
          : this.db.get<ActivityRow>('SELECT * FROM activity WHERE undone = 1 ORDER BY id ASC LIMIT 1');
      if (!row) return null;
      const changes = parseJson<RowChange[]>(row.changes, []);
      const ordered = direction === 'undo' ? [...changes].reverse() : changes;
      for (const change of ordered) {
        const target = direction === 'undo' ? change.before : change.after;
        if (target) writeRow(this.db, change.table, target);
        else this.db.run(`DELETE FROM ${change.table} WHERE id = ?`, change.id);
      }
      this.db.run('UPDATE activity SET undone = ? WHERE id = ?', direction === 'undo' ? 1 : 0, row.id);
      return { row, changes };
    });
    if (!result) return null;
    const ids = affectedIds(result.changes);
    this.emit({ actor, op: direction, ...ids });
    return { id: result.row.id, ts: result.row.ts, actor: result.row.actor, op: result.row.op, undone: direction === 'undo', flowIds: ids.flowIds };
  }

  private mutate<T>(actor: Actor, op: string, fn: (rec: Recorder) => T): T {
    const { result, changes } = this.db.transaction(() => {
      const rec = new Recorder(this.db);
      const value = fn(rec);
      if (rec.changes.length > 0) {
        this.db.run('DELETE FROM activity WHERE undone = 1');
        this.db.run('INSERT INTO activity (ts, actor, op, changes) VALUES (?, ?, ?, ?)', now(), actor, op, JSON.stringify(rec.changes));
        this.db.run('DELETE FROM activity WHERE id <= (SELECT MAX(id) FROM activity) - ?', MAX_ACTIVITY);
      }
      return { result: value, changes: rec.changes };
    });
    if (changes.length > 0) this.emit({ actor, op, ...affectedIds(changes) });
    return result;
  }

  private emit(partial: Omit<ChangeEvent, 'projectId' | 'history'>): void {
    this.noteChange(partial);
    const event: ChangeEvent = { projectId: this.getMeta().id, history: this.getHistoryState(), ...partial };
    this.emitter.emit('change', event);
  }

  /** Called for every change this file makes, before the event goes out. Subclasses track undo order here. */
  protected noteChange(_change: Omit<ChangeEvent, 'projectId' | 'history'>): void {
    // nothing to do for a single file
  }

  /** Sends an event that did not come from this file's own writes. */
  protected publish(event: ChangeEvent): void {
    this.emitter.emit('change', event);
  }

  private assertParent(flowId: string, nodeId: string, parentId: string): void {
    if (parentId === nodeId) throw new FlowError('A node cannot be its own parent.');
    let current: NodeRecord | null = this.readNode(parentId);
    if (current.flowId !== flowId) throw new FlowError('Parent node must be in the same flow.');
    const seen = new Set<string>();
    while (current && !seen.has(current.id)) {
      if (current.id === nodeId) throw new FlowError('Parent assignment would create a cycle.');
      seen.add(current.id);
      current = current.parentId ? this.readNode(current.parentId) : null;
    }
  }

  /** Checks both ends are in the flow and resolves handles (null picks the default side). Any node can be either end. */
  private resolveEdgeEnds(
    flowId: string,
    source: string,
    target: string,
    sourceHandle: string | null | undefined,
    targetHandle: string | null | undefined,
  ): { sourceHandle: string; targetHandle: string } {
    const pick = (nodeId: string, kind: 'source' | 'target', requested: string | null | undefined): string => {
      const node = this.readNode(nodeId);
      if (node.flowId !== flowId) throw new FlowError(`Node ${nodeId} is not in flow ${flowId}.`);
      if (requested === null || requested === undefined) return kind === 'source' ? DEFAULT_SOURCE_HANDLE : DEFAULT_TARGET_HANDLE;
      if (!isHandleId(requested)) throw new FlowError(`Node ${nodeId} has no ${kind} handle "${requested}". Valid: ${HANDLE_IDS.join(', ')} (top, right, bottom, left).`);
      return requested;
    };
    return { sourceHandle: pick(source, 'source', sourceHandle), targetHandle: pick(target, 'target', targetHandle) };
  }

  private collectDeletion(rootIds: string[]): { nodeIds: string[]; edgeIds: string[]; flowIds: string[] } {
    const nodeIds: string[] = [];
    const flowIds: string[] = [];
    const seenNodes = new Set<string>();
    const queue = [...rootIds];
    while (queue.length) {
      const id = queue.shift()!;
      if (seenNodes.has(id)) continue;
      seenNodes.add(id);
      nodeIds.push(id);
      for (const child of this.db.all<{ id: string }>('SELECT id FROM nodes WHERE parent_id = ?', id)) queue.push(child.id);
      for (const flow of this.db.all<{ id: string }>('SELECT id FROM flows WHERE parent_node_id = ?', id)) {
        flowIds.push(flow.id);
        for (const n of this.db.all<{ id: string }>('SELECT id FROM nodes WHERE flow_id = ? AND parent_id IS NULL', flow.id)) queue.push(n.id);
      }
    }
    const edgeIds = new Set<string>();
    for (const id of nodeIds) {
      for (const e of this.db.all<{ id: string }>('SELECT id FROM edges WHERE source = ? OR target = ?', id, id)) edgeIds.add(e.id);
    }
    return { nodeIds, edgeIds: [...edgeIds], flowIds };
  }
}

// ----- row mapping -----------------------------------------------------------

const FLOW_SELECT = `SELECT f.*, n.flow_id AS parent_flow_id FROM flows f LEFT JOIN nodes n ON n.id = f.parent_node_id`;

interface NodeShape {
  kind: string;
  template: string;
  sections: NodeSections;
}

/** The inputs that choose a node's shape. "type" is the deprecated shortcut. */
interface ShapeInput {
  kind?: string;
  template?: string;
  sections?: Partial<NodeSections>;
  type?: string;
}

/** Kind, template, sections and data for a new node. A legacy "type" sets all three; explicit fields override it. */
function newNodeShape(value: ShapeInput & { data: Record<string, unknown> }): NodeShape & { data: Record<string, unknown> } {
  let kind = DEFAULT_KIND;
  let template = DEFAULT_TEMPLATE;
  let sections: NodeSections | null = null;
  let data = value.data;
  if (value.type !== undefined && isLegacyNodeType(value.type)) {
    const legacy = fromLegacyType(value.type, data);
    ({ kind, template, sections, data } = legacy);
  }
  if (value.kind !== undefined) kind = value.kind;
  if (value.template !== undefined) {
    template = value.template;
    // A template with no explicit sections brings its own.
    if (value.type === undefined) sections = null;
  }
  return { kind, template, sections: { ...(sections ?? templateSections(template)), ...value.sections }, data };
}

/** The shape after an update. Fields the patch leaves out keep their current value. data is set only when the patch has data. */
function updatedNodeShape(node: NodeShape, patch: ShapeInput & { data?: Record<string, unknown> }): NodeShape & { data?: Record<string, unknown> } {
  let { kind, template } = node;
  let sections = { ...node.sections };
  let data = patch.data;
  if (patch.type !== undefined && isLegacyNodeType(patch.type)) {
    const legacy = fromLegacyType(patch.type, data ?? {});
    ({ kind, template, sections } = legacy);
    if (data !== undefined) data = legacy.data;
  }
  if (patch.kind !== undefined) kind = patch.kind;
  if (patch.template !== undefined) template = patch.template;
  return { kind, template, sections: { ...sections, ...patch.sections }, data };
}

/** The child flow id for a node whose id the caller chose. */
export function derivedFlowId(nodeId: string): string {
  return `${nodeId}.flow`;
}

function childFlowRow(flowId: string, ownerId: string, data: Record<string, unknown>, ts: string): Row {
  return {
    id: flowId,
    parent_node_id: ownerId,
    name: typeof data.title === 'string' && data.title.trim() !== '' ? data.title : 'Subflow',
    description: typeof data.body === 'string' ? data.body : '',
    viewport: null,
    is_root: 0,
    created_at: ts,
    updated_at: ts,
  };
}

function nodeRow(id: string, value: { flowId: string; x: number; y: number; width?: number | null; height?: number | null; parentId?: string | null }, shape: NodeShape, data: Record<string, unknown>, ts: string): Row {
  return {
    id,
    flow_id: value.flowId,
    parent_id: value.parentId ?? null,
    // The old "type" column is NOT NULL; it now mirrors the template.
    type: shape.template,
    kind: shape.kind,
    template: shape.template,
    sections: JSON.stringify(shape.sections),
    x: value.x,
    y: value.y,
    width: value.width ?? null,
    height: value.height ?? null,
    data: JSON.stringify(data),
    created_at: ts,
    updated_at: ts,
  };
}

function toFlow(row: Row): FlowRecord {
  return {
    id: String(row.id),
    parentNodeId: (row.parent_node_id as string | null) ?? null,
    parentFlowId: (row.parent_flow_id as string | null) ?? null,
    name: String(row.name),
    description: String(row.description ?? ''),
    viewport: parseJson<Viewport | null>(row.viewport, null),
    isRoot: row.is_root === 1,
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

function toNode(row: Row): NodeRecord {
  const data = parseJson<Record<string, unknown>>(row.data, {});
  // A row without a kind is one an old app version wrote: read its old type.
  const legacy = typeof row.kind === 'string' ? null : fromLegacyType(isLegacyNodeType(row.type) ? row.type : 'card', data);
  const template = typeof row.template === 'string' && getNodeTemplate(row.template) ? row.template : (legacy?.template ?? DEFAULT_TEMPLATE);
  const stored = parseJson<Record<string, unknown>>(row.sections, {});
  const sections: NodeSections = legacy?.sections ?? { ...templateSections(template) };
  for (const key of ['header', 'body', 'subflow'] as const) if (typeof stored[key] === 'boolean') sections[key] = stored[key];
  return {
    id: String(row.id),
    flowId: String(row.flow_id),
    parentId: (row.parent_id as string | null) ?? null,
    kind: typeof row.kind === 'string' && getNodeKind(row.kind) ? row.kind : (legacy?.kind ?? DEFAULT_KIND),
    template,
    sections,
    x: Number(row.x),
    y: Number(row.y),
    width: row.width === null ? null : Number(row.width),
    height: row.height === null ? null : Number(row.height),
    data,
    link: null,
    imports: [],
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

function toEdge(row: Row): EdgeRecord {
  return {
    id: String(row.id),
    flowId: String(row.flow_id),
    source: String(row.source),
    target: String(row.target),
    sourceHandle: (row.source_handle as string | null) ?? null,
    targetHandle: (row.target_handle as string | null) ?? null,
    type: String(row.type),
    label: (row.label as string | null) ?? null,
    // NULL: edges from before arrows existed (and their undo history); they had no arrowheads.
    direction: isEdgeDirection(row.direction) ? row.direction : 'none',
    data: parseJson<Record<string, unknown>>(row.data, {}),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

function affectedIds(changes: RowChange[]): { flowIds: string[]; nodeIds: string[]; edgeIds: string[] } {
  const flowIds = new Set<string>();
  const nodeIds = new Set<string>();
  const edgeIds = new Set<string>();
  for (const c of changes) {
    const row = c.after ?? c.before;
    if (c.table === 'flows') flowIds.add(c.id);
    if (c.table === 'nodes' || c.table === 'links') nodeIds.add(c.id);
    if (c.table === 'imports' && row && typeof row.node_id === 'string') nodeIds.add(row.node_id);
    if (c.table === 'edges') edgeIds.add(c.id);
    if (row && typeof row.flow_id === 'string') flowIds.add(row.flow_id);
  }
  return { flowIds: [...flowIds], nodeIds: [...nodeIds], edgeIds: [...edgeIds] };
}

function describeOp(row: ActivityRow): string {
  const label = row.op.replace(/_/g, ' ');
  return row.actor === 'user' ? label : `${label} (${row.actor === 'ai' ? 'AI' : 'connector'})`;
}
