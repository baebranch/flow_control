import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { computeLayout, applyLayout } from '../../src/main/service/layout';
import { toMermaid, toOutline } from '../../src/main/mcp/describe';
import { ProjectManager } from '../../src/main/project-manager';
import { newProject, onCleanup, tempDir } from './helpers';

describe('layout', () => {
  it('places connected nodes in ranks and ignores nested nodes', () => {
    const nodes = [
      { id: 'a', parentId: null, width: 100, height: 50 },
      { id: 'b', parentId: null, width: 100, height: 50 },
      { id: 'c', parentId: 'a', width: 20, height: 20 },
    ];
    const result = computeLayout(nodes, [{ source: 'c', target: 'b' }]);
    expect(result.map((r) => r.id)).toEqual(['a', 'b']);
    const [a, b] = result;
    expect(b.y).toBeGreaterThan(a.y);
  });

  it('applies as a single undo step', () => {
    const { service } = newProject();
    const root = service.getRootFlow().id;
    const a = service.createNode({ flowId: root, type: 'card', x: 0, y: 0 });
    const b = service.createNode({ flowId: root, type: 'card', x: 0, y: 0 });
    service.createEdge({ flowId: root, source: a.id, target: b.id });
    expect(applyLayout(service, root, 'user').moved).toBe(2);
    expect(service.getNode(b.id).y).toBeGreaterThan(service.getNode(a.id).y);
    expect(service.getHistoryState().undoLabel).toBe('apply layout');
    service.undo();
    expect(service.getNode(b.id)).toMatchObject({ x: 0, y: 0 });
  });
});

describe('describe', () => {
  it('renders mermaid with escaped labels, subgraphs and an id map', () => {
    const { service } = newProject('Sys');
    const root = service.getRootFlow().id;
    const a = service.createNode({ flowId: root, type: 'card', data: { title: 'Say "hi"' } });
    service.createNode({ flowId: root, type: 'default', parentId: a.id, data: { label: 'child' } });
    const s = service.createNode({ flowId: root, type: 'subflow', data: { title: 'Sub' } });
    service.createEdge({ flowId: root, source: a.id, target: s.id, label: 'go' });
    const text = toMermaid(service.getFlow(root));
    expect(text).toContain('Say #quot;hi#quot;');
    expect(text).toContain('subgraph n1_group');
    expect(text).toContain('[["Sub (subflow)"]]');
    service.createNode({ flowId: root, kind: 'decision', data: { title: 'Ok?' } });
    expect(toMermaid(service.getFlow(root))).toContain('{"Ok?"}');
    expect(text).toContain(`n1=${a.id}`);
    const outline = toOutline(service.getFlow(root));
    expect(outline).toContain('inside "Say "hi""');
    expect(outline).toContain(`opens flow ${String(s.data.flowId)}`);
  });
});

describe('ProjectManager', () => {
  function pm() {
    const m = new ProjectManager(path.join(tempDir(), 'projects'));
    onCleanup(() => m.closeAll());
    return m;
  }

  it('creates projects in the library with unique file names', () => {
    const m = pm();
    const a = m.create({ name: 'Same' });
    const b = m.create({ name: 'Same' });
    expect(path.basename(a.filePath)).toBe('same.flow');
    expect(path.basename(b.filePath)).toBe('same-2.flow');
    expect(a.id).not.toBe(b.id);
  });

  it('returns the existing session when the same file is opened twice', () => {
    const m = pm();
    const a = m.create({ name: 'Once' });
    expect(m.open(a.filePath)).toBe(a);
    expect(m.open(a.filePath.toUpperCase() === a.filePath ? a.filePath : path.resolve(a.filePath))).toBe(a);
    expect(m.list()).toHaveLength(1);
  });

  it('closes cleanly and reopens with data intact', () => {
    const m = pm();
    const a = m.create({ name: 'Persist' });
    const root = a.service.getRootFlow().id;
    a.service.createNode({ flowId: root, type: 'card', data: { title: 'stay' } });
    m.close(a.id);
    expect(m.list()).toHaveLength(0);
    expect(fs.existsSync(`${a.filePath}-wal`) ? fs.statSync(`${a.filePath}-wal`).size : 0).toBe(0);
    const again = m.open(a.filePath);
    expect(again.id).toBe(a.id);
    expect(again.service.getFlow(root).nodes[0].data.title).toBe('stay');
  });

  it('save as copies to a new file with a new project id', () => {
    const m = pm();
    const a = m.create({ name: 'Orig' });
    a.service.createNode({ flowId: a.service.getRootFlow().id, type: 'card' });
    const target = path.join(tempDir(), 'copy');
    const copy = m.saveAs(a.id, target);
    expect(copy.filePath).toBe(`${target}.flow`);
    expect(copy.id).not.toBe(a.id);
    expect(copy.service.getFlow(copy.service.getRootFlow().id).nodes).toHaveLength(1);
  });

  it('creates at an explicit path and refuses to open non-projects', () => {
    const m = pm();
    const dir = tempDir();
    const s = m.create({ name: 'There' }, path.join(dir, 'there'));
    expect(s.filePath).toBe(path.join(dir, 'there.flow'));
    const junk = path.join(dir, 'junk.flow');
    fs.writeFileSync(junk, 'not sqlite');
    expect(() => m.open(junk)).toThrow();
    expect(() => m.open(path.join(dir, 'missing.flow'))).toThrow(/not found/);
  });
});
