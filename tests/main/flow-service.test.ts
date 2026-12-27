import { describe, expect, it } from 'vitest';
import { Database } from '../../src/main/db/database';
import { FlowError, FlowService } from '../../src/main/service/flow-service';
import type { ChangeEvent } from '../../src/shared/types';
import { newProject, onCleanup } from './helpers';

describe('FlowService basics', () => {
  it('initializes metadata and one root flow', () => {
    const { service } = newProject('Alpha');
    const meta = service.getMeta();
    expect(meta.name).toBe('Alpha');
    expect(meta.id).toMatch(/^[0-9a-f-]{36}$/);
    const flows = service.listFlows();
    expect(flows).toHaveLength(1);
    expect(flows[0].isRoot).toBe(true);
    expect(service.getRootFlow().name).toBe('Alpha');
  });

  it('reopens an existing file', () => {
    const { db, service, file } = newProject();
    const root = service.getRootFlow();
    service.createNode({ flowId: root.id, type: 'card', data: { title: 'Kept' } });
    db.close();
    const db2 = new Database(file);
    onCleanup(() => db2.close());
    const reopened = new FlowService(db2);
    expect(reopened.getFlow(root.id).nodes.map((n) => n.data.title)).toEqual(['Kept']);
  });

  it('rejects a database that is not a project', () => {
    const { file } = newProject();
    const other = new Database(`${file}.other`);
    onCleanup(() => other.close());
    expect(() => new FlowService(other)).toThrow(FlowError);
  });

  it('generates a distinct id and timestamp per insert', async () => {
    const { service } = newProject();
    const flowId = service.getRootFlow().id;
    const a = service.createNode({ flowId, type: 'default', data: { label: 'a' } });
    await new Promise((r) => setTimeout(r, 5));
    const b = service.createNode({ flowId, type: 'default', data: { label: 'b' } });
    expect(a.id).not.toBe(b.id);
    expect(a.createdAt).not.toBe(b.createdAt);
  });

  it('stores node data as JSON, not double-encoded', () => {
    const { service, db } = newProject();
    const flowId = service.getRootFlow().id;
    const node = service.createNode({ flowId, type: 'card', data: { title: 'Quote " and \\ backslash', body: 'x' } });
    const raw = db.get<{ data: string }>('SELECT data FROM nodes WHERE id = ?', node.id)!;
    expect(JSON.parse(raw.data)).toEqual({ title: 'Quote " and \\ backslash', body: 'x' });
    expect(service.getNode(node.id).data.title).toBe('Quote " and \\ backslash');
  });
});

describe('validation', () => {
  it('rejects unknown node types and unknown fields', () => {
    const { service } = newProject();
    const flowId = service.getRootFlow().id;
    expect(() => service.createNode({ flowId, type: 'nope' as 'card' })).toThrow(/Invalid input/);
    expect(() => service.createNode({ flowId, type: 'card', slug: 'x' } as never)).toThrow(/Invalid input/);
    expect(() => service.updateFlow({ id: flowId, is_root: 0 } as never)).toThrow(/Invalid input/);
  });

  it('rejects non-finite positions', () => {
    const { service } = newProject();
    const flowId = service.getRootFlow().id;
    expect(() => service.createNode({ flowId, type: 'card', x: Number.NaN })).toThrow(FlowError);
  });

  it('reports missing rows as FlowError instead of crashing', () => {
    const { service } = newProject();
    expect(() => service.deleteNodes(['missing'])).toThrow(/not found/);
    expect(() => service.updateNode({ id: 'missing', data: {} })).toThrow(/not found/);
    expect(() => service.getFlow('missing')).toThrow(/not found/);
  });

  it('rejects edges across flows and to missing handles', () => {
    const { service } = newProject();
    const root = service.getRootFlow().id;
    const a = service.createNode({ flowId: root, type: 'card' });
    const sub = service.createNode({ flowId: root, type: 'subflow', data: { title: 'S' } });
    const inner = service.createNode({ flowId: String(sub.data.flowId), type: 'card' });
    expect(() => service.createEdge({ flowId: root, source: a.id, target: inner.id })).toThrow(/not in flow/);
    expect(() => service.createEdge({ flowId: root, source: a.id, target: sub.id, targetHandle: 'zz' })).toThrow(/no target handle/);
    // The old handle ids are gone: there is one handle per side.
    expect(() => service.createEdge({ flowId: root, source: a.id, target: sub.id, targetHandle: 'a' })).toThrow(/no target handle/);
  });

  it('picks default handles when none are given', () => {
    const { service } = newProject();
    const root = service.getRootFlow().id;
    const a = service.createNode({ flowId: root, type: 'card' });
    const b = service.createNode({ flowId: root, type: 'card' });
    const edge = service.createEdge({ flowId: root, source: a.id, target: b.id });
    expect(edge.sourceHandle).toBe('b');
    expect(edge.targetHandle).toBe('t');
  });

  it('lets any handle start or end an edge, whatever the kind', () => {
    const { service } = newProject();
    const root = service.getRootFlow().id;
    const start = service.createNode({ flowId: root, kind: 'start' });
    const sub = service.createNode({ flowId: root, sections: { subflow: true }, data: { title: 'S' } });
    // Top of a subflow to top of a start node, the connection that used to fail.
    const edge = service.createEdge({ flowId: root, source: sub.id, target: start.id, sourceHandle: 't', targetHandle: 't' });
    expect(edge).toMatchObject({ source: sub.id, target: start.id, sourceHandle: 't', targetHandle: 't' });
    // And the other way round.
    expect(service.createEdge({ flowId: root, source: start.id, target: sub.id, sourceHandle: 'l', targetHandle: 'r' })).toMatchObject({ source: start.id, target: sub.id });
  });

  it('prevents parent cycles and cross-flow parents', () => {
    const { service } = newProject();
    const root = service.getRootFlow().id;
    const a = service.createNode({ flowId: root, type: 'card' });
    const b = service.createNode({ flowId: root, type: 'card', parentId: a.id });
    expect(() => service.updateNode({ id: a.id, parentId: b.id })).toThrow(/cycle/);
    expect(() => service.updateNode({ id: a.id, parentId: a.id })).toThrow(/own parent/);
  });
});

