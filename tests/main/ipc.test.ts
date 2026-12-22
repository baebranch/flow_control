import { describe, expect, it, vi } from 'vitest';
import { ARG_SCHEMAS, createIpcHandlers, guardHandler, registerIpc, type IpcDeps, type IpcEventLike } from '../../src/main/ipc';
import { INVOKE_METHODS, channelFor } from '../../src/shared/api';
import type { FlowService } from '../../src/main/service/flow-service';
import { newProject } from './helpers';

function deps(service: FlowService): IpcDeps {
  return {
    serviceFor: () => service,
    projectIdFor: () => service.getMeta().id,
    getContext: () => ({ view: 'picker' }),
    listRecent: () => [],
    createProject: vi.fn(),
    createProjectAs: vi.fn(async () => false),
    openProjectDialog: vi.fn(async () => false),
    openProjectPath: vi.fn(),
    removeRecent: vi.fn(),
    showPicker: vi.fn(),
    saveProjectAs: vi.fn(async () => false),
    setLastFlow: vi.fn(),
    getSettings: vi.fn(),
    updateSettings: vi.fn(),
    getMcpStatus: vi.fn(),
    copyMcpConfig: vi.fn(() => '{}'),
  } as unknown as IpcDeps;
}

const trusted: IpcEventLike = { senderFrame: { url: 'app://ok', parent: null }, sender: { id: 1 } };
const options = {
  isTrusted: (e: IpcEventLike) => e.senderFrame?.url === 'app://ok' && !e.senderFrame.parent,
  windowIdFor: (e: IpcEventLike) => e.sender.id,
};

describe('IPC', () => {
  it('has a handler and an argument schema for every API method', () => {
    const { service } = newProject();
    const handlers = createIpcHandlers(deps(service));
    for (const method of INVOKE_METHODS) {
      expect(typeof handlers[method]).toBe('function');
      expect(ARG_SCHEMAS[method]).toBeDefined();
    }
  });

  it('registers one channel per method and can unregister', () => {
    const { service } = newProject();
    const handle = vi.fn();
    const removeHandler = vi.fn();
    const off = registerIpc({ handle, removeHandler }, createIpcHandlers(deps(service)), options);
    expect(handle.mock.calls.map((c) => c[0]).sort()).toEqual(INVOKE_METHODS.map(channelFor).sort());
    off();
    expect(removeHandler).toHaveBeenCalledTimes(INVOKE_METHODS.length);
  });

  it('runs a valid call against the service with actor user', async () => {
    const { service } = newProject();
    const handlers = createIpcHandlers(deps(service));
    const flowId = service.getRootFlow().id;
    const create = guardHandler('createNode', handlers.createNode, options);
    const node = (await create(trusted, { flowId, type: 'card', data: { title: 'x' } })) as { id: string };
    expect(service.getNode(node.id).data.title).toBe('x');
    expect(service.listActivity()[0].actor).toBe('user');
  });

  it('rejects untrusted frames, subframes and unknown windows', async () => {
    const { service } = newProject();
    const handlers = createIpcHandlers(deps(service));
    const call = guardHandler('listFlows', handlers.listFlows, options);
    await expect(call({ senderFrame: { url: 'https://evil.test', parent: null }, sender: { id: 1 } })).rejects.toThrow(/untrusted/);
    await expect(call({ senderFrame: { url: 'app://ok', parent: {} }, sender: { id: 1 } })).rejects.toThrow(/untrusted/);
    await expect(call({ senderFrame: null, sender: { id: 1 } })).rejects.toThrow(/untrusted/);
    const unknown = guardHandler('listFlows', handlers.listFlows, { ...options, windowIdFor: () => null });
    await expect(unknown(trusted)).rejects.toThrow(/unknown window/);
  });

  it('rejects bad argument shapes before reaching the service', async () => {
    const { service } = newProject();
    const handlers = createIpcHandlers(deps(service));
    await expect(guardHandler('getFlow', handlers.getFlow, options)(trusted, 42)).rejects.toThrow(/Invalid arguments/);
    await expect(guardHandler('deleteNodes', handlers.deleteNodes, options)(trusted, [])).rejects.toThrow(/Invalid arguments/);
    await expect(guardHandler('setViewport', handlers.setViewport, options)(trusted, 'f', { x: 0, y: 0, zoom: -1 })).rejects.toThrow(/Invalid arguments/);
    await expect(guardHandler('getFlow', handlers.getFlow, options)(trusted, 'a', 'extra')).rejects.toThrow(/Invalid arguments/);
    await expect(guardHandler('updateSettings', handlers.updateSettings, options)(trusted, { mcp: { port: 22 } })).rejects.toThrow(/Invalid arguments/);
  });

  it('returns service validation errors as plain messages', async () => {
    const { service } = newProject();
    const handlers = createIpcHandlers(deps(service));
    const create = guardHandler('createNode', handlers.createNode, options);
    await expect(create(trusted, { flowId: 'missing', type: 'card' })).rejects.toThrow('Flow missing not found');
    await expect(create(trusted, { flowId: 'x', type: 'card', evil: true })).rejects.toThrow(/Invalid input/);
  });
});
