// IPC handlers for window.flow. Every call is checked for a trusted sender frame,
// its arguments are validated with zod, and project calls are bound to the sender's project.
import { z } from 'zod';
import { channelFor, INVOKE_METHODS, type FlowApi, type InvokeMethod, type SettingsPatch } from '../shared/api';
import { createProjectSchema, viewportSchema } from '../shared/schemas';
import type { FlowService } from './service/flow-service';
import { FlowError } from './service/flow-service';
import { applyLayout } from './service/layout';
import type { AppSettingsView, McpStatus, RecentProject, WindowContext } from '../shared/types';
import type { CreateProjectInput } from '../shared/schemas';

export interface CallContext {
  windowId: number;
}

/** What the handlers need from the app. The real implementation lives in app-controller.ts. */
export interface IpcDeps {
  serviceFor(windowId: number): FlowService;
  projectIdFor(windowId: number): string;
  getContext(windowId: number): WindowContext;
  listRecent(): RecentProject[];
  createProject(windowId: number, input: CreateProjectInput): void;
  createProjectAs(windowId: number, input: CreateProjectInput): Promise<boolean>;
  openProjectDialog(windowId: number): Promise<boolean>;
  /** Open dialog for a .flow file to link or copy. Null when cancelled. */
  chooseFlowFile(windowId: number): Promise<string | null>;
  openProjectPath(windowId: number, filePath: string): void;
  removeRecent(filePath: string): void;
  showPicker(): void;
  saveProjectAs(windowId: number): Promise<boolean>;
  setLastFlow(windowId: number, flowId: string): void;
  getSettings(): AppSettingsView;
  updateSettings(patch: SettingsPatch): Promise<AppSettingsView>;
  getMcpStatus(): McpStatus;
  copyMcpConfig(): string;
}

// Ids inside linked files are prefixed with the link node's id, so they can be longer than a plain id.
const id = z.string().min(1).max(1000);
const path = z.string().min(1).max(4096);
const anyObject = z.record(z.string(), z.unknown());
const none = z.tuple([]);

const settingsPatchSchema = z
  .object({
    colorMode: z.enum(['system', 'light', 'dark']).optional(),
    keepInTray: z.boolean().optional(),
    mcp: z
      .object({
        enabled: z.boolean().optional(),
        port: z.number().int().min(1024).max(65535).optional(),
        authEnabled: z.boolean().optional(),
        regenerateToken: z.boolean().optional(),
        allowedOrigins: z.array(z.string().url().max(500)).max(50).optional(),
      })
      .strict()
      .optional(),
  })
  .strict();

/** Argument tuples per method. Service-level fields are validated again (in detail) by FlowService. */
export const ARG_SCHEMAS: Record<InvokeMethod, z.ZodType<unknown[]>> = {
  getContext: none,
  listRecent: none,
  createProject: z.tuple([createProjectSchema]),
  createProjectAs: z.tuple([createProjectSchema]),
  openProjectDialog: none,
  openProjectPath: z.tuple([path]),
  removeRecent: z.tuple([path]),
  showPicker: none,
  getMeta: none,
  updateMeta: z.tuple([anyObject]),
  saveProjectAs: none,
  listFlows: none,
  getRootFlow: none,
  getFlow: z.tuple([id]),
  getFlowPath: z.tuple([id]),
  updateFlow: z.tuple([anyObject]),
  setViewport: z.tuple([id, viewportSchema]),
  setLastFlow: z.tuple([id]),
  createNode: z.tuple([anyObject]),
  updateNode: z.tuple([anyObject]),
  moveNodes: z.tuple([z.array(anyObject).min(1)]),
  deleteNodes: z.tuple([z.array(id).min(1)]),
  createEdge: z.tuple([anyObject]),
  updateEdge: z.tuple([anyObject]),
  deleteEdges: z.tuple([z.array(id).min(1)]),
  applyLayout: z.tuple([id]),
  getLayoutSettings: z.union([none, z.tuple([id])]),
  setLayoutSettings: z.union([z.tuple([anyObject]), z.tuple([anyObject, id])]),
  importFlow: z.tuple([anyObject]),
  exportFlow: z.union([none, z.tuple([id]), z.tuple([id, anyObject])]),
  chooseFlowFile: none,
  linkSubflow: z.tuple([anyObject]),
  copyFileAsSubflow: z.tuple([anyObject]),
  embedLink: z.tuple([id]),
  attachFile: z.tuple([anyObject]),
  refreshImports: none,
  detachImport: z.tuple([anyObject]),
  search: z.tuple([z.string().min(1).max(500)]),
  getKindColors: none,
  setKindColors: z.tuple([anyObject]),
  getHistoryState: none,
  undo: none,
  redo: none,
  getSettings: none,
  updateSettings: z.tuple([settingsPatchSchema]),
  getMcpStatus: none,
  copyMcpConfig: none,
};

type Handler = (ctx: CallContext, ...args: never[]) => unknown;