describe('subflows', () => {
  it('creates a child flow and keeps names in sync both ways', () => {
    const { service } = newProject();
    const root = service.getRootFlow().id;
    const node = service.createNode({ flowId: root, type: 'subflow', data: { title: 'Billing', body: 'desc' } });
    const childId = String(node.data.flowId);
    const child = service.getFlowRecord(childId);
    expect(child).toMatchObject({ name: 'Billing', parentNodeId: node.id, parentFlowId: root, isRoot: false, description: 'desc' });

    service.updateNode({ id: node.id, data: { title: 'Payments' } });
    expect(service.getFlowRecord(childId).name).toBe('Payments');

    service.updateFlow({ id: childId, name: 'Invoices' });
    expect(service.getNode(node.id).data.title).toBe('Invoices');
  });

  it('ignores attempts to set data.flowId directly', () => {
    const { service } = newProject();
    const root = service.getRootFlow().id;
    const node = service.createNode({ flowId: root, type: 'subflow', data: { title: 'S', flowId: 'hijack' } });
    expect(node.data.flowId).not.toBe('hijack');
    service.updateNode({ id: node.id, data: { flowId: 'hijack' } });
    expect(service.getNode(node.id).data.flowId).toBe(node.data.flowId);
  });

  it('builds the breadcrumb path', () => {
    const { service } = newProject('Root');
    const root = service.getRootFlow().id;
    const l1 = service.createNode({ flowId: root, type: 'subflow', data: { title: 'L1' } });
    const l2 = service.createNode({ flowId: String(l1.data.flowId), type: 'subflow', data: { title: 'L2' } });
    expect(service.getFlowPath(String(l2.data.flowId)).map((f) => f.name)).toEqual(['Root', 'L1', 'L2']);
  });

  it('adds a subflow to an existing node and removes it again with everything inside', () => {
    const { service } = newProject();
    const root = service.getRootFlow().id;
    const card = service.createNode({ flowId: root, data: { title: 'Plain' } });
    expect(card.data.flowId).toBeUndefined();

    const withFlow = service.updateNode({ id: card.id, sections: { subflow: true } });
    const childId = String(withFlow.data.flowId);
    expect(service.getFlowRecord(childId)).toMatchObject({ name: 'Plain', parentNodeId: card.id });

    const inner = service.createNode({ flowId: childId, data: { title: 'Inner' } });
    const nested = service.createNode({ flowId: childId, sections: { subflow: true }, data: { title: 'Deeper' } });
    const deeperFlow = String(nested.data.flowId);
    service.createNode({ flowId: deeperFlow, data: { title: 'Deepest' } });
    service.createEdge({ flowId: childId, source: inner.id, target: nested.id });

    const without = service.updateNode({ id: card.id, sections: { subflow: false } });
    expect(without.data.flowId).toBeUndefined();
    expect(without.data.title).toBe('Plain');
    expect(() => service.getFlowRecord(childId)).toThrow(/not found/);
    expect(() => service.getFlowRecord(deeperFlow)).toThrow(/not found/);
    expect(() => service.getNode(inner.id)).toThrow(/not found/);

    // One undo brings the child flow and its contents back.
    service.undo();
    expect(service.getNode(card.id).data.flowId).toBe(childId);
    expect(service.getFlow(childId).nodes.map((n) => n.id).sort()).toEqual([inner.id, nested.id].sort());
    expect(service.getFlow(childId).edges).toHaveLength(1);
    expect(service.getFlow(deeperFlow).nodes).toHaveLength(1);
  });
});

