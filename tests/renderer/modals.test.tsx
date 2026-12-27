import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { ReactFlowProvider } from '@xyflow/react';
import type { ReactNode } from 'react';
import NewNodeModal from '../../src/renderer/src/designer/new_modal';
import EditNodeModal from '../../src/renderer/src/designer/edit_modal';
import { createDesignerStore, DesignerContext, type DesignerStore } from '../../src/renderer/src/designer/store';
import { fakeApi } from './fake-api';

// The WYSIWYG editor (MDXEditor/Lexical) can't be driven in jsdom. Swap in a textarea with the same props and labelling,
// so these tests still cover what the modals save. The real editor is covered by the e2e tests.
vi.mock('../../src/renderer/src/designer/markdown_editor', () => ({
  default: ({ id, labelId, value, onChange }: { id: string; labelId: string; value: string; onChange: (v: string) => void }) => (
    <textarea id={id} aria-labelledby={labelId} value={value} onChange={(e) => onChange(e.target.value)} />
  ),
}));

const opened: ReturnType<typeof fakeApi>[] = [];
afterEach(() => opened.splice(0).forEach((f) => f.close()));

async function setup() {
  const f = fakeApi();
  opened.push(f);
  const store = createDesignerStore(f.api);
  f.api.onChanged((e) => void store.getState().handleChange(e));
  const ctx = await f.api.getContext();
  if (ctx.view !== 'project') throw new Error();
  await store.getState().init(ctx.project, null);
  const wrap = (ui: ReactNode) => (
    <DesignerContext.Provider value={{ store, api: f.api }}>
      <ReactFlowProvider>{ui}</ReactFlowProvider>
    </DesignerContext.Provider>
  );
  return { ...f, store, wrap };
}

function pickKind(name: string) {
  fireEvent.click(screen.getByLabelText('Kind'));
  fireEvent.click(screen.getByRole('option', { name }));
}

function fieldByLabel(label: string): HTMLInputElement | HTMLTextAreaElement {
  return screen.getByLabelText(label) as HTMLInputElement;
}

