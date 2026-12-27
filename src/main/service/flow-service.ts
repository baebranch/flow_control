// FlowService: the only code that reads or writes a project database.
// The renderer (IPC) and MCP both call this class, so validation, the activity
// log and change events behave the same for user and AI edits.
import { EventEmitter } from 'node:events';
import { randomUUID } from 'node:crypto';
import type { Database } from '../db/database';
import { migrate, SCHEMA_VERSION } from '../db/migrations';
import {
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
import {
  createEdgeSchema,
  createNodeSchema,
  idListSchema,
  kindColorsSchema,
  moveNodesSchema,
  searchSchema,
  updateEdgeSchema,
  updateFlowSchema,
  updateMetaSchema,
  updateNodeSchema,
  viewportSchema,
  type CreateEdgeInput,
  type CreateNodeInput,
  type KindColorsInput,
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
  FlowContents,
  FlowRecord,
  HistoryState,
  NodeRecord,
  ProjectMeta,
  SearchHit,
  Viewport,
} from '../../shared/types';

type Table = 'flows' | 'nodes' | 'edges';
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
};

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

function parse<T>(schema: { parse: (v: unknown) => T }, value: unknown): T {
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

  constructor(private readonly db: Database) {
    migrate(db);
    if (!this.db.get(`SELECT 1 FROM meta WHERE key = 'id'`)) {
      throw new FlowError('Not a Flow Control project: missing project metadata.');
    }
  }

  /** Creates the metadata and root flow in an empty database. */
  static initialize(db: Database, options: { name: string; description?: string }): FlowService {
    migrate(db);
    if (db.get(`SELECT 1 FROM meta WHERE key = 'id'`)) {
      throw new FlowError('Project is already initialized.');
    }
    const ts = now();
    db.transaction(() => {
      const meta: Record<string, string> = {
        id: randomUUID(),
        name: options.name,
        description: options.description ?? '',
        created_at: ts,
      };
      for (const [key, value] of Object.entries(meta)) {
        db.run('INSERT INTO meta (key, value) VALUES (?, ?)', key, value);
      }
      writeRow(db, 'flows', {
        id: randomUUID(),
        parent_node_id: null,
        name: options.name,
        description: options.description ?? '',
        viewport: null,
        is_root: 1,
        created_at: ts,
        updated_at: ts,
      });
    });
    return new FlowService(db);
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
    return this.db.all<Row>(`${FLOW_SELECT} ORDER BY f.is_root DESC, f.created_at`).map(toFlow);
  }

  getFlowRecord(flowId: string): FlowRecord {
    const row = this.db.get<Row>(`${FLOW_SELECT} WHERE f.id = ?`, flowId);
    if (!row) throw new FlowError(`Flow ${flowId} not found`);
    return toFlow(row);
  }

  getFlow(flowId: string): FlowContents {
    const flow = this.getFlowRecord(flowId);
    // Parents first, so React Flow sees a parent before its children.
    const nodes = this.db
      .all<Row>(
        `WITH RECURSIVE tree(id, depth) AS (
           SELECT id, 0 FROM nodes WHERE flow_id = ? AND parent_id IS NULL
           UNION ALL
           SELECT n.id, t.depth + 1 FROM nodes n JOIN tree t ON n.parent_id = t.id
         )
         SELECT n.* FROM nodes n JOIN tree t ON n.id = t.id ORDER BY t.depth, n.created_at`,
        flowId,
      )
      .map(toNode);
    const edges = this.db.all<Row>('SELECT * FROM edges WHERE flow_id = ? ORDER BY created_at', flowId).map(toEdge);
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
        const owner = this.getNode(flow.parentNodeId);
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
      if (rec.read('nodes', id)) throw new FlowError(`Node ${id} already exists`);
      if (value.parentId) this.assertParent(value.flowId, id, value.parentId);
      const ts = now();
      const shape = newNodeShape(value);
      const data: Record<string, unknown> = { ...shape.data };
      delete data.flowId;

      if (shape.sections.subflow) {
        const flowId = randomUUID();
        data.flowId = flowId;
        if (typeof data.title !== 'string' || data.title.trim() === '') data.title = 'Subflow';
        rec.insert('nodes', nodeRow(id, value, shape, data, ts));
        rec.insert('flows', childFlowRow(flowId, id, data, ts));
      } else {
        rec.insert('nodes', nodeRow(id, value, shape, data, ts));
      }
      return this.getNode(id);
    });
  }

  updateNode(input: UpdateNodeInput, actor: Actor = 'user'): NodeRecord {
    const patch = parse(updateNodeSchema, input);
    return this.mutate(actor, 'update_node', (rec) => {
      const node = this.getNode(patch.id);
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
      const ownedFlowId = typeof node.data.flowId === 'string' ? node.data.flowId : null;
      let createdFlow: string | null = null;
      if (shape.sections.subflow && !ownedFlowId) {
        createdFlow = randomUUID();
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
      return this.getNode(node.id);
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
      return moves.map((m) => this.getNode(m.id));
    });
  }

  /** Deletes nodes, their nested nodes, connected edges and any subflows they own, recursively. */
  deleteNodes(ids: string[], actor: Actor = 'user'): { nodeIds: string[]; edgeIds: string[]; flowIds: string[] } {
    const nodeIds = parse(idListSchema, ids);
    return this.mutate(actor, 'delete_nodes', (rec) => {
      for (const id of nodeIds) this.getNode(id);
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
    const event: ChangeEvent = { projectId: this.getMeta().id, history: this.getHistoryState(), ...partial };
    this.emitter.emit('change', event);
  }

  private assertParent(flowId: string, nodeId: string, parentId: string): void {
    if (parentId === nodeId) throw new FlowError('A node cannot be its own parent.');
    let current: NodeRecord | null = this.getNode(parentId);
    if (current.flowId !== flowId) throw new FlowError('Parent node must be in the same flow.');
    const seen = new Set<string>();
    while (current && !seen.has(current.id)) {
      if (current.id === nodeId) throw new FlowError('Parent assignment would create a cycle.');
      seen.add(current.id);
      current = current.parentId ? this.getNode(current.parentId) : null;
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
      const node = this.getNode(nodeId);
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
    if (c.table === 'nodes') nodeIds.add(c.id);
    if (c.table === 'edges') edgeIds.add(c.id);
    if (row && typeof row.flow_id === 'string') flowIds.add(row.flow_id);
  }
  return { flowIds: [...flowIds], nodeIds: [...nodeIds], edgeIds: [...edgeIds] };
}

function describeOp(row: ActivityRow): string {
  const label = row.op.replace(/_/g, ' ');
  return row.actor === 'user' ? label : `${label} (${row.actor === 'ai' ? 'AI' : 'connector'})`;
}