describe('recursive delete', () => {
  function threeLevels() {
    const p = newProject();
    const { service } = p;
    const root = service.getRootFlow().id;
    const keep = service.createNode({ flowId: root, type: 'card', data: { title: 'keep' } });
    const s1 = service.createNode({ flowId: root, type: 'subflow', data: { title: 'L1' } });
    service.createEdge({ flowId: root, source: keep.id, target: s1.id });
    const f1 = String(s1.data.flowId);
    const a1 = service.createNode({ flowId: f1, type: 'card' });
    const s2 = service.createNode({ flowId: f1, type: 'subflow', data: { title: 'L2' } });
    service.createEdge({ flowId: f1, source: a1.id, target: s2.id });
    const f2 = String(s2.data.flowId);
    const s3 = service.createNode({ flowId: f2, type: 'subflow', data: { title: 'L3' } });
    const f3 = String(s3.data.flowId);
    const deep = service.createNode({ flowId: f3, type: 'card', data: { title: 'deep' } });
    const nested = service.createNode({ flowId: f3, type: 'card', parentId: deep.id });
    return { ...p, root, keep, s1, f1, f2, f3, deep, nested };
  }

  it('removes a three-level nest with no orphans', () => {
    const { service, db, root, keep, s1 } = threeLevels();
    const result = service.deleteNodes([s1.id]);
    expect(result.flowIds).toHaveLength(3);
    expect(service.listFlows().map((f) => f.id)).toEqual([root]);
    expect(db.get<{ c: number }>('SELECT COUNT(*) AS c FROM nodes')!.c).toBe(1);
    expect(db.get<{ c: number }>('SELECT COUNT(*) AS c FROM edges')!.c).toBe(0);
    expect(service.getFlow(root).nodes.map((n) => n.id)).toEqual([keep.id]);
    expect(db.all('PRAGMA foreign_key_check')).toEqual([]);
  });

  it('undo restores every level exactly; redo removes it again', () => {
    const { service, db, s1, f3, deep, nested } = threeLevels();
    const before = {
      nodes: db.all('SELECT * FROM nodes ORDER BY id'),
      edges: db.all('SELECT * FROM edges ORDER BY id'),
      flows: db.all('SELECT * FROM flows ORDER BY id'),
    };
    service.deleteNodes([s1.id]);
    expect(service.undo()).not.toBeNull();
    expect({
      nodes: db.all('SELECT * FROM nodes ORDER BY id'),
      edges: db.all('SELECT * FROM edges ORDER BY id'),
      flows: db.all('SELECT * FROM flows ORDER BY id'),
    }).toEqual(before);
    expect(service.getFlow(f3).nodes.map((n) => n.id)).toEqual([deep.id, nested.id]);
    expect(db.all('PRAGMA foreign_key_check')).toEqual([]);

    service.redo();
    expect(service.listFlows()).toHaveLength(1);
  });

  it('deletes nested child nodes and their edges', () => {
    const { service } = newProject();
    const root = service.getRootFlow().id;
    const parent = service.createNode({ flowId: root, type: 'card' });
    const child = service.createNode({ flowId: root, type: 'card', parentId: parent.id });
    const other = service.createNode({ flowId: root, type: 'card' });
    service.createEdge({ flowId: root, source: child.id, target: other.id });
    service.deleteNodes([parent.id]);
    expect(service.getFlow(root).nodes.map((n) => n.id)).toEqual([other.id]);
    expect(service.getFlow(root).edges).toEqual([]);
  });
});

