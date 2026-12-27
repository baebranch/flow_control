// In-memory FlowApi backed by the real FlowService, so renderer tests exercise real behaviour.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Database } from '../../src/main/db/database';
import { FlowService } from '../../src/main/service/flow-service';
import { applyLayout } from '../../src/main/service/layout';
import type { FlowApi } from '../../src/shared/api';
import type { ChangeEvent } from '../../src/shared/types';

export function fakeApi() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fc-renderer-'));
  const db = new Database(path.join(dir, 'p.flow'));
  const service = FlowService.initialize(db, { name: 'Renderer' });
  const listeners = new Set<(e: ChangeEvent) => void>();
  service.onChange((e) => listeners.forEach((l) => l(e)));
  const calls: { method: string; args: unknown[] }[] = [];

  const wrap =
    <A extends unknown[], R>(method: string, fn: (...args: A) => R) =>
    async (...args: A): Promise<Awaited<R>> => {
      calls.push({ method, args });
      return await fn(...args);
    };

  const api = {
    getContext: wrap('getContext', () => ({ view: 'project', project: { ...service.getMeta(), filePath: 'p.flow' }, lastFlowId: null }) as const),
    listRecent: wrap('listRecent', () => []),
    createProject: wrap('createProject', () => undefined),
    createProjectAs: wrap('createProjectAs', () => false),
    openProjectDialog: wrap('openProjectDialog', () => false),
    openProjectPath: wrap('openProjectPath', () => undefined),
    removeRecent: wrap('removeRecent', () => undefined),
    showPicker: wrap('showPicker', () => undefined),
    getMeta: wrap('getMeta', () => service.getMeta()),
    updateMeta: wrap('updateMeta', (i) => service.updateMeta(i)),
    saveProjectAs: wrap('saveProjectAs', () => false),
    listFlows: wrap('listFlows', () => service.listFlows()),
    getRootFlow: wrap('getRootFlow', () => service.getRootFlow()),
    getFlow: wrap('getFlow', (id: string) => service.getFlow(id)),
    getFlowPath: wrap('getFlowPath', (id: string) => service.getFlowPath(id)),
    updateFlow: wrap('updateFlow', (i) => service.updateFlow(i)),
    setViewport: wrap('setViewport', (id: string, vp) => service.setViewport(id, vp)),
    setLastFlow: wrap('setLastFlow', () => undefined),
    createNode: wrap('createNode', (i) => service.createNode(i)),
    updateNode: wrap('updateNode', (i) => service.updateNode(i)),
    moveNodes: wrap('moveNodes', (i) => service.moveNodes(i)),
    deleteNodes: wrap('deleteNodes', (ids: string[]) => service.deleteNodes(ids)),
    createEdge: wrap('createEdge', (i) => service.createEdge(i)),
    updateEdge: wrap('updateEdge', (i) => service.updateEdge(i)),
    deleteEdges: wrap('deleteEdges', (ids: string[]) => service.deleteEdges(ids)),
    applyLayout: wrap('applyLayout', (id: string) => {
      applyLayout(service, id, 'user');
    }),
    getLayoutSettings: wrap('getLayoutSettings', (id?: string) => service.getLayoutSettings(id)),
    setLayoutSettings: wrap('setLayoutSettings', (i, id?: string) => service.setLayoutSettings(i, id)),
    importFlow: wrap('importFlow', (i) => service.importFlow(i)),
    exportFlow: wrap('exportFlow', (id?: string, o?) => service.exportFlow(id, o)),
    chooseFlowFile: wrap('chooseFlowFile', () => null),
    linkSubflow: wrap('linkSubflow', (i) => service.linkSubflow(i)),
    copyFileAsSubflow: wrap('copyFileAsSubflow', (i) => service.copyFileAsSubflow(i)),
    embedLink: wrap('embedLink', (id: string) => service.embedLink(id)),
    attachFile: wrap('attachFile', (i) => service.attachFile(i)),
    refreshImports: wrap('refreshImports', () => service.refreshImports()),
    detachImport: wrap('detachImport', (i) => service.detachImport(i)),
    search: wrap('search', (q: string) => service.search(q)),
    getKindColors: wrap('getKindColors', () => service.getKindColors()),
    setKindColors: wrap('setKindColors', (c) => service.setKindColors(c)),
    getHistoryState: wrap('getHistoryState', () => service.getHistoryState()),
    undo: wrap('undo', () => service.undo() !== null),
    redo: wrap('redo', () => service.redo() !== null),
    getSettings: wrap('getSettings', () => ({ colorMode: 'system' as const, keepInTray: true, traySupported: true, mcp: { enabled: false, port: 47615, authEnabled: false, token: null, allowedOrigins: [] } })),
    updateSettings: wrap('updateSettings', () => ({ colorMode: 'system' as const, keepInTray: true, traySupported: true, mcp: { enabled: false, port: 47615, authEnabled: false, token: null, allowedOrigins: [] } })),
    getMcpStatus: wrap('getMcpStatus', () => ({ enabled: false, running: false, port: 47615, url: 'http://127.0.0.1:47615/mcp', authEnabled: false, error: null })),
    copyMcpConfig: wrap('copyMcpConfig', () => '{}'),
    onChanged: (l: (e: ChangeEvent) => void) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    onMcpStatus: () => () => undefined,
    onOpenSettings: () => () => undefined,
  } as FlowApi;

  return {
    api,
    service,
    calls,
    callsTo: (method: string) => calls.filter((c) => c.method === method),
    close: () => {
      db.close();
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}