describe('NewNodeModal', () => {
  it('shows the fields of the chosen type and creates the node in the current flow', async () => {
    const { wrap, service, store } = await setup();
    const onClose = vi.fn();
    render(wrap(<NewNodeModal show parentId={null} onClose={onClose} />));

    expect(fieldByLabel('title')).toBeTruthy();
    pickKind('Decision');
    fireEvent.change(screen.getByLabelText('Template'), { target: { value: 'compact' } });
    // The compact template starts without a header.
    expect(screen.queryByLabelText('title')).toBeNull();
    // The body is a Markdown field, so its (lazily loaded) editor appears asynchronously.
    fireEvent.change(await screen.findByLabelText('body'), { target: { value: 'Hello "world"' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create' }));

    await waitFor(() => expect(onClose).toHaveBeenCalled());
    const [node] = service.getFlow(service.getRootFlow().id).nodes;
    expect(node).toMatchObject({ kind: 'decision', template: 'compact', sections: { header: false, body: true, subflow: false }, data: { body: 'Hello "world"' }, parentId: null });
    await waitFor(() => expect(store.getState().nodes).toHaveLength(1));
  });

  it('will not create a node without a header or a body, and says why', async () => {
    const { wrap, service } = await setup();
    const onClose = vi.fn();
    render(wrap(<NewNodeModal show parentId={null} onClose={onClose} />));
    fireEvent.click(screen.getByLabelText('Header'));
    fireEvent.click(screen.getByLabelText('Body'));
    expect(screen.getByTestId('no-content-warning')).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Create' }) as HTMLButtonElement).disabled).toBe(true);
    expect(onClose).not.toHaveBeenCalled();
    expect(service.getFlow(service.getRootFlow().id).nodes).toHaveLength(0);
    fireEvent.click(screen.getByLabelText('Header'));
    expect(screen.queryByTestId('no-content-warning')).toBeNull();
  });

  it('creates a nested node inside the parent', async () => {
    const { wrap, service, store } = await setup();
    const parent = service.createNode({ flowId: service.getRootFlow().id, type: 'card', data: { title: 'Parent' } });
    await waitFor(() => expect(store.getState().nodes).toHaveLength(1));
    const onClose = vi.fn();
    render(wrap(<NewNodeModal show parentId={parent.id} onClose={onClose} />));
    expect(screen.getByText('Inside: Parent')).toBeTruthy();
    fireEvent.change(fieldByLabel('title'), { target: { value: 'Child' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create' }));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    const child = service.getFlow(service.getRootFlow().id).nodes.find((n) => n.data.title === 'Child');
    expect(child?.parentId).toBe(parent.id);
  });

  it('creates a subflow with its child flow', async () => {
    const { wrap, service } = await setup();
    render(wrap(<NewNodeModal show parentId={null} onClose={() => undefined} />));
    fireEvent.click(screen.getByLabelText('Subflow'));
    fireEvent.change(fieldByLabel('title'), { target: { value: 'Billing' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create' }));
    await waitFor(() => expect(service.listFlows().map((f) => f.name)).toContain('Billing'));
  });
});

describe('EditNodeModal', () => {
  async function withNode(type: string, data: Record<string, unknown>) {
    const s = await setup();
    const node = s.service.createNode({ flowId: s.service.getRootFlow().id, type: type as 'card', data });
    await waitFor(() => expect(s.store.getState().nodes).toHaveLength(1));
    return { ...s, node, store: s.store as DesignerStore };
  }

  it('prefills fields, hides flowId and saves edits', async () => {
    const { wrap, service, node } = await withNode('card', { title: 'Old', body: 'B' });
    const onClose = vi.fn();
    render(wrap(<EditNodeModal nodeId={node.id} onClose={onClose} />));
    expect(fieldByLabel('title').value).toBe('Old');
    fireEvent.change(fieldByLabel('title'), { target: { value: 'New' } });
    fireEvent.click(screen.getByRole('button', { name: 'Update' }));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(service.getNode(node.id).data).toMatchObject({ title: 'New', body: 'B' });
  });

  it('changes the kind and template', async () => {
    const { wrap, service, node } = await withNode('card', { title: 'T' });
    render(wrap(<EditNodeModal nodeId={node.id} onClose={() => undefined} />));
    pickKind('Stop');
    fireEvent.change(screen.getByLabelText('Template'), { target: { value: 'compact' } });
    fireEvent.click(screen.getByRole('button', { name: 'Update' }));
    await waitFor(() => expect(service.getNode(node.id)).toMatchObject({ kind: 'stop', template: 'compact' }));
    // Changing the template leaves the sections alone.
    expect(service.getNode(node.id).sections).toEqual({ header: true, body: true, subflow: false });
  });

  it('hides a section without losing its content', async () => {
    const { wrap, service, node } = await withNode('card', { title: 'T', body: 'keep me' });
    render(wrap(<EditNodeModal nodeId={node.id} onClose={() => undefined} />));
    fireEvent.click(screen.getByLabelText('Body'));
    expect(screen.queryByLabelText('body')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Update' }));
    await waitFor(() => expect(service.getNode(node.id).sections.body).toBe(false));
    expect(service.getNode(node.id).data.body).toBe('keep me');
  });

  it('adds a subflow to an existing node, and warns before removing it', async () => {
    const { wrap, service, node } = await withNode('card', { title: 'T' });
    const first = render(wrap(<EditNodeModal nodeId={node.id} onClose={() => undefined} />));
    fireEvent.click(screen.getByLabelText('Subflow'));
    fireEvent.click(screen.getByRole('button', { name: 'Update' }));
    await waitFor(() => expect(typeof service.getNode(node.id).data.flowId).toBe('string'));
    first.unmount();

    render(wrap(<EditNodeModal nodeId={node.id} onClose={() => undefined} />));
    expect(screen.queryByTestId('subflow-removal-warning')).toBeNull();
    fireEvent.click(screen.getByLabelText('Subflow'));
    expect(screen.getByTestId('subflow-removal-warning')).toBeTruthy();
  });

  it('never shows flowId', async () => {
    const { wrap, node } = await withNode('subflow', { title: 'S' });
    render(wrap(<EditNodeModal nodeId={node.id} onClose={() => undefined} />));
    expect(screen.queryByLabelText('flowId')).toBeNull();
  });
});