describe('undo / redo and activity', () => {
  it('undoes and redoes in order across actors', () => {
    const { service } = newProject();
    const root = service.getRootFlow().id;
    const user = service.createNode({ flowId: root, type: 'card', data: { title: 'user' } }, 'user');
    const ai = service.createNode({ flowId: root, type: 'card', data: { title: 'ai' } }, 'ai');
    expect(service.getHistoryState()).toMatchObject({ canUndo: true, canRedo: false, undoLabel: 'create node (AI)' });

    expect(service.undo()!.actor).toBe('ai');
    expect(service.getFlow(root).nodes.map((n) => n.id)).toEqual([user.id]);
    expect(service.undo()!.actor).toBe('user');
    expect(service.getFlow(root).nodes).toEqual([]);
    expect(service.undo()).toBeNull();

    service.redo();
    service.redo();
    expect(service.getFlow(root).nodes.map((n) => n.id).sort()).toEqual([user.id, ai.id].sort());
    expect(service.redo()).toBeNull();
  });

  it('a new change clears the redo stack', () => {
    const { service } = newProject();
    const root = service.getRootFlow().id;
    service.createNode({ flowId: root, type: 'card' });
    service.undo();
    expect(service.getHistoryState().canRedo).toBe(true);
    service.createNode({ flowId: root, type: 'card' });
    expect(service.getHistoryState().canRedo).toBe(false);
  });

  it('records a multi-node drag as one step', () => {
    const { service } = newProject();
    const root = service.getRootFlow().id;
    const a = service.createNode({ flowId: root, type: 'card', x: 0, y: 0 });
    const b = service.createNode({ flowId: root, type: 'card', x: 10, y: 10 });
    service.moveNodes([
      { id: a.id, x: 100, y: 100 },
      { id: b.id, x: 200, y: 200, width: 300, height: 150 },
    ]);
    expect(service.getNode(b.id)).toMatchObject({ x: 200, width: 300, height: 150 });
    service.undo();
    expect(service.getNode(a.id)).toMatchObject({ x: 0, y: 0 });
    expect(service.getNode(b.id)).toMatchObject({ x: 10, y: 10, width: null });
  });

  it('logs actor and op in the activity table', () => {
    const { service } = newProject();
    const root = service.getRootFlow().id;
    service.createNode({ flowId: root, type: 'card' }, 'ai');
    const [entry] = service.listActivity();
    expect(entry).toMatchObject({ actor: 'ai', op: 'create_node', undone: false, flowIds: [root] });
  });

  it('viewport saves are not undo steps', () => {
    const { service } = newProject();
    const root = service.getRootFlow().id;
    service.setViewport(root, { x: 1, y: 2, zoom: 1.5 });
    expect(service.getRootFlow().viewport).toEqual({ x: 1, y: 2, zoom: 1.5 });
    expect(service.getHistoryState().canUndo).toBe(false);
  });
});

describe('change events', () => {
  it('emits one event per mutation with affected ids', () => {
    const { service } = newProject();
    const events: ChangeEvent[] = [];
    service.onChange((e) => events.push(e));
    const root = service.getRootFlow().id;
    const node = service.createNode({ flowId: root, type: 'subflow', data: { title: 'S' } }, 'ai');
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ actor: 'ai', op: 'create_node', nodeIds: [node.id], projectId: service.getMeta().id });
    expect(events[0].flowIds).toEqual(expect.arrayContaining([root, String(node.data.flowId)]));
    expect(events[0].history.canUndo).toBe(true);

    service.undo('user');
    expect(events[1]).toMatchObject({ op: 'undo', actor: 'user' });
  });

  it('emits nothing for failed mutations', () => {
    const { service } = newProject();
    const events: ChangeEvent[] = [];
    service.onChange((e) => events.push(e));
    expect(() => service.deleteNodes(['missing'])).toThrow();
    expect(events).toEqual([]);
  });
});

