import { afterEach, describe, expect, it, vi } from 'vitest';
import { createDesignerStore, HIGHLIGHT_MS } from '../../src/renderer/src/designer/store';
import { fakeApi } from './fake-api';

const opened: ReturnType<typeof fakeApi>[] = [];
afterEach(() => {
  vi.useRealTimers();
  opened.splice(0).forEach((f) => f.close());
});

async function setup() {
  const f = fakeApi();
  opened.push(f);
  const store = createDesignerStore(f.api, { viewportDebounceMs: 10 });
  const off = f.api.onChanged((e) => void store.getState().handleChange(e));
  const context = await f.api.getContext();
  if (context.view !== 'project') throw new Error('expected project');
  await store.getState().init(context.project, null);
  return { ...f, store, off };
}

describe('designer store', () => {
  it('loads the root flow on init', async () => {
    const { store, service } = await setup();
    expect(store.getState().path.map((p) => p.id)).toEqual([service.getRootFlow().id]);
    expect(store.getState().loading).toBe(false);
  });

  it('falls back to the root flow when the remembered flow is gone', async () => {
    const f = fakeApi();
    opened.push(f);
    const store = createDesignerStore(f.api);
    const ctx = await f.api.getContext();
    if (ctx.view !== 'project') throw new Error();
    await store.getState().init(ctx.project, 'deleted-flow');
    expect(store.getState().currentFlow()?.isRoot).toBe(true);
  });

  it('navigates into nested subflows with an exact breadcrumb and back', async () => {
    const { store, service } = await setup();
    const root = service.getRootFlow().id;
    const s1 = service.createNode({ flowId: root, type: 'subflow', data: { title: 'L1' } });
    const s2 = service.createNode({ flowId: String(s1.data.flowId), type: 'subflow', data: { title: 'L2' } });
    await store.getState().openFlow(String(s1.data.flowId));
    await store.getState().openFlow(String(s2.data.flowId));
    expect(store.getState().path.map((p) => p.name)).toEqual(['Renderer', 'L1', 'L2']);
    await store.getState().openFlow(root);
    expect(store.getState().path.map((p) => p.name)).toEqual(['Renderer']);
    await store.getState().back();
    expect(store.getState().path.map((p) => p.name)).toEqual(['Renderer', 'L1', 'L2']);
    await store.getState().back();
    expect(store.getState().currentFlow()?.name).toBe('L1');
  });

  it('changes flowVersion only when a different flow is shown', async () => {
    const { store, service } = await setup();
    const v0 = store.getState().flowVersion;
    await store.getState().reload();
    expect(store.getState().flowVersion).toBe(v0);
    const s = service.createNode({ flowId: service.getRootFlow().id, type: 'subflow', data: { title: 'X' } });
    await store.getState().openFlow(String(s.data.flowId));
    expect(store.getState().flowVersion).toBe(v0 + 1);
  });

  it('persists a multi-node drag as one moveNodes call', async () => {
    const { store, service, callsTo } = await setup();
    const root = service.getRootFlow().id;
    const a = service.createNode({ flowId: root, type: 'card' });
    const b = service.createNode({ flowId: root, type: 'card' });
    await store.getState().persistDrag([
      { id: a.id, position: { x: 10, y: 20 } },
      { id: b.id, position: { x: 30, y: 40 } },
    ]);
    expect(callsTo('moveNodes')).toHaveLength(1);
    expect(service.getNode(b.id)).toMatchObject({ x: 30, y: 40 });
    expect(service.listActivity()[0].op).toBe('move_nodes');
  });

  it('persists a resize with position and size', async () => {
    const { store, service } = await setup();
    const a = service.createNode({ flowId: service.getRootFlow().id, type: 'card' });
    await store.getState().persistResize(a.id, { x: 5, y: 6, width: 300, height: 200 });
    expect(service.getNode(a.id)).toMatchObject({ x: 5, y: 6, width: 300, height: 200 });
  });

  it('debounces viewport saves', async () => {
    const { store, service, callsTo } = await setup();
    store.getState().persistViewport({ x: 1, y: 1, zoom: 1 });
    store.getState().persistViewport({ x: 2, y: 2, zoom: 1 });
    store.getState().persistViewport({ x: 3, y: 3, zoom: 2 });
    await new Promise((r) => setTimeout(r, 40));
    expect(callsTo('setViewport')).toHaveLength(1);
    expect(service.getRootFlow().viewport).toEqual({ x: 3, y: 3, zoom: 2 });
  });

  it('reloads on change events for the current flow and keeps selection', async () => {
    const { store, service } = await setup();
    const root = service.getRootFlow().id;
    const a = service.createNode({ flowId: root, type: 'card', data: { title: 'A' } });
    await store.getState().reload();
    store.setState({ nodes: store.getState().nodes.map((n) => ({ ...n, selected: true })) });
    service.updateNode({ id: a.id, data: { title: 'A2' } }, 'ai');
    await vi.waitFor(() => expect(store.getState().nodes[0].data.fields.title).toBe('A2'));
    expect(store.getState().nodes[0].selected).toBe(true);
    expect(store.getState().history.canUndo).toBe(true);
  });

  it('highlights nodes changed by the AI and clears the highlight later', async () => {
    const { store, service } = await setup();
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const node = service.createNode({ flowId: service.getRootFlow().id, type: 'card' }, 'ai');
    await vi.waitFor(() => expect(store.getState().nodes.find((n) => n.id === node.id)?.className).toBe('ai-highlight'));
    vi.advanceTimersByTime(HIGHLIGHT_MS + 10);
    expect(store.getState().highlighted).toEqual([]);
    expect(store.getState().nodes.find((n) => n.id === node.id)?.className).toBeUndefined();
  });

  it('does not highlight user edits', async () => {
    const { store, service } = await setup();
    service.createNode({ flowId: service.getRootFlow().id, type: 'card' }, 'user');
    await vi.waitFor(() => expect(store.getState().nodes).toHaveLength(1));
    expect(store.getState().highlighted).toEqual([]);
  });

  it('walks up when the current flow is deleted elsewhere', async () => {
    const { store, service } = await setup();
    const s = service.createNode({ flowId: service.getRootFlow().id, type: 'subflow', data: { title: 'Gone' } });
    await store.getState().openFlow(String(s.data.flowId));
    service.deleteNodes([s.id], 'ai');
    await vi.waitFor(() => expect(store.getState().currentFlow()?.isRoot).toBe(true));
  });

  it('deletes nodes first and skips edges the node delete already removed', async () => {
    const { store, service, callsTo } = await setup();
    const root = service.getRootFlow().id;
    const a = service.createNode({ flowId: root, type: 'card' });
    const b = service.createNode({ flowId: root, type: 'card' });
    const c = service.createNode({ flowId: root, type: 'card' });
    const ab = service.createEdge({ flowId: root, source: a.id, target: b.id });
    const bc = service.createEdge({ flowId: root, source: b.id, target: c.id });
    await store.getState().deleteElements([a.id], [ab.id, bc.id]);
    expect(callsTo('deleteNodes')).toHaveLength(1);
    expect(callsTo('deleteEdges')[0].args[0]).toEqual([bc.id]);
    expect(store.getState().error).toBeNull();
    expect(service.getFlow(root).edges).toEqual([]);
  });

  it('shows service errors and resyncs instead of throwing', async () => {
    const { store } = await setup();
    await store.getState().persistDrag([{ id: 'missing', position: { x: 0, y: 0 } }]);
    expect(store.getState().error).toMatch(/not found/);
  });

  it('undo and redo go through the API and update history', async () => {
    const { store, service } = await setup();
    service.createNode({ flowId: service.getRootFlow().id, type: 'card' });
    await vi.waitFor(() => expect(store.getState().nodes).toHaveLength(1));
    await store.getState().undo();
    await vi.waitFor(() => expect(store.getState().nodes).toHaveLength(0));
    expect(store.getState().history).toMatchObject({ canUndo: false, canRedo: true });
    await store.getState().redo();
    await vi.waitFor(() => expect(store.getState().nodes).toHaveLength(1));
  });
});