export function createIpcHandlers(deps: IpcDeps): Record<InvokeMethod, Handler> {
  const svc = (ctx: CallContext) => deps.serviceFor(ctx.windowId);
  const handlers: { [K in InvokeMethod]: (ctx: CallContext, ...args: Parameters<FlowApi[K]>) => unknown } = {
    getContext: (ctx) => deps.getContext(ctx.windowId),
    listRecent: () => deps.listRecent(),
    createProject: (ctx, input) => deps.createProject(ctx.windowId, input),
    createProjectAs: (ctx, input) => deps.createProjectAs(ctx.windowId, input),
    openProjectDialog: (ctx) => deps.openProjectDialog(ctx.windowId),
    openProjectPath: (ctx, filePath) => deps.openProjectPath(ctx.windowId, filePath),
    removeRecent: (_ctx, filePath) => deps.removeRecent(filePath),
    showPicker: () => deps.showPicker(),
    getMeta: (ctx) => svc(ctx).getMeta(),
    updateMeta: (ctx, input) => svc(ctx).updateMeta(input),
    saveProjectAs: (ctx) => deps.saveProjectAs(ctx.windowId),
    listFlows: (ctx) => svc(ctx).listFlows(),
    getRootFlow: (ctx) => svc(ctx).getRootFlow(),
    getFlow: (ctx, flowId) => svc(ctx).getFlow(flowId),
    getFlowPath: (ctx, flowId) => svc(ctx).getFlowPath(flowId),
    updateFlow: (ctx, input) => svc(ctx).updateFlow(input, 'user'),
    setViewport: (ctx, flowId, viewport) => svc(ctx).setViewport(flowId, viewport),
    setLastFlow: (ctx, flowId) => deps.setLastFlow(ctx.windowId, flowId),
    createNode: (ctx, input) => svc(ctx).createNode(input, 'user'),
    updateNode: (ctx, input) => svc(ctx).updateNode(input, 'user'),
    moveNodes: (ctx, input) => svc(ctx).moveNodes(input, 'user'),
    deleteNodes: (ctx, ids) => svc(ctx).deleteNodes(ids, 'user'),
    createEdge: (ctx, input) => svc(ctx).createEdge(input, 'user'),
    updateEdge: (ctx, input) => svc(ctx).updateEdge(input, 'user'),
    deleteEdges: (ctx, ids) => svc(ctx).deleteEdges(ids, 'user'),
    applyLayout: (ctx, flowId) => {
      applyLayout(svc(ctx), flowId, 'user');
    },
    getLayoutSettings: (ctx, flowId) => svc(ctx).getLayoutSettings(flowId),
    setLayoutSettings: (ctx, input, flowId) => svc(ctx).setLayoutSettings(input, flowId),
    importFlow: (ctx, input) => svc(ctx).importFlow(input, 'user'),
    exportFlow: (ctx, flowId, options) => svc(ctx).exportFlow(flowId, options),
    chooseFlowFile: (ctx) => deps.chooseFlowFile(ctx.windowId),
    linkSubflow: (ctx, input) => svc(ctx).linkSubflow(input, 'user'),
    copyFileAsSubflow: (ctx, input) => svc(ctx).copyFileAsSubflow(input, 'user'),
    embedLink: (ctx, nodeId) => svc(ctx).embedLink(nodeId, 'user'),
    attachFile: (ctx, input) => svc(ctx).attachFile(input, 'user'),
    refreshImports: (ctx) => svc(ctx).refreshImports('user'),
    detachImport: (ctx, input) => svc(ctx).detachImport(input, 'user'),
    search: (ctx, query) => svc(ctx).search(query),
    getKindColors: (ctx) => svc(ctx).getKindColors(),
    setKindColors: (ctx, colors) => svc(ctx).setKindColors(colors),
    getHistoryState: (ctx) => svc(ctx).getHistoryState(),
    undo: (ctx) => svc(ctx).undo('user') !== null,
    redo: (ctx) => svc(ctx).redo('user') !== null,
    getSettings: () => deps.getSettings(),
    updateSettings: (_ctx, patch) => deps.updateSettings(patch),
    getMcpStatus: () => deps.getMcpStatus(),
    copyMcpConfig: () => deps.copyMcpConfig(),
  };
  return handlers as Record<InvokeMethod, Handler>;
}

export interface IpcEventLike {
  senderFrame: { url: string; parent: unknown | null } | null;
  sender: { id: number };
}

/**
 * Wraps a handler: rejects untrusted senders, validates arguments, and turns
 * errors into plain messages (stack traces stay in the main process).
 */
export function guardHandler(
  method: InvokeMethod,
  handler: Handler,
  options: { isTrusted: (event: IpcEventLike) => boolean; windowIdFor: (event: IpcEventLike) => number | null },
) {
  return async (event: IpcEventLike, ...args: unknown[]): Promise<unknown> => {
    if (!options.isTrusted(event)) throw new Error('Rejected IPC call from an untrusted frame.');
    const windowId = options.windowIdFor(event);
    if (windowId === null) throw new Error('Rejected IPC call from an unknown window.');
    const parsed = ARG_SCHEMAS[method].safeParse(args);
    if (!parsed.success) throw new Error(`Invalid arguments for ${method}: ${parsed.error.issues.map((i) => `${i.path.join('.')} ${i.message}`).join('; ')}`);
    try {
      return await (handler as (ctx: CallContext, ...a: unknown[]) => unknown)({ windowId }, ...parsed.data);
    } catch (err) {
      if (err instanceof FlowError) throw new Error(err.message, { cause: err });
      console.error(`IPC ${method} failed`, err);
      throw new Error(err instanceof Error ? err.message : 'Unexpected error', { cause: err });
    }
  };
}

export interface IpcMainLike {
  handle(channel: string, listener: (event: IpcEventLike, ...args: unknown[]) => unknown): void;
  removeHandler(channel: string): void;
}

export function registerIpc(
  ipcMain: IpcMainLike,
  handlers: Record<InvokeMethod, Handler>,
  options: { isTrusted: (event: IpcEventLike) => boolean; windowIdFor: (event: IpcEventLike) => number | null },
): () => void {
  for (const method of INVOKE_METHODS) {
    ipcMain.handle(channelFor(method), guardHandler(method, handlers[method], options));
  }
  return () => {
    for (const method of INVOKE_METHODS) ipcMain.removeHandler(channelFor(method));
  };
}