describe('node kinds, templates and sections', () => {
  it('defaults to a process card and lets a template bring its sections', () => {
    const { service } = newProject();
    const root = service.getRootFlow().id;
    expect(service.createNode({ flowId: root })).toMatchObject({ kind: 'process', template: 'card', sections: { header: true, body: true, subflow: false } });
    expect(service.createNode({ flowId: root, kind: 'decision', template: 'compact' })).toMatchObject({
      kind: 'decision',
      template: 'compact',
      sections: { header: false, body: true, subflow: false },
    });
    // Explicit sections win over the template.
    expect(service.createNode({ flowId: root, template: 'compact', sections: { header: true } }).sections).toEqual({ header: true, body: true, subflow: false });
  });

  it('maps the old node types to a kind, template and sections', () => {
    const { service } = newProject();
    const root = service.getRootFlow().id;
    const make = (type: 'input' | 'output' | 'source' | 'card' | 'default' | 'subflow', data: Record<string, unknown> = {}) => service.createNode({ flowId: root, type, data });
    expect(make('card', { title: 'T' })).toMatchObject({ kind: 'process', template: 'card' });
    expect(make('default', { label: 'L' })).toMatchObject({ kind: 'process', template: 'compact', sections: { header: false, body: true }, data: { body: 'L' } });
    expect(make('input')).toMatchObject({ kind: 'input', template: 'compact' });
    expect(make('output')).toMatchObject({ kind: 'output', template: 'compact' });
    expect(make('source')).toMatchObject({ kind: 'start', template: 'card' });
    expect(make('subflow', { title: 'S' })).toMatchObject({ kind: 'process', template: 'card', sections: { subflow: true } });
  });

  it('changes kind, template and sections on update, and keeps hidden content', () => {
    const { service } = newProject();
    const root = service.getRootFlow().id;
    const node = service.createNode({ flowId: root, data: { title: 'T', body: 'B' } });
    const updated = service.updateNode({ id: node.id, kind: 'stop', template: 'compact', sections: { header: false } });
    expect(updated).toMatchObject({ kind: 'stop', template: 'compact', sections: { header: false, body: true, subflow: false }, data: { title: 'T', body: 'B' } });
    service.undo();
    expect(service.getNode(node.id)).toMatchObject({ kind: 'process', template: 'card', sections: { header: true } });
  });

  it('rejects unknown kinds and templates', () => {
    const { service } = newProject();
    const root = service.getRootFlow().id;
    expect(() => service.createNode({ flowId: root, kind: 'nope' })).toThrow(/Invalid input/);
    expect(() => service.createNode({ flowId: root, template: 'nope' })).toThrow(/Invalid input/);
  });

  it('stores kind colour overrides in the project file', () => {
    const { service } = newProject();
    expect(service.getKindColors().decision).toBe('#fd7e14');
    expect(service.setKindColors({ decision: '#112233' }).decision).toBe('#112233');
    expect(service.getKindColors().start).toBe('#198754');
    // Setting a kind back to its default drops the override.
    expect(service.setKindColors({ decision: '#FD7E14' }).decision).toBe('#fd7e14');
    expect(() => service.setKindColors({ decision: 'red' })).toThrow(/Invalid input/);
    expect(() => service.setKindColors({ nope: '#112233' })).toThrow(/Invalid input/);
  });
});

describe('edges', () => {
  it('updates labels and types without touching handles', () => {
    const { service } = newProject();
    const root = service.getRootFlow().id;
    const a = service.createNode({ flowId: root, type: 'card' });
    const b = service.createNode({ flowId: root, type: 'card' });
    const edge = service.createEdge({ flowId: root, source: a.id, target: b.id, targetHandle: 'r' });
    expect(service.updateEdge({ id: edge.id, label: 'calls', type: 'step' })).toMatchObject({ label: 'calls', type: 'step', targetHandle: 'r' });
    service.updateNode({ id: b.id, kind: 'stop', template: 'compact' });
    expect(service.getEdge(edge.id).targetHandle).toBe('r');
  });

  it('deleteEdges removes only edges', () => {
    const { service } = newProject();
    const root = service.getRootFlow().id;
    const a = service.createNode({ flowId: root, type: 'card' });
    const b = service.createNode({ flowId: root, type: 'card' });
    const edge = service.createEdge({ flowId: root, source: a.id, target: b.id });
    service.deleteEdges([edge.id]);
    expect(service.getFlow(root)).toMatchObject({ edges: [] });
    expect(service.getFlow(root).nodes).toHaveLength(2);
  });
});

describe('search', () => {
  it('finds nodes by text across flows, case-insensitively, with LIKE characters escaped', () => {
    const { service } = newProject();
    const root = service.getRootFlow().id;
    const sub = service.createNode({ flowId: root, type: 'subflow', data: { title: 'Sub' } });
    service.createNode({ flowId: String(sub.data.flowId), type: 'card', data: { title: 'Payment Gateway', body: '100% uptime' } });
    service.createNode({ flowId: root, type: 'default', data: { label: 'unrelated' } });
    const hits = service.search('gateway');
    expect(hits).toHaveLength(1);
    expect(hits[0]).toMatchObject({ flowName: 'Sub', text: 'Payment Gateway', kind: 'process' });
    expect(service.search('100%')).toHaveLength(1);
    // Unescaped, "1%e" would act as a wildcard and match "100% uptime".
    expect(service.search('1%e')).toHaveLength(0);
  });
});
